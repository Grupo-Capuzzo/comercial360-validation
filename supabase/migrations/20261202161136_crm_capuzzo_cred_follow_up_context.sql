-- Put Cazu's unconverted November leads into an explicit remarketing stage.
DO $stage$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM crm.pipeline_etapas WHERE codigo = 'REMARKETING') THEN
    UPDATE crm.pipeline_etapas SET ordem = ordem + 100 WHERE ordem >= 6;
    UPDATE crm.pipeline_etapas SET ordem = ordem - 99 WHERE ordem >= 106;
    INSERT INTO crm.pipeline_etapas (codigo, nome, ordem, tipo, probabilidade_padrao, ativo)
    VALUES ('REMARKETING', 'Remarketing', 6, 'aberta', 10, true);
  END IF;
END;
$stage$;

CREATE OR REPLACE FUNCTION crm_scope_private.original_lead_criar_oportunidade(p_lead_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_lead comercial_360.leads%ROWTYPE;
  v_produto_nome text;
  v_oportunidade_id uuid;
  v_origem text;
  v_etapa_codigo text := 'NOVO_LEAD';
  v_remarketing boolean := false;
BEGIN
  IF p_lead_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'LEAD_ID_OBRIGATORIO';
  END IF;

  PERFORM seguranca_comercial.crm_usuario_operacional(false);

  SELECT * INTO v_lead
    FROM comercial_360.leads l
   WHERE l.lead_id = p_lead_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'LEAD_NAO_ENCONTRADO';
  END IF;

  v_remarketing := v_lead.origem = 'Atendimento WhatsApp Cazu'
    AND lower(coalesce(v_lead.origem_tipo, '')) = 'hermes'
    AND lower(coalesce(v_lead.status, '')) = 'novo'
    AND v_lead.data_entrada >= '2026-11-01 00:00:00-03'::timestamptz
    AND v_lead.data_entrada < '2026-12-01 00:00:00-03'::timestamptz;
  IF v_remarketing THEN v_etapa_codigo := 'REMARKETING'; END IF;

  v_origem := 'lead:' || p_lead_id::text;
  SELECT o.oportunidade_id INTO v_oportunidade_id
    FROM crm.oportunidades o
   WHERE o.origem_oportunidade = v_origem
   ORDER BY o.criado_em
   LIMIT 1;

  IF v_oportunidade_id IS NOT NULL THEN
    IF v_remarketing THEN
      UPDATE crm.oportunidades o
         SET etapa_id = next_stage.etapa_id,
             probabilidade = next_stage.probabilidade_padrao,
             etapa_alterada_em = now(),
             atualizado_em = now()
        FROM crm.pipeline_etapas current_stage,
             crm.pipeline_etapas next_stage
       WHERE o.oportunidade_id = v_oportunidade_id
         AND current_stage.etapa_id = o.etapa_id
         AND current_stage.codigo = 'NOVO_LEAD'
         AND next_stage.codigo = 'REMARKETING';
    END IF;
    RETURN v_oportunidade_id;
  END IF;

  SELECT p.nome INTO v_produto_nome
    FROM comercial_360.produtos p
   WHERE p.produto_id = v_lead.produto_id;

  v_oportunidade_id := seguranca_comercial.crm_criar_oportunidade(
    jsonb_build_object(
      'nome_prospect', v_lead.nome,
      'titulo', coalesce(v_produto_nome, 'Oportunidade') || ' - ' || v_lead.nome,
      'produto_id', v_lead.produto_id,
      'etapa_codigo', v_etapa_codigo,
      'origem_oportunidade', v_origem,
      'proxima_acao', CASE
        WHEN nullif(btrim(v_lead.objetivo), '') IS NOT NULL
          THEN 'Retomar lead da Cazu e validar objetivo: ' || btrim(v_lead.objetivo)
        ELSE 'Realizar follow-up e qualificar a oportunidade'
      END
    )
  );

  UPDATE comercial_360.leads
     SET detalhes = coalesce(detalhes, '{}'::jsonb) || jsonb_build_object(
           'crm_oportunidade_id', v_oportunidade_id,
           'crm_encaminhado_em', now(),
           'crm_etapa_inicial', v_etapa_codigo
         ),
         atualizado_por = auth.uid(),
         atualizado_em = now()
   WHERE lead_id = p_lead_id;

  RETURN v_oportunidade_id;
END;
$function$;

-- Add CRM lead intake counts beside opportunity metrics without exposing lead PII.
CREATE OR REPLACE FUNCTION crm_scope_private.crm_executive_dashboard_with_leads(p_scope text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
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
  ), lead_rows AS (
    SELECT m.slug,
           p.codigo AS product_code,
           p.nome AS product_name,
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
      FROM branches b
      JOIN crm_scope_private.company_map m ON m.slug = b.slug
      JOIN comercial_360.produtos p ON p.empresa_id = m.empresa_id
      JOIN comercial_360.leads l ON l.produto_id = p.produto_id
     WHERE crm_scope_private.product_access(l.produto_id, p_scope, false)
  ), product_metrics AS (
    SELECT slug, product_code, product_name,
           count(*)::bigint AS total,
           count(*) FILTER (WHERE in_funnel)::bigint AS in_funnel,
           count(*) FILTER (WHERE NOT in_funnel)::bigint AS out_of_funnel,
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

REVOKE ALL ON FUNCTION crm_scope_private.crm_executive_dashboard_with_leads(text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION api_comercial.crm_escopo_dashboard(p_escopo text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT crm_scope_private.crm_executive_dashboard_with_leads(p_escopo);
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
    'fonte_dados', CASE WHEN v_servopa IS NOT NULL THEN 'Cadastro Servopa + CRM' ELSE 'Cadastro CRM + ERP' END
  );
END;
$function$;

CREATE OR REPLACE FUNCTION api_comercial.crm_escopo_cliente_detalhe(p_escopo text, p_cliente_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT crm_scope_private.crm_client_details(p_escopo, p_cliente_id);
$function$;

CREATE OR REPLACE FUNCTION api_comercial.crm_escopo_aniversarios(p_escopo text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_birthdays jsonb;
BEGIN
  PERFORM crm_scope_private.context(p_escopo);

  WITH visible_clients AS (
    SELECT DISTINCT c.cliente_id_global,
           regexp_replace(coalesce(c.cpf_cnpj_normalizado, ''), '\D', '', 'g') AS cpf
      FROM comercial_360.clientes c
     WHERE crm_scope_private.client_access(c.cliente_id_global, p_escopo)
  ), birthdays AS (
    SELECT vc.cliente_id_global, bd.dt_nasc,
           make_date(extract(year FROM current_date)::integer, extract(month FROM bd.dt_nasc)::integer,
             least(extract(day FROM bd.dt_nasc)::integer,
               extract(day FROM (make_date(extract(year FROM current_date)::integer, extract(month FROM bd.dt_nasc)::integer, 1) + interval '1 month - 1 day'))::integer)) AS this_year
      FROM visible_clients vc
      JOIN LATERAL (
        SELECT b.dt_nasc
          FROM public.bd_clientes b
         WHERE regexp_replace(coalesce(b.nm_cpfcnpj_consorciado, ''), '\D', '', 'g') = vc.cpf
           AND b.dt_nasc IS NOT NULL
         ORDER BY b.dt_snapshot DESC NULLS LAST
         LIMIT 1
      ) bd ON true
  ), upcoming AS (
    SELECT cliente_id_global, dt_nasc,
           CASE WHEN this_year < current_date
             THEN make_date(extract(year FROM current_date)::integer + 1, extract(month FROM dt_nasc)::integer,
               least(extract(day FROM dt_nasc)::integer,
                 extract(day FROM (make_date(extract(year FROM current_date)::integer + 1, extract(month FROM dt_nasc)::integer, 1) + interval '1 month - 1 day'))::integer))
             ELSE this_year END AS next_date
      FROM birthdays
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'cliente_id_global', cliente_id_global,
           'data_nascimento', dt_nasc,
           'dias_para_aniversario', next_date - current_date
         ) ORDER BY next_date), '[]'::jsonb)
    INTO v_birthdays
    FROM upcoming
   WHERE next_date BETWEEN current_date AND current_date + 30;

  RETURN v_birthdays;
END;
$function$;

REVOKE ALL ON FUNCTION crm_scope_private.crm_client_details(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION api_comercial.crm_escopo_cliente_detalhe(text, uuid), api_comercial.crm_escopo_aniversarios(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION api_comercial.crm_escopo_cliente_detalhe(text, uuid), api_comercial.crm_escopo_aniversarios(text) TO authenticated;
