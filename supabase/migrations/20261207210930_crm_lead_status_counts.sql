CREATE OR REPLACE FUNCTION crm_scope_private.crm_executive_dashboard_with_leads(p_scope text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_dashboard jsonb;
  v_branches jsonb;
  v_can_view_values boolean;
  v_delinquency jsonb;
BEGIN
  v_dashboard := crm_scope_private.crm_executive_dashboard(p_scope);
  v_can_view_values := coalesce((v_dashboard->>'can_view_values')::boolean, false);

  WITH branches AS (
    SELECT b AS branch, b->>'scope' AS slug
      FROM jsonb_array_elements(coalesce(v_dashboard->'branches', '[]'::jsonb)) b
     WHERE jsonb_typeof(b) = 'object'
  ), accessible_products AS MATERIALIZED (
    SELECT DISTINCT m.slug, p.produto_id, p.codigo AS product_code, p.nome AS product_name
      FROM branches b
      JOIN crm_scope_private.company_map m ON m.slug = b.slug
      JOIN comercial_360.produtos p ON p.empresa_id = m.empresa_id
     WHERE crm_scope_private.product_access(p.produto_id, p_scope, false)
  ), lead_rows AS (
    SELECT ap.slug,
           ap.product_code,
           ap.product_name,
           l.lead_id,
           lower(coalesce(l.status, '')) AS status,
           lower(coalesce(nullif(btrim(l.objetivo), ''), nullif(btrim(l.detalhes->>'objetivo'), ''), '')) AS objective,
           coalesce(nullif(btrim(l.faixa_valor), ''), nullif(btrim(l.detalhes->>'faixa_credito'), ''),
                    nullif(btrim(l.detalhes->>'credito_desejado'), ''), nullif(btrim(l.detalhes->>'valor_credito'), '')) IS NOT NULL AS credit_known,
           coalesce(nullif(btrim(l.investimento_mensal), ''), nullif(btrim(l.detalhes->>'parcela'), ''),
                    nullif(btrim(l.detalhes->>'valor_parcela'), ''), nullif(btrim(l.detalhes->>'parcela_desejada'), '')) IS NOT NULL AS installment_known,
           lower(coalesce(l.interesse_simulacao, l.detalhes->>'interesse_simulacao', '')) IN ('sim', 'true', 'yes') AS simulation_requested,
           nullif(l.detalhes->>'crm_oportunidade_id', '') IS NOT NULL AS in_funnel,
           l.origem = 'Atendimento WhatsApp Cazu'
             AND lower(coalesce(l.origem_tipo, '')) = 'hermes'
             AND l.data_entrada >= '2026-11-01 00:00:00-03'::timestamptz
             AND l.data_entrada < '2026-12-01 00:00:00-03'::timestamptz AS cazu_november
      FROM accessible_products ap
      JOIN comercial_360.leads l ON l.produto_id = ap.produto_id
  ), product_metrics AS (
    SELECT slug, product_code, product_name,
           count(*)::bigint AS total,
           count(*) FILTER (WHERE in_funnel)::bigint AS in_funnel,
           count(*) FILTER (WHERE NOT in_funnel)::bigint AS out_of_funnel,
           count(*) FILTER (WHERE status = 'novo' AND NOT in_funnel)::bigint AS new_for_follow_up,
           count(*) FILTER (WHERE status IN ('nao_convertido','perdido') AND NOT in_funnel)::bigint AS not_converted_count,
           count(*) FILTER (WHERE status = 'perdido')::bigint AS lost_count,
           count(*) FILTER (WHERE objective <> '')::bigint AS objective_known,
           count(*) FILTER (WHERE objective ~ 'im[oó]vel')::bigint AS objective_home,
           count(*) FILTER (WHERE objective ~ '(^|[^[:alpha:]])m[oó]vel')::bigint AS objective_vehicle,
           count(*) FILTER (WHERE credit_known)::bigint AS credit_known,
           count(*) FILTER (WHERE installment_known)::bigint AS installment_known,
           count(*) FILTER (WHERE simulation_requested)::bigint AS simulation_requested,
           count(*) FILTER (WHERE cazu_november)::bigint AS cazu_november
      FROM lead_rows
     GROUP BY slug, product_code, product_name
  ), branch_metrics AS (
    SELECT b.slug,
           jsonb_build_object(
             'total', count(l.lead_id),
             'in_funnel', count(l.lead_id) FILTER (WHERE l.in_funnel),
             'out_of_funnel', count(l.lead_id) FILTER (WHERE NOT l.in_funnel),
             'new_for_follow_up', count(l.lead_id) FILTER (WHERE l.status = 'novo' AND NOT l.in_funnel),
             'not_converted_count', count(l.lead_id) FILTER (WHERE l.status IN ('nao_convertido','perdido') AND NOT l.in_funnel),
             'lost_count', count(l.lead_id) FILTER (WHERE l.status = 'perdido'),
             'objective_known', count(l.lead_id) FILTER (WHERE l.objective <> ''),
             'credit_known', count(l.lead_id) FILTER (WHERE l.credit_known),
             'installment_known', count(l.lead_id) FILTER (WHERE l.installment_known),
             'simulation_requested', count(l.lead_id) FILTER (WHERE l.simulation_requested),
             'cazu_november', count(l.lead_id) FILTER (WHERE l.cazu_november),
             'products', coalesce((
               SELECT jsonb_agg(jsonb_build_object(
                 'code', pm.product_code, 'name', pm.product_name,
                 'total', pm.total, 'in_funnel', pm.in_funnel, 'out_of_funnel', pm.out_of_funnel,
                 'new_for_follow_up', pm.new_for_follow_up, 'not_converted_count', pm.not_converted_count,
                 'lost_count', pm.lost_count, 'objective_known', pm.objective_known,
                 'objective_home', pm.objective_home, 'objective_vehicle', pm.objective_vehicle,
                 'credit_known', pm.credit_known, 'installment_known', pm.installment_known,
                 'simulation_requested', pm.simulation_requested, 'cazu_november', pm.cazu_november
               ) ORDER BY pm.total DESC, pm.product_name)
                 FROM product_metrics pm WHERE pm.slug = b.slug
             ), '[]'::jsonb)
           ) AS metrics
      FROM branches b
      LEFT JOIN lead_rows l ON l.slug = b.slug
     GROUP BY b.slug
  ), enriched AS (
    SELECT b.slug,
           jsonb_set(b.branch, '{lead_metrics}', coalesce(bm.metrics, '{}'::jsonb), true) AS branch
      FROM branches b
      LEFT JOIN branch_metrics bm ON bm.slug = b.slug
  )
  SELECT coalesce(jsonb_agg(
    CASE
      WHEN e.slug = 'cred'
       AND e.branch->'servopa'->>'available' = 'true'
       AND v_delinquency IS NOT NULL
        THEN jsonb_set(e.branch, '{servopa,delinquency}', v_delinquency, true)
      ELSE e.branch
    END ORDER BY e.branch->>'name'
  ), '[]'::jsonb)
    INTO v_branches
    FROM enriched e;

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(coalesce(v_dashboard->'branches', '[]'::jsonb)) b
     WHERE b->>'scope' = 'cred' AND b->'servopa'->>'available' = 'true'
  ) THEN
    WITH active_rows AS (
      SELECT i.id, i.nr_contrato, i.vl_atraso, i.qt_atr,
             max(nullif(regexp_replace(coalesce(b.nm_cpfcnpj_consorciado, ''), '\D', '', 'g'), '')) AS cpf
        FROM public.inadimplentes i
        LEFT JOIN public.bd_producao b ON b.nr_contrato = i.nr_contrato
       WHERE i.st_ativo IS TRUE
       GROUP BY i.id, i.nr_contrato, i.vl_atraso, i.qt_atr
    )
    SELECT jsonb_build_object(
      'contracts', (SELECT count(DISTINCT nr_contrato) FROM active_rows),
      'clients', (SELECT count(DISTINCT cpf) FROM active_rows WHERE cpf IS NOT NULL),
      'overdue_value', CASE WHEN v_can_view_values THEN (SELECT sum(vl_atraso) FROM active_rows) END,
      'overdue_installments', (SELECT coalesce(sum(qt_atr), 0) FROM active_rows),
      'history_contracts', (
        SELECT count(DISTINCT old.nr_contrato)
          FROM public.inadimplentes old
         WHERE old.st_ativo IS FALSE
           AND NOT EXISTS (SELECT 1 FROM public.inadimplentes current WHERE current.nr_contrato = old.nr_contrato AND current.st_ativo IS TRUE)
      ),
      'history_available', false,
      'history_reason', 'A ausência na lista atual não confirma regularização; a fonte não oferece histórico estruturado de pagamentos.'
    ) INTO v_delinquency;
  END IF;

  RETURN jsonb_set(v_dashboard, '{branches}', v_branches, true);
END;
$function$
