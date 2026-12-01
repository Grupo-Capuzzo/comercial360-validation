-- Avoid per-row session and company-permission checks while filtering scoped CRM data.
CREATE OR REPLACE FUNCTION crm_scope_private.rows(scope text, kind text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=''
AS $$
DECLARE
 ctx jsonb;
 source text;
 result jsonb;
 links jsonb;
 events jsonb;
 products jsonb;
 clients jsonb;
 leads jsonb;
 allowed_products uuid[] := ARRAY[]::uuid[];
 pending_scope boolean := false;
BEGIN
 ctx := crm_scope_private.context(scope);
 IF NOT (ctx->>'mapped')::boolean THEN
  RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='company_mapping_pending';
 END IF;

 IF scope='geral' THEN
  pending_scope := crm_scope_private.pending_access();
  SELECT coalesce(array_agg(p.produto_id), ARRAY[]::uuid[])
    INTO allowed_products
    FROM comercial_360.produtos p
    LEFT JOIN crm_scope_private.company_map m USING (empresa_id)
   WHERE m.validated_at IS NOT NULL OR pending_scope;
 ELSE
  SELECT coalesce(array_agg(p.produto_id), ARRAY[]::uuid[])
    INTO allowed_products
    FROM comercial_360.produtos p
   WHERE p.empresa_id=(ctx->>'empresa_id')::uuid;
 END IF;

 IF kind='dashboard' THEN
  products := crm_scope_private.rows(scope,'products');
  clients := crm_scope_private.rows(scope,'clients');
  leads := crm_scope_private.rows(scope,'leads');
  RETURN jsonb_build_array(jsonb_build_object(
   'products',products,
   'leadsTotal',jsonb_array_length(leads),
   'executive',jsonb_build_object(
    'clientes_total',jsonb_array_length(clients),
    'clientes_ativos',(SELECT count(*) FROM jsonb_array_elements(clients)c WHERE c->>'status_cliente'='ativo'),
    'clientes_inativos',(SELECT count(*) FROM jsonb_array_elements(clients)c WHERE c->>'status_cliente'='inativo'),
    'clientes_em_validacao',(SELECT count(*) FROM jsonb_array_elements(clients)c WHERE c->>'status_cliente'='em_validacao'),
    'vinculos_total',(SELECT coalesce(sum((p->>'vinculos_total')::bigint),0) FROM jsonb_array_elements(products)p),
    'vinculos_ativos',(SELECT coalesce(sum((p->>'vinculos_ativos')::bigint),0) FROM jsonb_array_elements(products)p),
    'vinculos_inativos',(SELECT coalesce(sum((p->>'vinculos_inativos')::bigint),0) FROM jsonb_array_elements(products)p),
    'vinculos_em_validacao',(SELECT coalesce(sum((p->>'vinculos_em_validacao')::bigint),0) FROM jsonb_array_elements(products)p),
    'eventos_contratuais',jsonb_array_length(crm_scope_private.rows(scope,'events')),
    'pendencias_qualidade',NULL,
    'consultado_em',now()
   )
  ));
 END IF;

 source := CASE kind
  WHEN 'pipeline' THEN 'crm_pipeline_seguro'
  WHEN 'opportunities' THEN 'crm_oportunidades_seguro'
  WHEN 'tasks' THEN 'crm_tarefas_seguro'
  WHEN 'interactions' THEN 'crm_interacoes_seguro'
  WHEN 'notes' THEN 'crm_notas_seguro'
  WHEN 'conversions' THEN 'crm_conversoes_seguro'
  WHEN 'clients' THEN 'cliente_360_seguro'
  WHEN 'products' THEN 'produtos_resumo_seguro'
  WHEN 'links' THEN 'cliente_produtos_seguro'
  WHEN 'events' THEN 'eventos_contratuais_seguro'
  WHEN 'expirations' THEN 'contratos_vencimentos_seguro'
  WHEN 'positions' THEN 'investimentos_posicoes_atuais_seguro'
  WHEN 'balances' THEN 'investimentos_saldos_atuais_seguro'
  WHEN 'chat' THEN 'cliente_chat_seguro'
  ELSE NULL
 END;

 IF kind='leads' THEN
  SELECT coalesce(jsonb_agg(
   to_jsonb(l) || jsonb_build_object(
    'produto_codigo',p.codigo,
    'produto_nome',p.nome,
    'categoria_codigo',c.codigo,
    'categoria_nome',c.nome
   ) ORDER BY l.lead_id
  ),'[]')
    INTO result
    FROM comercial_360.leads l
    JOIN comercial_360.produtos p USING (produto_id)
    JOIN comercial_360.categorias_produto c USING (categoria_id)
   WHERE l.produto_id=ANY(allowed_products);
  RETURN result;
 END IF;

 IF source IS NULL THEN RAISE EXCEPTION 'invalid_kind'; END IF;

 IF kind='clients' THEN
  links := crm_scope_private.rows(scope,'links');
  events := crm_scope_private.rows(scope,'events');
  WITH link_rows AS MATERIALIZED (
   SELECT *
     FROM jsonb_to_recordset(links) AS l(
      cliente_id_global uuid,
      produto_codigo text,
      produto_nome text,
      status text,
      data_inicio date,
      data_vencimento date,
      atualizado_em timestamptz
     )
  ), event_rows AS MATERIALIZED (
   SELECT *
     FROM jsonb_to_recordset(events) AS e(cliente_id_global uuid)
  ), link_metrics AS (
   SELECT cliente_id_global,
    jsonb_agg(jsonb_build_object(
     'produto_codigo',produto_codigo,
     'produto_nome',produto_nome,
     'status',status
    )) AS produtos,
    count(*)::bigint AS total_vinculos_produto,
    count(*) FILTER (WHERE status='ativo')::bigint AS total_produtos_ativos,
    min(data_inicio) AS primeira_data_inicio,
    min(data_vencimento) AS proximo_limite_contratual,
    max(atualizado_em) AS dados_atualizados_em
   FROM link_rows
   WHERE cliente_id_global IS NOT NULL
   GROUP BY cliente_id_global
  ), event_metrics AS (
   SELECT cliente_id_global, count(*)::bigint AS total_eventos_contratuais
   FROM event_rows
   WHERE cliente_id_global IS NOT NULL
   GROUP BY cliente_id_global
  ), visible_clients AS (
   SELECT cliente_id_global
   FROM link_rows
   WHERE cliente_id_global IS NOT NULL
   UNION
   SELECT o.cliente_id_global
   FROM crm.oportunidades o
   WHERE o.cliente_id_global IS NOT NULL
     AND o.produto_id=ANY(allowed_products)
  )
  SELECT coalesce(jsonb_agg(
   (to_jsonb(c) - ARRAY[
    'produtos',
    'total_vinculos_produto',
    'total_produtos_ativos',
    'total_eventos_contratuais',
    'primeira_data_inicio',
    'proximo_limite_contratual',
    'dados_atualizados_em'
   ]) || jsonb_build_object(
    'produtos',coalesce(lm.produtos,'[]'::jsonb),
    'total_vinculos_produto',coalesce(lm.total_vinculos_produto,0),
    'total_produtos_ativos',coalesce(lm.total_produtos_ativos,0),
    'total_eventos_contratuais',coalesce(em.total_eventos_contratuais,0),
    'primeira_data_inicio',lm.primeira_data_inicio,
    'proximo_limite_contratual',lm.proximo_limite_contratual,
    'dados_atualizados_em',lm.dados_atualizados_em
   ) ORDER BY c.cliente_id_global
  ),'[]')
    INTO result
    FROM crm_scope_private.original_cliente_360_seguro() c
    JOIN visible_clients v USING (cliente_id_global)
    LEFT JOIN link_metrics lm USING (cliente_id_global)
    LEFT JOIN event_metrics em USING (cliente_id_global);
  RETURN result;
 END IF;

 EXECUTE format(
  'SELECT coalesce(jsonb_agg(to_jsonb(r)), ''[]''::jsonb) FROM crm_scope_private.%I() r',
  'original_'||source
 ) INTO result;

 IF kind='pipeline' THEN RETURN result; END IF;

 IF kind='balances' OR kind='chat' THEN
  -- These legacy projections contain cross-company nested content and no business key.
  -- Do not infer its company from a shared client identity.
  IF NOT pending_scope OR scope<>'geral' THEN
   RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='legacy_projection_requires_classification';
  END IF;
  RETURN result;
 END IF;

 IF kind='opportunities' THEN
  SELECT coalesce(jsonb_agg(r || jsonb_build_object(
   'classificacao',
   CASE WHEN EXISTS(
    SELECT 1
    FROM comercial_360.produtos p
    JOIN crm_scope_private.company_map m USING (empresa_id)
    WHERE p.produto_id=(r->>'produto_id')::uuid
      AND m.validated_at IS NOT NULL
   ) THEN 'classificado' ELSE 'pendente' END
  )),'[]')
    INTO result
    FROM jsonb_array_elements(result)r;
 END IF;

 IF kind IN ('tasks','interactions','notes','conversions') THEN
  SELECT coalesce(jsonb_agg(r ORDER BY coalesce(
   r->>'tarefa_id',
   r->>'interacao_id',
   r->>'nota_id',
   r->>'conversao_id'
  )),'[]')
    INTO result
    FROM jsonb_array_elements(result)r
   WHERE CASE
    WHEN r->>'oportunidade_id' IS NOT NULL THEN EXISTS(
     SELECT 1
     FROM crm.oportunidades o
     WHERE o.oportunidade_id=(r->>'oportunidade_id')::uuid
       AND o.produto_id=ANY(allowed_products)
    )
    ELSE scope='geral' AND pending_scope
   END;
  RETURN result;
 END IF;

 SELECT coalesce(jsonb_agg(r ORDER BY coalesce(
  r->>'oportunidade_id',
  r->>'cliente_produto_id',
  r->>'evento_id',
  r->>'posicao_id',
  r->>'produto_id'
 )),'[]')
   INTO result
   FROM jsonb_array_elements(result)r
  WHERE coalesce(
   (r->>'produto_id')::uuid,
   (
    SELECT (array_agg(p.produto_id))[1]
    FROM comercial_360.produtos p
    WHERE p.codigo=r->>'produto_codigo'
    HAVING count(*)=1
   )
  )=ANY(allowed_products);
 RETURN result;
END $$;
