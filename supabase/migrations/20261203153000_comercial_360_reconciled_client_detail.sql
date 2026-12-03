-- Reconcile the Comercial 360 dashboard and customer detail with the source
-- ownership rules documented in docs/COMERCIAL_360_REGRAS_DE_LEITURA.md.

-- Health Club already exists in the catalog. Add only its missing App source
-- mapping; keep the existing MANUAL source intact.
INSERT INTO comercial_360.produto_fontes
  (produto_id, fonte_id, papel_fonte, prioridade, observacao, ativo)
SELECT p.produto_id, f.fonte_id, 'resumo_operacional', 20,
       'Posição operacional recebida do Grupo Capuzzo App; manter a origem manual existente.', true
  FROM comercial_360.produtos p
  JOIN comercial_360.fontes_dados f ON f.codigo = 'GRUPO_CAPUZZO_APP' AND f.ativa
 WHERE p.codigo = 'ACOES_WORD_GYM'
   AND NOT EXISTS (
     SELECT 1 FROM comercial_360.produto_fontes existing
      WHERE existing.produto_id = p.produto_id
        AND existing.fonte_id = f.fonte_id
        AND existing.papel_fonte = 'resumo_operacional'
   );

CREATE OR REPLACE FUNCTION crm_scope_private.crm_app_portfolio(p_scope text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_context jsonb;
  v_can_view_values boolean := false;
  v_result jsonb;
BEGIN
  v_context := crm_scope_private.context(p_scope);
  IF NOT coalesce((v_context->>'mapped')::boolean, false) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='company_mapping_pending';
  END IF;

  SELECT coalesce(u.pode_ver_valores, false)
    INTO v_can_view_values
    FROM seguranca_comercial.usuarios u
   WHERE u.auth_user_id = (SELECT auth.uid())
     AND u.ativo = true
     AND u.perfil <> 'pendente'
     AND u.pode_ver_dados_pessoais = true
   LIMIT 1;
  v_can_view_values := coalesce(v_can_view_values, false);

  WITH app_products AS MATERIALIZED (
    SELECT p.produto_id, p.codigo, p.nome, p.empresa_id, m.slug, m.nome AS empresa_nome,
           CASE p.codigo
             WHEN 'SAUDE_PRIME' THEN 'raw_cotas_saude_prime'
             WHEN 'CONSTRUCAO_CIVIL' THEN 'raw_cotas_construcao_civil'
             WHEN 'AGRONEGOCIO' THEN 'raw_cotas_agronegocio'
             WHEN 'ACOES_ETHER_NEXUS' THEN 'raw_acoes_ether_nexus'
             WHEN 'ACOES_WORD_GYM' THEN 'raw_acoes_health_club'
             WHEN 'VILA_POTIRON' THEN 'raw_vila_potiron'
             WHEN 'GESTAO_TATICA' THEN 'raw_carteira_gt'
             ELSE NULL
           END AS tabela_origem
      FROM comercial_360.produtos p
      JOIN crm_scope_private.company_map m ON m.empresa_id = p.empresa_id
      JOIN comercial_360.produto_fontes pf ON pf.produto_id = p.produto_id AND pf.ativo
      JOIN comercial_360.fontes_dados f ON f.fonte_id = pf.fonte_id
     WHERE f.codigo = 'GRUPO_CAPUZZO_APP'
       AND f.ativa
       AND m.validated_at IS NOT NULL
       AND crm_scope_private.product_access(p.produto_id, p_scope, false)
  ), latest_positions AS (
    SELECT DISTINCT ON (ip.cliente_id_global, ip.produto_id)
           ip.cliente_id_global, ip.produto_id, ip.data_referencia,
           ip.numero_cotas_ativas, ip.valor_ativo, ip.montante, ip.rendimento,
           ip.rentabilidade, ip.aportes, ip.saques, ip.saldo_final,
           ip.status_origem, ip.coletado_em, ip.atualizado_na_origem_em
      FROM comercial_360.investimento_posicoes ip
      JOIN app_products ap ON ap.produto_id = ip.produto_id
     WHERE ap.tabela_origem IS NOT NULL
       AND ip.tabela_origem = ap.tabela_origem
     ORDER BY ip.cliente_id_global, ip.produto_id,
              ip.data_referencia DESC NULLS LAST,
              ip.atualizado_na_origem_em DESC NULLS LAST,
              ip.coletado_em DESC NULLS LAST,
              ip.posicao_id DESC
  ), app_raw AS (
    SELECT ap.produto_id, count(r.registro_raw_id)::bigint AS source_rows,
           count(r.registro_raw_id) FILTER (WHERE r.status_processamento IS DISTINCT FROM 'processado')::bigint AS pending_rows,
           max(r.coletado_em) AS collected_at
      FROM app_products ap
      LEFT JOIN integracao_grupo_app.registros_raw r ON r.tabela_origem = ap.tabela_origem
     WHERE ap.tabela_origem IS NOT NULL
     GROUP BY ap.produto_id
  ), source_status AS (
    SELECT ap.produto_id,
           count(ip.posicao_id) FILTER (WHERE lower(coalesce(ip.status_origem,'')) = 'ativo')::bigint AS active_source_rows,
           count(ip.posicao_id) FILTER (WHERE lower(coalesce(ip.status_origem,'')) = 'reservado')::bigint AS reserved_source_rows,
           count(ip.posicao_id) FILTER (WHERE lower(coalesce(ip.status_origem,'')) IN ('cancelado','inativo','encerrado','desistência'))::bigint AS closed_source_rows
      FROM app_products ap
      LEFT JOIN comercial_360.investimento_posicoes ip
        ON ip.produto_id = ap.produto_id AND ip.tabela_origem = ap.tabela_origem
     GROUP BY ap.produto_id
  ), product_metrics AS (
    SELECT ap.slug, ap.produto_id, ap.codigo, ap.nome,
           count(lp.cliente_id_global)::bigint AS customer_summaries,
           count(DISTINCT lp.cliente_id_global)::bigint AS customers,
           coalesce(sum(lp.numero_cotas_ativas) FILTER (WHERE lower(coalesce(lp.status_origem,'')) NOT IN ('reservado','cancelado','inativo','encerrado','desistência')),0) AS active_quotas,
           CASE WHEN v_can_view_values AND ap.codigo <> 'ACOES_ETHER_NEXUS'
             THEN sum(coalesce(lp.valor_ativo, lp.montante, lp.saldo_final)) FILTER (WHERE lower(coalesce(lp.status_origem,'')) NOT IN ('reservado','cancelado','inativo','encerrado','desistência')) END AS principal_value,
           CASE WHEN v_can_view_values THEN sum(lp.rendimento) END AS latest_reported_return,
           max(lp.data_referencia) AS latest_reference,
           coalesce(ar.source_rows,0) AS source_rows,
           coalesce(ar.pending_rows,0) AS pending_source_rows,
           ar.collected_at,
           coalesce(ss.active_source_rows,0) AS active_source_rows,
           coalesce(ss.reserved_source_rows,0) AS reserved_source_rows,
           coalesce(ss.closed_source_rows,0) AS closed_source_rows,
           (ap.codigo <> 'ACOES_ETHER_NEXUS') AS included_in_validated_subtotal,
           (ap.codigo = 'ACOES_ETHER_NEXUS' OR coalesce(ar.pending_rows,0) > 0) AS requires_reconciliation
      FROM app_products ap
      LEFT JOIN latest_positions lp ON lp.produto_id = ap.produto_id
      LEFT JOIN app_raw ar ON ar.produto_id = ap.produto_id
      LEFT JOIN source_status ss ON ss.produto_id = ap.produto_id
     GROUP BY ap.slug, ap.produto_id, ap.codigo, ap.nome,
              ar.source_rows, ar.pending_rows, ar.collected_at,
              ss.active_source_rows, ss.reserved_source_rows, ss.closed_source_rows
  ), branch_metrics AS (
    SELECT slug,
           count(*)::bigint AS product_count,
           coalesce(sum(customers),0)::bigint AS customer_product_summaries,
           coalesce(sum(pending_source_rows),0)::bigint AS pending_source_rows,
           max(collected_at) AS collected_at,
           bool_or(requires_reconciliation) AS requires_reconciliation,
           CASE WHEN v_can_view_values
             THEN sum(principal_value) FILTER (WHERE included_in_validated_subtotal) END AS validated_subtotal,
           coalesce(jsonb_agg(jsonb_build_object(
             'code', codigo,
             'name', nome,
             'customer_summaries', customer_summaries,
             'customers', customers,
             'active_quotas', active_quotas,
             'principal_value', principal_value,
             'latest_reported_return', latest_reported_return,
             'latest_reference', latest_reference,
             'source_rows', source_rows,
             'pending_source_rows', pending_source_rows,
             'active_source_rows', active_source_rows,
             'reserved_source_rows', reserved_source_rows,
             'closed_source_rows', closed_source_rows,
             'included_in_validated_subtotal', included_in_validated_subtotal,
             'requires_reconciliation', requires_reconciliation,
             'reconciliation_note', CASE
               WHEN codigo = 'ACOES_ETHER_NEXUS' THEN 'A fonte não comprova a chave da participação entre competências; os valores ficam fora do subtotal validado.'
               WHEN pending_source_rows > 0 THEN 'Há registros App sem identidade conciliada; o subtotal inclui apenas linhas vinculadas ao Comercial 360.'
               ELSE NULL
             END
           ) ORDER BY nome), '[]'::jsonb) AS products
      FROM product_metrics
     GROUP BY slug
  )
  SELECT coalesce(jsonb_object_agg(slug, jsonb_build_object(
    'available', true,
    'financial_values_available', v_can_view_values,
    'source', 'Grupo Capuzzo App · posições conciliadas no Comercial 360',
    'customer_product_summaries', customer_product_summaries,
    'validated_subtotal', validated_subtotal,
    'pending_source_rows', pending_source_rows,
    'collected_at', collected_at,
    'complete', pending_source_rows = 0 AND NOT coalesce(requires_reconciliation,false),
    'coverage_note', CASE
      WHEN pending_source_rows > 0 OR coalesce(requires_reconciliation,false)
        THEN 'Subtotal das posições conciliadas. A composição completa depende da revisão das linhas pendentes e das participações acionárias.'
      ELSE 'Posições atuais conciliadas para os produtos exibidos.'
    END,
    'products', products
  )), '{}'::jsonb)
    INTO v_result
    FROM branch_metrics;

  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION crm_scope_private.crm_app_portfolio(text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION api_comercial.crm_escopo_dashboard(p_escopo text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_dashboard jsonb;
  v_portfolio_by_branch jsonb;
  v_branches jsonb;
  v_health_prime jsonb;
BEGIN
  v_dashboard := crm_scope_private.crm_executive_dashboard_with_leads(p_escopo);
  v_portfolio_by_branch := crm_scope_private.crm_app_portfolio(p_escopo);

  WITH health_prime_contracts AS (
    SELECT coalesce(nullif(d.source_record_key,''), d.registro_raw_id::text) AS contract_key,
           coalesce(d.cliente_id_global::text, nullif(d.cpf_normalizado,'')) AS client_key,
           d.data_contrato,
           status.status_count,
           status.contract_status
      FROM integracao_d4.registros_raw d
      LEFT JOIN LATERAL (
        SELECT count(DISTINCT lower(nullif(btrim(v.payload->>'status_contrato'),''))) AS status_count,
               min(lower(nullif(btrim(v.payload->>'status_contrato'),''))) AS contract_status
          FROM integracao_d4.registros_raw v
         WHERE v.fonte_codigo = 'D4_VIGENCIA_CONTRATOS'
           AND v.cpf_normalizado = d.cpf_normalizado
           AND v.data_contrato = d.data_contrato
      ) status ON true
     WHERE d.fonte_codigo = 'D4_INVESTIMENTOS'
       AND d.status_processamento = 'processado'
       AND lower(coalesce(d.payload->>'condominio','')) = 'saúde prime'
       AND d.data_contrato >= date_trunc('month', now()) - interval '11 months'
       AND d.data_contrato <= current_date
  ), monthly AS (
    SELECT date_trunc('month', data_contrato)::date AS month,
           count(DISTINCT contract_key)::bigint AS contracts,
           count(DISTINCT client_key)::bigint AS clients,
           count(DISTINCT contract_key) FILTER (WHERE status_count = 1 AND contract_status = 'ativo')::bigint AS active_contracts,
           count(DISTINCT contract_key) FILTER (WHERE status_count = 1 AND contract_status = 'inativo')::bigint AS inactive_contracts,
           count(DISTINCT contract_key) FILTER (
             WHERE status_count IS DISTINCT FROM 1
                OR contract_status IS NULL
                OR contract_status NOT IN ('ativo','inativo')
           )::bigint AS source_status_missing
      FROM health_prime_contracts
     GROUP BY date_trunc('month', data_contrato)::date
  ), months AS (
    SELECT date_trunc('month', generate_series(
      date_trunc('month', now()) - interval '11 months',
      date_trunc('month', now()), interval '1 month'
    ))::date AS month
  )
  SELECT jsonb_build_object(
    'available', EXISTS (SELECT 1 FROM health_prime_contracts),
    'source', 'D4 · integracao_d4.registros_raw (D4_INVESTIMENTOS + D4_VIGENCIA_CONTRATOS)',
    'date_field', 'data_contrato',
    'latest_contract_date', (SELECT max(data_contrato) FROM health_prime_contracts),
    'months', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'month', to_char(m.month,'YYYY-MM'),
        'contracts', coalesce(x.contracts,0),
        'clients', coalesce(x.clients,0),
        'active_contracts', coalesce(x.active_contracts,0),
        'inactive_contracts', coalesce(x.inactive_contracts,0),
        'source_status_missing', coalesce(x.source_status_missing,0)
      ) ORDER BY m.month)
      FROM months m LEFT JOIN monthly x USING(month)
    ), '[]'::jsonb)
  ) INTO v_health_prime;

  SELECT coalesce(jsonb_agg(
    CASE
      WHEN b->>'scope' = 'assessoria'
        THEN jsonb_set(
          jsonb_set(b, '{health_prime}', v_health_prime, true),
          '{app_portfolio}', coalesce(v_portfolio_by_branch->(b->>'scope'), jsonb_build_object('available',false)), true
        )
      ELSE jsonb_set(
        b, '{app_portfolio}', coalesce(v_portfolio_by_branch->(b->>'scope'), jsonb_build_object('available',false)), true
      )
    END ORDER BY b->>'name'
  ), '[]'::jsonb)
    INTO v_branches
    FROM jsonb_array_elements(coalesce(v_dashboard->'branches','[]'::jsonb)) b;

  RETURN jsonb_set(v_dashboard, '{branches}', v_branches, true);
