-- Aggregate CRM client relations once per client instead of repeatedly scanning
-- every product link and contract event for each client row.
CREATE OR REPLACE FUNCTION crm_scope_private.client_rows(scope text)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  ctx jsonb;
  clients jsonb;
  links jsonb;
  events jsonb;
  result jsonb;
BEGIN
  ctx := crm_scope_private.context(scope);
  IF NOT (ctx->>'mapped')::boolean THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='company_mapping_pending';
  END IF;

  EXECUTE 'SELECT coalesce(jsonb_agg(to_jsonb(r)), ''[]''::jsonb) FROM crm_scope_private.original_cliente_360_seguro() r'
    INTO clients;
  links := crm_scope_private.rows(scope, 'links');
  events := crm_scope_private.rows(scope, 'events');

  WITH link_stats AS (
    SELECT
      item.value->>'cliente_id_global' AS client_id,
      jsonb_agg(jsonb_build_object(
        'produto_codigo', item.value->>'produto_codigo',
        'produto_nome', item.value->>'produto_nome',
        'status', item.value->>'status'
      )) AS products,
      count(*) AS total_links,
      count(*) FILTER (WHERE item.value->>'status'='ativo') AS active_products,
      min(item.value->>'data_inicio') AS first_start,
      min(item.value->>'data_vencimento') AS next_limit,
      max(item.value->>'atualizado_em') AS updated_at
    FROM jsonb_array_elements(links) AS item(value)
    GROUP BY item.value->>'cliente_id_global'
  ), event_stats AS (
    SELECT item.value->>'cliente_id_global' AS client_id, count(*) AS total_events
    FROM jsonb_array_elements(events) AS item(value)
    GROUP BY item.value->>'cliente_id_global'
  )
  SELECT coalesce(jsonb_agg(
    (client.value - ARRAY[
      'produtos',
      'total_vinculos_produto',
      'total_produtos_ativos',
      'total_eventos_contratuais',
      'primeira_data_inicio',
      'proximo_limite_contratual',
      'dados_atualizados_em'
    ]) || jsonb_build_object(
      'produtos', coalesce(link_stats.products, '[]'::jsonb),
      'total_vinculos_produto', coalesce(link_stats.total_links, 0),
      'total_produtos_ativos', coalesce(link_stats.active_products, 0),
      'total_eventos_contratuais', coalesce(event_stats.total_events, 0),
      'primeira_data_inicio', link_stats.first_start,
      'proximo_limite_contratual', link_stats.next_limit,
      'dados_atualizados_em', link_stats.updated_at
    ) ORDER BY client.value->>'cliente_id_global'
  ), '[]'::jsonb)
  INTO result
  FROM jsonb_array_elements(clients) AS client(value)
  LEFT JOIN link_stats ON link_stats.client_id=client.value->>'cliente_id_global'
  LEFT JOIN event_stats ON event_stats.client_id=client.value->>'cliente_id_global'
  WHERE crm_scope_private.client_access((client.value->>'cliente_id_global')::uuid, scope);

  RETURN result;
END $$;

REVOKE ALL ON FUNCTION crm_scope_private.client_rows(text) FROM PUBLIC, anon, authenticated;

-- The dashboard used the full client JSON projection just to calculate counts.
-- Reuse the optimized client aggregate while preserving its response contract.
CREATE OR REPLACE FUNCTION api_comercial.crm_escopo_consultar(
  p_escopo text,
  p_tipo text,
  p_pagina integer DEFAULT 0
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  rows jsonb;
  page jsonb;
  products jsonb;
  clients jsonb;
  leads jsonb;
  events jsonb;
BEGIN
  IF p_pagina<0 OR p_pagina>999999 THEN RAISE EXCEPTION 'invalid_page'; END IF;

  IF p_tipo='clients' THEN
    rows := crm_scope_private.client_rows(p_escopo);
  ELSIF p_tipo='dashboard' THEN
    products := crm_scope_private.rows(p_escopo, 'products');
    clients := crm_scope_private.client_rows(p_escopo);
    leads := crm_scope_private.rows(p_escopo, 'leads');
    events := crm_scope_private.rows(p_escopo, 'events');
    rows := jsonb_build_array(jsonb_build_object(
      'products', products,
      'leadsTotal', jsonb_array_length(leads),
      'executive', jsonb_build_object(
        'clientes_total', jsonb_array_length(clients),
        'clientes_ativos', (SELECT count(*) FROM jsonb_array_elements(clients) c WHERE c->>'status_cliente'='ativo'),
        'clientes_inativos', (SELECT count(*) FROM jsonb_array_elements(clients) c WHERE c->>'status_cliente'='inativo'),
        'clientes_em_validacao', (SELECT count(*) FROM jsonb_array_elements(clients) c WHERE c->>'status_cliente'='em_validacao'),
        'vinculos_total', (SELECT coalesce(sum((p->>'vinculos_total')::bigint), 0) FROM jsonb_array_elements(products) p),
        'vinculos_ativos', (SELECT coalesce(sum((p->>'vinculos_ativos')::bigint), 0) FROM jsonb_array_elements(products) p),
        'vinculos_inativos', (SELECT coalesce(sum((p->>'vinculos_inativos')::bigint), 0) FROM jsonb_array_elements(products) p),
        'vinculos_em_validacao', (SELECT coalesce(sum((p->>'vinculos_em_validacao')::bigint), 0) FROM jsonb_array_elements(products) p),
        'eventos_contratuais', jsonb_array_length(events),
        'pendencias_qualidade', NULL,
        'consultado_em', now()
      )
    ));
  ELSE
    rows := crm_scope_private.rows(p_escopo, p_tipo);
  END IF;

  SELECT coalesce(jsonb_agg(value ORDER BY ord), '[]'::jsonb)
  INTO page
  FROM jsonb_array_elements(rows) WITH ORDINALITY AS item(value, ord)
  WHERE ord>p_pagina::bigint*200 AND ord<=(p_pagina::bigint+1)*200;

  RETURN jsonb_build_object(
    'rows', page,
    'next', CASE WHEN jsonb_array_length(rows)>(p_pagina::bigint+1)*200 THEN p_pagina+1 ELSE NULL END
  );
END $$;
