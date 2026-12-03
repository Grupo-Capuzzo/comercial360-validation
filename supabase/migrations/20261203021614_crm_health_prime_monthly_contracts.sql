CREATE OR REPLACE FUNCTION crm_scope_private.crm_executive_dashboard(p_scope text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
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
    WITH accessible_companies AS (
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
$function$
;