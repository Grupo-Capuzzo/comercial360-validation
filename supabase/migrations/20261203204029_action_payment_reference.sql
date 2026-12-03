-- Action dates come from payment/reference data, never from a manual portfolio snapshot.
-- Avoid treating repeated or incomplete action snapshots as confirmed participation.
-- Count portfolio customers by the source email key and separate company
-- participation percentages from condominium quota totals.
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
    SELECT p.produto_id, p.codigo, p.nome, p.empresa_id, m.slug,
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
           ip.status_origem, ip.coletado_em, ip.atualizado_na_origem_em,
           lower(nullif(btrim(r.email_normalizado), '')) AS email_normalizado
      FROM comercial_360.investimento_posicoes ip
      JOIN app_products ap ON ap.produto_id = ip.produto_id
      LEFT JOIN integracao_grupo_app.registros_raw r
        ON r.tabela_origem = ip.tabela_origem
       AND r.registro_origem_id = ip.registro_origem_id
     WHERE ap.tabela_origem IS NOT NULL
       AND ip.tabela_origem = ap.tabela_origem
     ORDER BY ip.cliente_id_global, ip.produto_id,
              ip.data_referencia DESC NULLS LAST,
              ip.atualizado_na_origem_em DESC NULLS LAST,
              ip.coletado_em DESC NULLS LAST,
              ip.posicao_id DESC
  ), action_source AS (
    SELECT ap.produto_id, ap.codigo,
           lower(nullif(btrim(r.email_normalizado), '')) AS email,
           CASE WHEN ap.codigo = 'ACOES_ETHER_NEXUS'
             THEN nullif(r.payload->>'data_pagamento', '')::date
             ELSE NULL::date
           END AS reference_date,
           nullif(r.payload->>'percentual', '')::numeric AS participation_percentage,
           nullif(r.payload->>'rendimento_mensal', '')::numeric AS reported_return,
           nullif(btrim(r.payload->>'investidor'), '') AS client_name,
           lower(btrim(coalesce(r.payload->>'status', ''))) AS source_status
      FROM app_products ap
      JOIN integracao_grupo_app.registros_raw r
        ON r.tabela_origem = ap.tabela_origem
     WHERE ap.codigo LIKE 'ACOES_%'
       AND r.status_processamento = 'processado'
  ), latest_action_by_email AS (
    SELECT produto_id, email, max(reference_date) AS reference_date
      FROM action_source
     WHERE email IS NOT NULL
     GROUP BY produto_id, email
  ), action_by_client AS (
    SELECT s.produto_id, s.email,
           coalesce(min(s.client_name), 'Cliente') AS client_name,
           CASE WHEN count(*) = 1 THEN max(s.participation_percentage) END AS participation_percentage,
           CASE WHEN count(*) = 1 THEN max(s.reported_return) END AS latest_reported_return,
           count(*) AS selected_position_rows,
           max(s.reference_date) AS latest_reference
      FROM action_source s
      JOIN latest_action_by_email latest
        ON latest.produto_id = s.produto_id
       AND latest.email = s.email
       AND latest.reference_date IS NOT DISTINCT FROM s.reference_date
     WHERE s.source_status = 'ativo'
     GROUP BY s.produto_id, s.email
  ), action_metrics AS (
    SELECT produto_id,
           CASE WHEN bool_and(participation_percentage IS NOT NULL)
             THEN sum(participation_percentage) END AS participation_percentage,
           CASE WHEN bool_and(selected_position_rows = 1)
             THEN sum(latest_reported_return) END AS latest_reported_return,
           max(latest_reference) AS latest_reference,
           bool_or(selected_position_rows > 1 OR participation_percentage IS NULL) AS has_ambiguous_positions,
           coalesce(jsonb_agg(jsonb_build_object(
             'email', email,
             'name', client_name,
             'participation_percentage', participation_percentage
           ) ORDER BY lower(client_name), email), '[]'::jsonb) AS participation_by_client
      FROM action_by_client
     GROUP BY produto_id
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
           CASE
             WHEN ap.codigo LIKE 'ACOES_%' THEN 'actions'
             WHEN ap.codigo IN ('AGRONEGOCIO','CONSTRUCAO_CIVIL','SAUDE_PRIME') THEN 'condominiums'
             ELSE 'other'
           END AS category,
           count(DISTINCT lp.email_normalizado)::bigint AS customer_summaries,
           count(DISTINCT lp.email_normalizado)::bigint AS customers,
           CASE WHEN ap.codigo LIKE 'ACOES_%' THEN NULL::numeric
             ELSE coalesce(sum(lp.numero_cotas_ativas) FILTER (WHERE lower(coalesce(lp.status_origem,'')) NOT IN ('reservado','cancelado','inativo','encerrado','desistência')),0)
           END AS active_quotas,
           CASE WHEN v_can_view_values AND ap.codigo <> 'ACOES_ETHER_NEXUS'
             THEN sum(coalesce(lp.valor_ativo, lp.montante, lp.saldo_final)) FILTER (WHERE lower(coalesce(lp.status_origem,'')) NOT IN ('reservado','cancelado','inativo','encerrado','desistência')) END AS principal_value,
           CASE WHEN v_can_view_values AND ap.codigo LIKE 'ACOES_%'
             THEN am.latest_reported_return
             WHEN v_can_view_values THEN sum(lp.rendimento)
           END AS latest_reported_return,
           CASE WHEN ap.codigo LIKE 'ACOES_%' THEN am.latest_reference
             ELSE max(lp.data_referencia)
           END AS latest_reference,
           coalesce(ar.source_rows,0) AS source_rows,
           coalesce(ar.pending_rows,0) AS pending_source_rows,
           ar.collected_at,
           coalesce(ss.active_source_rows,0) AS active_source_rows,
           coalesce(ss.reserved_source_rows,0) AS reserved_source_rows,
           coalesce(ss.closed_source_rows,0) AS closed_source_rows,
           am.participation_percentage AS participation_percentage,
           coalesce(am.participation_by_client,'[]'::jsonb) AS participation_by_client,
           (ap.codigo NOT LIKE 'ACOES_%') AS included_in_validated_subtotal,
           (coalesce(ar.pending_rows,0) > 0
             OR (ap.codigo LIKE 'ACOES_%' AND coalesce(am.has_ambiguous_positions, false))) AS requires_reconciliation
      FROM app_products ap
      LEFT JOIN latest_positions lp ON lp.produto_id = ap.produto_id
      LEFT JOIN app_raw ar ON ar.produto_id = ap.produto_id
      LEFT JOIN source_status ss ON ss.produto_id = ap.produto_id
      LEFT JOIN action_metrics am ON am.produto_id = ap.produto_id
     GROUP BY ap.slug, ap.produto_id, ap.codigo, ap.nome,
              ar.source_rows, ar.pending_rows, ar.collected_at,
              ss.active_source_rows, ss.reserved_source_rows, ss.closed_source_rows,
              am.participation_percentage, am.latest_reported_return,
              am.latest_reference, am.participation_by_client, am.has_ambiguous_positions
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
             'category', category,
             'customer_summaries', customer_summaries,
             'customers', customers,
             'active_quotas', active_quotas,
             'participation_percentage', CASE WHEN v_can_view_values AND category = 'actions' THEN participation_percentage END,
             'participation_by_client', CASE WHEN v_can_view_values AND category = 'actions' THEN participation_by_client ELSE '[]'::jsonb END,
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
               WHEN category = 'actions' AND requires_reconciliation THEN 'Participação em revisão: há linhas repetidas ou percentual ausente para um e-mail; não foi somada. Ações ficam fora do subtotal dos condomínios.'
                WHEN category = 'actions' THEN 'Percentuais informados por cliente usando o e-mail e a posição ativa mais recente; ações ficam fora do subtotal dos condomínios.'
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
      WHEN pending_source_rows > 0
        THEN 'Subtotal conciliado sem as ações. Linhas pendentes aguardam revisão de identidade no cadastro.'
      WHEN coalesce(requires_reconciliation,false)
        THEN 'Há participações acionárias em revisão porque a origem contém linhas repetidas ou percentuais ausentes.'
      ELSE 'Clientes contados por e-mail. Condomínios, cotas e ações percentuais são apresentados em grupos separados.'
    END,
    'products', products
  )), '{}'::jsonb)
    INTO v_result
    FROM branch_metrics;

  RETURN v_result;
END;
$function$;