END;
$function$;
REVOKE ALL ON FUNCTION api_comercial.crm_escopo_dashboard(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION api_comercial.crm_escopo_dashboard(text) TO authenticated;

CREATE OR REPLACE FUNCTION crm_scope_private.crm_client_details(p_scope text, p_client_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_client comercial_360.clientes%ROWTYPE;
  v_cpf text;
  v_servopa jsonb;
  v_erp jsonb;
  v_production jsonb;
  v_can_view_values boolean := false;
  v_include_consorcio boolean := false;
  v_products jsonb := '[]'::jsonb;
  v_positions jsonb := '[]'::jsonb;
  v_investment_history jsonb := '[]'::jsonb;
  v_servopa_contracts jsonb := '[]'::jsonb;
  v_events jsonb := '[]'::jsonb;
  v_opportunities jsonb := '[]'::jsonb;
  v_leads jsonb := '[]'::jsonb;
  v_contract_links jsonb;
  v_current_positions jsonb;
  v_crm_opportunities jsonb;
  v_scoped_leads jsonb;
BEGIN
  PERFORM crm_scope_private.context(p_scope);
  IF NOT crm_scope_private.client_access(p_client_id, p_scope) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'crm_client_forbidden';
  END IF;

  SELECT * INTO v_client
    FROM comercial_360.clientes c
   WHERE c.cliente_id_global = p_client_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'crm_client_not_found';
  END IF;

  SELECT coalesce(u.pode_ver_valores, false)
    INTO v_can_view_values
    FROM seguranca_comercial.usuarios u
   WHERE u.auth_user_id = (SELECT auth.uid())
     AND u.ativo = true AND u.perfil <> 'pendente'
     AND u.pode_ver_dados_pessoais = true
   LIMIT 1;
  v_can_view_values := coalesce(v_can_view_values, false);

  v_cpf := regexp_replace(coalesce(v_client.cpf_cnpj_normalizado, ''), '\D', '', 'g');

  SELECT to_jsonb(bd) INTO v_servopa
    FROM public.bd_clientes bd
   WHERE regexp_replace(coalesce(bd.nm_cpfcnpj_consorciado, ''), '\D', '', 'g') = v_cpf
   ORDER BY bd.dt_snapshot DESC NULLS LAST, bd.dt_ultimo_venda DESC NULLS LAST
   LIMIT 1;

  SELECT to_jsonb(e) INTO v_erp
    FROM erp.clients e
   WHERE regexp_replace(coalesce(e.cpf, ''), '\D', '', 'g') = v_cpf
   ORDER BY e.id DESC
   LIMIT 1;

  SELECT to_jsonb(p) INTO v_production
    FROM public.bd_producao p
   WHERE regexp_replace(coalesce(p.nm_cpfcnpj_consorciado, ''), '\D', '', 'g') = v_cpf
   ORDER BY p.dt_venda DESC NULLS LAST, p.dt_entrada DESC NULLS LAST
   LIMIT 1;

  SELECT EXISTS (
    SELECT 1 FROM comercial_360.produtos p
     WHERE p.codigo = 'CONSORCIO'
       AND crm_scope_private.product_access(p.produto_id, p_scope, false)
  ) INTO v_include_consorcio;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'produto_id', cp.produto_id,
    'produto_codigo', p.codigo,
    'produto_nome', p.nome,
    'empresa_codigo', e.codigo,
    'empresa_nome', e.nome,
    'status', cp.status,
    'data_inicio', cp.data_inicio,
    'data_fim', cp.data_fim,
    'data_vencimento', cp.data_vencimento,
    'valor_referencia', CASE WHEN v_can_view_values THEN cp.valor_referencia END,
    'responsavel', cp.responsavel,
    'conflito', cp.tem_conflito,
    'fontes', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'fonte', f.codigo,
        'papel', cf.papel_fonte,
        'sistema_origem', cf.sistema_origem,
        'tabela_origem', cf.tabela_origem,
        'referencia', cf.registro_origem_id,
        'status_origem', cf.status_origem,
        'data_inicio', cf.data_inicio_origem,
        'data_fim', cf.data_fim_origem,
        'data_vencimento', cf.data_vencimento_origem,
        'valor_origem', CASE WHEN v_can_view_values THEN cf.valor_origem END
      ) ORDER BY cf.papel_fonte, cf.coletado_em DESC)
        FROM comercial_360.cliente_produto_fontes cf
        JOIN comercial_360.fontes_dados f USING (fonte_id)
       WHERE cf.cliente_produto_id = cp.cliente_produto_id AND cf.ativo
    ), '[]'::jsonb)
  ) ORDER BY e.nome, p.nome, cp.data_inicio DESC NULLS LAST, cp.cliente_produto_id), '[]'::jsonb)
    INTO v_products
    FROM comercial_360.cliente_produtos cp
    JOIN comercial_360.produtos p USING (produto_id)
    JOIN comercial_360.empresas e USING (empresa_id)
   WHERE cp.cliente_id_global = p_client_id
     AND crm_scope_private.product_access(cp.produto_id, p_scope, false);

  v_current_positions := crm_scope_private.rows(p_scope, 'positions');
  IF v_can_view_values THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'produto_codigo', r->>'produto_codigo',
      'produto_nome', r->>'produto_nome',
      'data_referencia', r->>'data_referencia',
      'numero_cotas_ativas', nullif(r->>'numero_cotas_ativas','')::numeric,
      'valor_ativo', nullif(r->>'valor_ativo','')::numeric,
      'montante', nullif(r->>'montante','')::numeric,
      'rendimento', nullif(r->>'rendimento','')::numeric,
      'rentabilidade', nullif(r->>'rentabilidade','')::numeric,
      'aportes', nullif(r->>'aportes','')::numeric,
      'saques', nullif(r->>'saques','')::numeric,
      'saldo_final', nullif(r->>'saldo_final','')::numeric,
      'saldo_bloqueado', nullif(r->>'saldo_bloqueado','')::numeric,
      'data_vencimento', r->>'data_vencimento',
      'status_origem', r->>'status_origem',
      'fonte', r->>'tabela_origem',
      'atualizado_na_origem_em', r->>'atualizado_na_origem_em'
    ) ORDER BY r->>'produto_nome'), '[]'::jsonb)
      INTO v_positions
      FROM jsonb_array_elements(coalesce(v_current_positions,'[]'::jsonb)) r
     WHERE r->>'cliente_id_global' = p_client_id::text
       AND crm_scope_private.product_access((r->>'produto_id')::uuid, p_scope, false);
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'produto_codigo', p.codigo, 'produto_nome', p.nome, 'empresa_codigo', e.codigo,
    'data_referencia', ip.data_referencia, 'numero_cotas_ativas', ip.numero_cotas_ativas,
    'valor_ativo', CASE WHEN v_can_view_values THEN ip.valor_ativo END,
    'montante', CASE WHEN v_can_view_values THEN ip.montante END,
    'rendimento', CASE WHEN v_can_view_values THEN ip.rendimento END,
    'rentabilidade', CASE WHEN v_can_view_values THEN ip.rentabilidade END,
    'aportes', CASE WHEN v_can_view_values THEN ip.aportes END,
    'saques', CASE WHEN v_can_view_values THEN ip.saques END,
    'saldo_final', CASE WHEN v_can_view_values THEN ip.saldo_final END,
    'status_origem', ip.status_origem, 'fonte', ip.tabela_origem,
    'referencia', ip.registro_origem_id, 'coletado_em', ip.coletado_em
  ) ORDER BY ip.data_referencia DESC NULLS LAST, p.nome), '[]'::jsonb)
    INTO v_investment_history
    FROM (
      SELECT ip.*, row_number() OVER (ORDER BY ip.data_referencia DESC NULLS LAST, ip.coletado_em DESC NULLS LAST, ip.posicao_id DESC) rn
        FROM comercial_360.investimento_posicoes ip
        JOIN comercial_360.produtos p USING (produto_id)
       WHERE ip.cliente_id_global = p_client_id
         AND crm_scope_private.product_access(ip.produto_id, p_scope, false)
    ) ip
    JOIN comercial_360.produtos p USING (produto_id)
    JOIN comercial_360.empresas e USING (empresa_id)
   WHERE ip.rn <= 100;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'produto_codigo', p.codigo, 'produto_nome', p.nome, 'empresa_nome', e.nome,
    'evento', ev.tipo_evento, 'data', ev.data_evento, 'status', ev.status_origem,
    'valor', CASE WHEN v_can_view_values THEN ev.valor_evento END,
    'fonte', ev.sistema_origem || ' · ' || ev.tabela_origem,
    'referencia', ev.registro_origem_id
  ) ORDER BY ev.data_evento DESC NULLS LAST, ev.coletado_em DESC NULLS LAST), '[]'::jsonb)
    INTO v_events
    FROM comercial_360.cliente_produto_eventos ev
    JOIN comercial_360.produtos p ON p.produto_id = ev.produto_id
    JOIN comercial_360.empresas e USING (empresa_id)
   WHERE ev.cliente_id_global = p_client_id
     AND crm_scope_private.product_access(ev.produto_id, p_scope, false);

  IF v_include_consorcio AND length(v_cpf) >= 11 THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'contrato', p.nr_contrato, 'grupo', p.nr_grupo, 'cota', p.nr_cota,
      'produto', p.ds_produto, 'segmento', p.ds_segmento, 'status', p.ds_situacao,
      'data_venda', p.dt_venda, 'data_entrada', p.dt_entrada,
      'data_contemplacao', p.dt_contemplacao, 'data_cancelamento', p.dt_cancelamento,
      'data_alienacao', p.dt_aliena,
      'credito', CASE WHEN v_can_view_values THEN p.vl_credito END,
      'parcela', CASE WHEN v_can_view_values THEN p.vl_parcela END,
      'credito_contemplado', CASE WHEN v_can_view_values THEN p.vl_credito_contemplado END,
      'contemplado', p.st_contemplado, 'alienado', p.st_alienado,
      'seguro', p.st_seguro, 'flex', p.st_flex,
      'inadimplencia', CASE WHEN i.id IS NULL THEN NULL ELSE jsonb_build_object(
        'ativa', i.st_ativo,
        'parcelas', i.qt_atr,
        'valor_em_atraso', CASE WHEN v_can_view_values THEN i.vl_atraso END,
        'primeira_ocorrencia', i.dt_primeira_ocorrencia,
        'ultima_ocorrencia', i.dt_ultima_ocorrencia
      ) END
    ) ORDER BY p.dt_venda DESC NULLS LAST, p.nr_contrato), '[]'::jsonb)
      INTO v_servopa_contracts
      FROM public.bd_producao p
      LEFT JOIN LATERAL (
        SELECT i.id, i.st_ativo, i.qt_atr, i.vl_atraso, i.dt_primeira_ocorrencia, i.dt_ultima_ocorrencia
          FROM public.inadimplentes i
         WHERE i.nr_contrato = p.nr_contrato
         ORDER BY i.st_ativo DESC NULLS LAST, i.dt_ultima_ocorrencia DESC NULLS LAST, i.id DESC
         LIMIT 1
      ) i ON true
     WHERE regexp_replace(coalesce(p.nm_cpfcnpj_consorciado,''), '\D', '', 'g') = v_cpf;
  END IF;

  v_crm_opportunities := crm_scope_private.rows(p_scope, 'opportunities');
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'oportunidade_id', r->>'oportunidade_id', 'produto_nome', r->>'produto_nome',
    'etapa_nome', r->>'etapa_nome', 'etapa_tipo', r->>'etapa_tipo',
    'valor_potencial', CASE WHEN v_can_view_values THEN nullif(r->>'valor_potencial','')::numeric END,
    'origem', r->>'origem_oportunidade', 'proxima_acao', r->>'proxima_acao',
    'proxima_acao_em', r->>'proxima_acao_em', 'previsao_fechamento', r->>'previsao_fechamento',
    'criado_em', r->>'criado_em', 'fechada_em', r->>'fechada_em', 'motivo_perda', r->>'motivo_perda'
  ) ORDER BY r->>'proxima_acao_em' NULLS LAST, r->>'criado_em' DESC), '[]'::jsonb)
    INTO v_opportunities
    FROM jsonb_array_elements(coalesce(v_crm_opportunities,'[]'::jsonb)) r
   WHERE r->>'cliente_id_global' = p_client_id::text;

  v_scoped_leads := crm_scope_private.rows(p_scope, 'leads');
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'lead_id', r->>'lead_id', 'produto_nome', r->>'produto_nome',
    'status', r->>'status', 'origem', r->>'origem', 'origem_tipo', r->>'origem_tipo',
    'data_entrada', r->>'data_entrada', 'objetivo', r->>'objetivo',
    'credito_desejado', CASE WHEN v_can_view_values THEN coalesce(r->>'faixa_valor',r->'detalhes'->>'credito_desejado') END,
    'parcela_desejada', CASE WHEN v_can_view_values THEN coalesce(r->>'investimento_mensal',r->'detalhes'->>'parcela_desejada') END,
    'interesse_simulacao', r->>'interesse_simulacao'
  ) ORDER BY r->>'data_entrada' DESC), '[]'::jsonb)
    INTO v_leads
    FROM jsonb_array_elements(coalesce(v_scoped_leads,'[]'::jsonb)) r
   WHERE r->>'cliente_id_global' = p_client_id::text;

  RETURN jsonb_build_object(
    'cliente_id_global', v_client.cliente_id_global,
    'nome_completo', coalesce(nullif(btrim(v_servopa->>'nm_consorciado'), ''), nullif(btrim(v_erp->>'full_name'), ''), v_client.nome_preferencial),
    'cpf_cnpj', v_client.cpf_cnpj_normalizado,
    'endereco', coalesce(nullif(btrim(v_client.endereco_cadastral), ''), nullif(btrim(v_servopa->>'nm_endereco_consorciado'), ''),
      nullif(concat_ws(', ', nullif(v_erp->>'address_street', ''), nullif(v_erp->>'address_district', ''), nullif(v_erp->>'address_city', ''), nullif(v_erp->>'address_state', ''), nullif(v_erp->>'address_zip', '')), '')),
    'pix', nullif(btrim(v_erp->>'pix_key'), ''),
    'whatsapp', coalesce(nullif(btrim(v_servopa->>'cd_cel_consorciado'), ''), nullif(btrim(v_servopa->>'cd_fone_consorciado'), ''),
      nullif(btrim(v_production->>'cd_whatsapp'), ''), nullif(btrim(v_erp->>'phone'), ''), v_client.telefone_preferencial),
    'email', coalesce(nullif(btrim(v_servopa->>'nm_email_consorciado'), ''), nullif(btrim(v_erp->>'email'), ''), v_client.email_preferencial),
    'data_nascimento', v_servopa->>'dt_nasc',
    'status_cliente', v_client.status_cliente,
    'fonte_dados', CASE WHEN v_servopa IS NOT NULL THEN 'Cadastro Servopa + CRM' ELSE 'Cadastro CRM + ERP' END,
    'can_view_values', v_can_view_values,
    'products', v_products,
    'current_positions', v_positions,
    'investment_history', v_investment_history,
    'contract_events', v_events,
    'servopa_contracts', v_servopa_contracts,
    'opportunities', v_opportunities,
    'leads', v_leads,
    'portfolio_note', 'A posição atual segue a projeção segura existente. Histórico por linha é exibido como rastreabilidade e não deve ser somado como novas posições.'
  );
END;
$function$;

COMMENT ON FUNCTION crm_scope_private.crm_app_portfolio(text) IS
  'Retorna posições atuais do App por escopo de empresa, separa subtotal conciliado de ações pendentes e respeita a permissão de valores.';
COMMENT ON FUNCTION api_comercial.crm_escopo_dashboard(text) IS
  'Dashboard por empresa com produção Saúde Prime do D4 e composição App com pendências explícitas.';
COMMENT ON FUNCTION crm_scope_private.crm_client_details(text,uuid) IS
  'Ficha Comercial 360 com vínculos, fontes, posições, histórico contratual e oportunidades limitados ao escopo e às permissões do usuário.';
