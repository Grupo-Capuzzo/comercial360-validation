-- Keep executive aggregation below the authenticated statement timeout.
-- Authorization remains unchanged; materialize company/product sets before scanning source rows.
CREATE OR REPLACE FUNCTION crm_scope_private.crm_executive_dashboard(p_scope text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET jit TO 'off'
AS $function$
DECLARE
  v_context jsonb;
  v_portal_user_id bigint;
  v_crm_user_id uuid;
  v_is_admin boolean := false;
  v_can_view_values boolean := false;
BEGIN
  v_context := crm_scope_private.context(p_scope);
  IF NOT coalesce((v_context->>'mapped')::boolean, false) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='company_mapping_pending';
  END IF;

  v_portal_user_id := crm_scope_private.erp_user();
  v_crm_user_id := seguranca_comercial.crm_usuario_operacional(false);

  SELECT coalesce(u.perfil = 'admin', false)
    INTO v_is_admin
    FROM erp.portal_usuarios u
   WHERE u.id = v_portal_user_id;

  SELECT coalesce(u.pode_ver_valores, false)
    INTO v_can_view_values
    FROM seguranca_comercial.usuarios u
   WHERE u.auth_user_id = (SELECT auth.uid())
     AND u.ativo = true
     AND u.perfil <> 'pendente'
     AND u.pode_ver_dados_pessoais = true
   LIMIT 1;
  v_can_view_values := coalesce(v_can_view_values, false);
  v_is_admin := coalesce(v_is_admin, false) OR EXISTS (SELECT 1 FROM crm_scope_private.dashboard_group_access a WHERE a.auth_user_id = (SELECT auth.uid()));

  RETURN (
    WITH accessible_companies AS MATERIALIZED (
      SELECT m.slug, m.nome, m.empresa_id
        FROM crm_scope_private.company_map m
       WHERE m.validated_at IS NOT NULL
         AND crm_scope_private.company_access(m.empresa_id, false)
         AND (
           p_scope = 'geral' AND crm_scope_private.general_access()
           OR (m.slug = p_scope OR m.empresa_id::text = p_scope)
         )
    ),
    opportunities AS (
      SELECT
        c.slug,
        c.nome AS empresa_nome,
        p.codigo AS produto_codigo,
        p.nome AS produto_nome,
        e.codigo AS etapa_codigo,
        e.nome AS etapa_nome,
        e.tipo AS etapa_tipo,
        e.ordem AS etapa_ordem,
        o.oportunidade_id,
        CASE WHEN v_can_view_values THEN o.valor_potencial END AS valor,
        o.criado_em,
        o.fechada_em,
        nullif(btrim(o.motivo_perda), '') AS motivo_perda
      FROM crm.oportunidades o
      JOIN comercial_360.produtos p USING (produto_id)
      JOIN accessible_companies c ON c.empresa_id = p.empresa_id
      JOIN crm.pipeline_etapas e USING (etapa_id)
      WHERE crm_scope_private.product_access(o.produto_id, p_scope, false)
        AND (v_is_admin OR o.responsavel_usuario_id = v_crm_user_id)
    ),
    branch_metrics AS (
      SELECT
        c.slug,
        count(o.oportunidade_id)::bigint AS total,
        count(o.oportunidade_id) FILTER (WHERE o.etapa_tipo = 'aberta')::bigint AS open_count,
        count(o.oportunidade_id) FILTER (WHERE o.etapa_tipo = 'ganha')::bigint AS won_count,
        count(o.oportunidade_id) FILTER (WHERE o.etapa_tipo = 'perdida')::bigint AS lost_count,
        count(o.oportunidade_id) FILTER (WHERE upper(o.etapa_codigo) = 'PROPOSTA')::bigint AS proposal_count,
        sum(o.valor) FILTER (WHERE o.etapa_tipo = 'aberta') AS open_value,
        sum(o.valor) FILTER (WHERE o.etapa_tipo = 'ganha') AS won_value,
        sum(o.valor) FILTER (WHERE o.etapa_tipo = 'perdida') AS lost_value,
        CASE
          WHEN count(o.oportunidade_id) FILTER (WHERE o.etapa_tipo IN ('ganha','perdida')) = 0 THEN NULL
          ELSE round(
            100.0 * count(o.oportunidade_id) FILTER (WHERE o.etapa_tipo = 'ganha')
            / nullif(count(o.oportunidade_id) FILTER (WHERE o.etapa_tipo IN ('ganha','perdida')), 0),
            1
          )
        END AS win_rate
      FROM accessible_companies c
      LEFT JOIN opportunities o ON o.slug = c.slug
      GROUP BY c.slug
    ),
    stage_metrics AS (
      SELECT slug, etapa_codigo, etapa_nome, etapa_tipo, etapa_ordem,
             count(*)::bigint AS total, sum(valor) AS valor
        FROM opportunities
       GROUP BY slug, etapa_codigo, etapa_nome, etapa_tipo, etapa_ordem
    ),
    product_metrics AS (
      SELECT slug, produto_codigo, produto_nome,
             count(*)::bigint AS total,
             count(*) FILTER (WHERE etapa_tipo = 'aberta')::bigint AS open_count,
             count(*) FILTER (WHERE etapa_tipo = 'ganha')::bigint AS won_count,
             count(*) FILTER (WHERE etapa_tipo = 'perdida')::bigint AS lost_count,
             sum(valor) FILTER (WHERE etapa_tipo = 'aberta') AS open_value,
             sum(valor) FILTER (WHERE etapa_tipo = 'ganha') AS won_value,
             sum(valor) FILTER (WHERE etapa_tipo = 'perdida') AS lost_value
        FROM opportunities
       GROUP BY slug, produto_codigo, produto_nome
    ),
    loss_metrics AS (
      SELECT slug, motivo_perda,
             count(*)::bigint AS total,
             sum(valor) AS valor
        FROM opportunities
       WHERE etapa_tipo = 'perdida'
         AND motivo_perda IS NOT NULL
       GROUP BY slug, motivo_perda
    ),
    months AS (
      SELECT (generate_series(
        date_trunc('month', now()) - interval '11 months',
        date_trunc('month', now()),
        interval '1 month'
      ))::date AS mes
    ),
    created_by_month AS (
      SELECT slug, date_trunc('month', criado_em)::date AS mes,
             count(*)::bigint AS total,
             sum(valor) AS valor
        FROM opportunities
       WHERE criado_em >= date_trunc('month', now()) - interval '11 months'
       GROUP BY slug, date_trunc('month', criado_em)::date
    ),
    won_by_month AS (
      SELECT slug, date_trunc('month', fechada_em)::date AS mes,
             count(*)::bigint AS total,
             sum(valor) AS valor
        FROM opportunities
       WHERE etapa_tipo = 'ganha'
         AND fechada_em >= date_trunc('month', now()) - interval '11 months'
       GROUP BY slug, date_trunc('month', fechada_em)::date
    ),
    servopa_summary AS (
      SELECT
        count(*)::bigint AS records_total,
        count(*) FILTER (WHERE upper(coalesce(ds_situacao,'')) <> 'ESTORNADO')::bigint AS sold_count,
        count(*) FILTER (WHERE upper(coalesce(ds_situacao,'')) = 'ATIVO')::bigint AS active_count,
        count(*) FILTER (WHERE upper(coalesce(ds_situacao,'')) = 'CANCELADO')::bigint AS cancelled_count,
        count(*) FILTER (WHERE upper(coalesce(ds_situacao,'')) = 'ESTORNADO')::bigint AS reversed_count,
        CASE WHEN v_can_view_values THEN sum(vl_credito) FILTER (WHERE upper(coalesce(ds_situacao,'')) <> 'ESTORNADO') END AS sold_credit,
        CASE WHEN v_can_view_values THEN sum(vl_credito) FILTER (WHERE upper(coalesce(ds_situacao,'')) = 'ATIVO') END AS active_credit,
        CASE WHEN v_can_view_values THEN avg(vl_credito) FILTER (WHERE upper(coalesce(ds_situacao,'')) <> 'ESTORNADO') END AS avg_sold_ticket,
        CASE WHEN v_can_view_values THEN avg(vl_credito) FILTER (WHERE upper(coalesce(ds_situacao,'')) = 'ATIVO') END AS avg_active_ticket,
        CASE WHEN v_can_view_values THEN avg(vl_parcela) FILTER (WHERE upper(coalesce(ds_situacao,'')) = 'ATIVO') END AS avg_active_installment,
        count(*) FILTER (WHERE st_contemplado = 'S')::bigint AS contemplated_count,
        count(*) FILTER (WHERE st_alienado = 'S')::bigint AS alienated_count,
        count(*) FILTER (WHERE st_seguro = 'S')::bigint AS insured_count,
        count(*) FILTER (WHERE upper(coalesce(ds_situacao,'')) = 'ATIVO' AND st_seguro = 'S')::bigint AS active_insured_count,
        count(*) FILTER (WHERE st_flex = 'S')::bigint AS flex_count,
        max(dt_venda) AS last_sale
      FROM public.bd_producao
      WHERE v_is_admin
    ),
    servopa_products AS (
      SELECT coalesce(ds_produto, 'Produto não informado') AS produto,
             coalesce(ds_segmento, 'Segmento não informado') AS segmento,
             count(*) FILTER (WHERE upper(coalesce(ds_situacao,'')) <> 'ESTORNADO')::bigint AS contratos,
             count(*) FILTER (WHERE upper(coalesce(ds_situacao,'')) = 'ATIVO')::bigint AS ativos,
             CASE WHEN v_can_view_values THEN sum(vl_credito) FILTER (WHERE upper(coalesce(ds_situacao,'')) <> 'ESTORNADO') END AS credito_vendido,
             CASE WHEN v_can_view_values THEN sum(vl_credito) FILTER (WHERE upper(coalesce(ds_situacao,'')) = 'ATIVO') END AS credito_ativo
        FROM public.bd_producao
       WHERE v_is_admin
       GROUP BY coalesce(ds_produto, 'Produto não informado'), coalesce(ds_segmento, 'Segmento não informado')
    ),
    servopa_history AS (
      SELECT p.*, nullif(regexp_replace(nm_cpfcnpj_consorciado,'[^0-9]','','g'),'') AS documento,
        min(dt_venda) over (partition by regexp_replace(nm_cpfcnpj_consorciado,'[^0-9]','','g')) AS primeira_venda
      FROM public.bd_producao p WHERE v_is_admin AND upper(coalesce(ds_situacao,'')) <> 'ESTORNADO'
    ), servopa_monthly AS (
      SELECT date_trunc('month', dt_venda)::date AS mes,
             count(distinct nr_contrato)::bigint AS contratos,
             count(distinct documento) compradores,
             count(distinct documento) filter(where date_trunc('month',primeira_venda)=date_trunc('month',dt_venda)) novos,
             CASE WHEN v_can_view_values THEN sum(vl_credito) FILTER (WHERE upper(coalesce(ds_situacao,'')) <> 'ESTORNADO') END AS credito
        FROM servopa_history
       WHERE v_is_admin
         AND dt_venda >= date_trunc('month', now()) - interval '11 months'
       GROUP BY date_trunc('month', dt_venda)::date
    ),
    health_prime_records AS (
      SELECT
        coalesce(nullif(trim(cf.registro_origem_id), ''), cp.cliente_produto_id::text) AS contract_key,
        cp.cliente_produto_id,
        cp.cliente_id_global,
        cp.status AS link_status,
        cf.data_inicio_origem,
        cf.status_origem
      FROM comercial_360.cliente_produto_fontes cf
      JOIN comercial_360.cliente_produtos cp USING (cliente_produto_id)
      JOIN comercial_360.produtos p USING (produto_id)
      JOIN comercial_360.empresas e USING (empresa_id)
      JOIN comercial_360.fontes_dados f USING (fonte_id)
      WHERE p.codigo = 'SAUDE_PRIME'
        AND e.codigo = 'CAPUZZO_ASSESSORIA'
        AND f.codigo = 'D4'
        AND f.ativa IS TRUE
        AND cf.ativo IS TRUE
        AND cf.papel_fonte = 'mestre_contratual'
        AND cf.sistema_origem = 'contratos_Projeto-Capuzzo'
        AND cf.tabela_origem = 'assinados_investimento'
        AND coalesce(cf.status_origem, '') <> 'duplicidade_de_extracao'
        AND cf.data_inicio_origem >= date_trunc('month', now()) - interval '11 months'
        AND cf.data_inicio_origem <= current_date
    ),
    health_prime_monthly AS (
      SELECT
        date_trunc('month', data_inicio_origem)::date AS mes,
        count(DISTINCT contract_key)::bigint AS contracts,
        count(DISTINCT cliente_id_global)::bigint AS clients,
        count(DISTINCT contract_key) FILTER (WHERE lower(coalesce(link_status, '')) = 'ativo')::bigint AS active_contracts,
        count(DISTINCT contract_key) FILTER (WHERE lower(coalesce(link_status, '')) IN ('inativo', 'cancelado'))::bigint AS inactive_contracts,
        count(DISTINCT contract_key) FILTER (WHERE status_origem IS NULL)::bigint AS source_status_missing
      FROM health_prime_records
      GROUP BY date_trunc('month', data_inicio_origem)::date
    ),
    servopa_delinquency AS (
      SELECT count(DISTINCT i.nr_contrato)::bigint AS contracts,
             count(DISTINCT b.nm_cpfcnpj_consorciado)::bigint AS clients,
             CASE WHEN v_can_view_values THEN sum(i.vl_atraso) END AS overdue_value,
             sum(i.qt_atr)::bigint AS overdue_installments
        FROM public.inadimplentes i
        JOIN public.bd_producao b ON b.nr_contrato = i.nr_contrato
       WHERE v_is_admin
         AND i.st_ativo IS TRUE
         AND upper(coalesce(b.ds_situacao,'')) = 'ATIVO'
    )
    SELECT jsonb_build_object(
      'scope', p_scope,
      'can_view_values', v_can_view_values,
      'is_admin', v_is_admin,
      'generated_at', now(),
      'branches', coalesce((
        SELECT jsonb_agg(
          jsonb_build_object(
            'scope', c.slug,
            'name', c.nome,
            'total', coalesce(bm.total, 0),
            'open_count', coalesce(bm.open_count, 0),
            'won_count', coalesce(bm.won_count, 0),
            'lost_count', coalesce(bm.lost_count, 0),
            'proposal_count', coalesce(bm.proposal_count, 0),
            'open_value', bm.open_value,
            'won_value', bm.won_value,
            'lost_value', bm.lost_value,
            'win_rate', bm.win_rate,
            'stages', coalesce((
              SELECT jsonb_agg(jsonb_build_object(
                'code', sm.etapa_codigo, 'name', sm.etapa_nome, 'type', sm.etapa_tipo,
                'order', sm.etapa_ordem, 'count', sm.total, 'value', sm.valor
              ) ORDER BY sm.etapa_ordem)
              FROM stage_metrics sm WHERE sm.slug = c.slug
            ), '[]'::jsonb),
            'products', coalesce((
              SELECT jsonb_agg(jsonb_build_object(
                'code', pm.produto_codigo, 'name', pm.produto_nome, 'total', pm.total,
                'open_count', pm.open_count, 'won_count', pm.won_count, 'lost_count', pm.lost_count,
                'open_value', pm.open_value, 'won_value', pm.won_value, 'lost_value', pm.lost_value
              ) ORDER BY pm.won_count DESC, pm.open_value DESC NULLS LAST, pm.produto_nome)
              FROM product_metrics pm WHERE pm.slug = c.slug
            ), '[]'::jsonb),
            'loss_reasons', coalesce((
              SELECT jsonb_agg(jsonb_build_object('reason', lm.motivo_perda, 'count', lm.total, 'value', lm.valor)
                ORDER BY lm.total DESC, lm.motivo_perda)
              FROM loss_metrics lm WHERE lm.slug = c.slug
            ), '[]'::jsonb),
            'months', coalesce((
              SELECT jsonb_agg(jsonb_build_object(
                'month', to_char(m.mes, 'YYYY-MM'),
                'created_count', coalesce(cm.total, 0), 'created_value', cm.valor,
                'won_count', coalesce(wm.total, 0), 'won_value', wm.valor
              ) ORDER BY m.mes)
              FROM months m
              LEFT JOIN created_by_month cm ON cm.slug = c.slug AND cm.mes = m.mes
              LEFT JOIN won_by_month wm ON wm.slug = c.slug AND wm.mes = m.mes
            ), '[]'::jsonb),
            'servopa', CASE
              WHEN c.slug <> 'cred' THEN NULL
              WHEN NOT v_is_admin THEN jsonb_build_object('available', false, 'reason', 'seller_mapping_required')
              ELSE jsonb_build_object(
                'available', true,
                'total_records', (SELECT ss.records_total FROM servopa_summary ss),
                'sold_count', (SELECT ss.sold_count FROM servopa_summary ss),
                'active_count', (SELECT ss.active_count FROM servopa_summary ss),
                'cancelled_count', (SELECT ss.cancelled_count FROM servopa_summary ss),
                'reversed_count', (SELECT ss.reversed_count FROM servopa_summary ss),
                'sold_credit', (SELECT ss.sold_credit FROM servopa_summary ss),
                'active_credit', (SELECT ss.active_credit FROM servopa_summary ss),
                'avg_sold_ticket', (SELECT ss.avg_sold_ticket FROM servopa_summary ss),
                'avg_active_ticket', (SELECT ss.avg_active_ticket FROM servopa_summary ss),
                'avg_active_installment', (SELECT ss.avg_active_installment FROM servopa_summary ss),
                'contemplated_count', (SELECT ss.contemplated_count FROM servopa_summary ss),
                'alienated_count', (SELECT ss.alienated_count FROM servopa_summary ss),
                'insured_count', (SELECT ss.insured_count FROM servopa_summary ss),
                'active_insured_count', (SELECT ss.active_insured_count FROM servopa_summary ss),
                'flex_count', (SELECT ss.flex_count FROM servopa_summary ss),
                'last_sale', (SELECT ss.last_sale FROM servopa_summary ss),
                'commission_available', false,
                'commission_reason', 'A base Servopa não possui taxa ou comissão de seguro registrada.',
                'offer_average_available', false,
                'offer_average_reason', 'Não há registro persistido de propostas comerciais enviadas para calcular média ofertada.',
                'delinquency', jsonb_build_object(
                  'contracts', (SELECT sd.contracts FROM servopa_delinquency sd),
                  'clients', (SELECT sd.clients FROM servopa_delinquency sd),
                  'overdue_value', (SELECT sd.overdue_value FROM servopa_delinquency sd),
                  'overdue_installments', (SELECT sd.overdue_installments FROM servopa_delinquency sd),
                  'history_available', false,
                  'history_reason', 'A fonte disponível é uma posição atual; não há histórico estruturado de regularização.'
                ),
                'products', coalesce((
                  SELECT jsonb_agg(jsonb_build_object(
                    'name', sp.produto, 'segment', sp.segmento,
                    'contracts', sp.contratos, 'active', sp.ativos,
                    'credit_sold', sp.credito_vendido, 'credit_active', sp.credito_ativo
                  ) ORDER BY sp.contratos DESC, sp.produto)
                  FROM servopa_products sp
                ), '[]'::jsonb),
                'months', coalesce((
                  SELECT jsonb_agg(jsonb_build_object(
                    'month', to_char(m.mes, 'YYYY-MM'),
                    'buyers', coalesce(sm.compradores,0), 'new_buyers',coalesce(sm.novos,0), 'contracts', coalesce(sm.contratos, 0), 'credit', sm.credito
                  ) ORDER BY m.mes)
                  FROM months m LEFT JOIN servopa_monthly sm ON sm.mes = m.mes
                ), '[]'::jsonb)
              )
            END,
            'health_prime', CASE
              WHEN c.slug <> 'assessoria' THEN NULL
              WHEN NOT v_is_admin THEN jsonb_build_object('available', false, 'reason', 'seller_mapping_required')
              ELSE jsonb_build_object(
                'available', true,
                'source', 'D4 · assinados_investimento',
                'date_field', 'data_inicio_origem',
                'latest_contract_date', (SELECT max(r.data_inicio_origem) FROM health_prime_records r),
                'months', coalesce((
                  SELECT jsonb_agg(jsonb_build_object(
                    'month', to_char(m.mes, 'YYYY-MM'),
                    'contracts', coalesce(hpm.contracts, 0),
                    'clients', coalesce(hpm.clients, 0),
                    'active_contracts', coalesce(hpm.active_contracts, 0),
                    'inactive_contracts', coalesce(hpm.inactive_contracts, 0),
                    'source_status_missing', coalesce(hpm.source_status_missing, 0)
                  ) ORDER BY m.mes)
                  FROM months m
                  LEFT JOIN health_prime_monthly hpm ON hpm.mes = m.mes
                ), '[]'::jsonb)
              )
            END
          ) ORDER BY c.nome
        )
        FROM accessible_companies c
        LEFT JOIN branch_metrics bm ON bm.slug = c.slug
      ), '[]'::jsonb)
    )
  );
END;
$function$;


CREATE OR REPLACE FUNCTION crm_scope_private.crm_executive_dashboard_with_leads(p_scope text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET jit TO 'off'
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
$function$;


CREATE OR REPLACE FUNCTION crm_scope_private.crm_app_portfolio(p_scope text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET jit TO 'off'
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


CREATE OR REPLACE FUNCTION api_comercial.crm_escopo_dashboard(p_escopo text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET jit TO 'off'
AS $function$
DECLARE
  v_dashboard jsonb;
  v_portfolio_by_branch jsonb;
  v_branches jsonb;
  v_health_prime jsonb;
BEGIN
  v_dashboard := crm_scope_private.crm_executive_dashboard_with_leads(p_escopo);
  v_portfolio_by_branch := crm_scope_private.crm_app_portfolio(p_escopo);

  WITH vigencia_status AS MATERIALIZED (
    SELECT cpf_normalizado, data_contrato,
           count(DISTINCT lower(nullif(btrim(payload->>'status_contrato'),''))) AS status_count,
           min(lower(nullif(btrim(payload->>'status_contrato'),''))) AS contract_status
      FROM integracao_d4.registros_raw
     WHERE fonte_codigo = 'D4_VIGENCIA_CONTRATOS'
     GROUP BY cpf_normalizado, data_contrato
  ), health_prime_contracts AS MATERIALIZED (
    SELECT coalesce(nullif(d.source_record_key,''), d.registro_raw_id::text) AS contract_key,
           coalesce(d.cliente_id_global::text, nullif(d.cpf_normalizado,'')) AS client_key,
           d.data_contrato,
           status.status_count,
           status.contract_status
      FROM integracao_d4.registros_raw d
      LEFT JOIN vigencia_status status
        ON status.cpf_normalizado = d.cpf_normalizado
       AND status.data_contrato = d.data_contrato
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


CREATE INDEX IF NOT EXISTS ix_d4_vigencia_cpf_data ON integracao_d4.registros_raw (cpf_normalizado, data_contrato) WHERE fonte_codigo = 'D4_VIGENCIA_CONTRATOS';
NOTIFY pgrst, 'reload schema';
