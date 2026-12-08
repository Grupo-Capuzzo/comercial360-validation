-- Summarize contracts from all D4 services from July 2026 onward.
-- Results contain aggregate counts only and are limited to the caller's CRM scope.
CREATE OR REPLACE FUNCTION crm_scope_private.crm_registered_contracts(p_scope text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_context jsonb;
  v_result jsonb;
BEGIN
  v_context := crm_scope_private.context(p_scope);
  IF NOT coalesce((v_context->>'mapped')::boolean, false) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='company_mapping_pending';
  END IF;

  WITH records AS (
    SELECT p.produto_id,
           p.codigo AS product_code,
           p.nome AS product_name,
           cat.nome AS category_name,
           e.codigo AS company_code,
           e.nome AS company_name,
           cp.cliente_id_global,
           concat_ws(':', f.codigo, cf.sistema_origem, cf.tabela_origem,
             coalesce(nullif(btrim(cf.registro_origem_id), ''), cp.cliente_produto_id::text)) AS contract_key,
           cf.data_inicio_origem::date AS contract_date,
           lower(coalesce(cp.status, '')) AS link_status,
           lower(coalesce(cf.status_origem, '')) AS source_status
      FROM comercial_360.cliente_produto_fontes cf
      JOIN comercial_360.cliente_produtos cp USING (cliente_produto_id)
      JOIN comercial_360.produtos p USING (produto_id)
      JOIN comercial_360.categorias_produto cat USING (categoria_id)
      JOIN comercial_360.empresas e USING (empresa_id)
      JOIN comercial_360.fontes_dados f USING (fonte_id)
     WHERE f.codigo = 'D4'
       AND f.ativa IS TRUE
       AND cf.ativo IS TRUE
       AND cf.papel_fonte = 'mestre_contratual'
       AND coalesce(cf.status_origem, '') <> 'duplicidade_de_extracao'
       AND cf.data_inicio_origem >= date '2026-07-01'
       AND cf.data_inicio_origem < current_date + 1
       AND crm_scope_private.product_access(p.produto_id, p_scope, false)
  ),
  months AS (
    SELECT date_trunc('month', contract_date)::date AS month,
           count(DISTINCT (produto_id, contract_key))::bigint AS contracts,
           count(DISTINCT cliente_id_global)::bigint AS clients,
           count(DISTINCT (produto_id, contract_key)) FILTER (WHERE link_status = 'ativo')::bigint AS active_contracts,
           count(DISTINCT (produto_id, contract_key)) FILTER (WHERE link_status IN ('inativo', 'cancelado', 'cancelada'))::bigint AS inactive_contracts,
           count(DISTINCT (produto_id, contract_key)) FILTER (WHERE source_status = '')::bigint AS source_status_missing
      FROM records
     GROUP BY date_trunc('month', contract_date)::date
  ),
  services AS (
    SELECT produto_id, product_code, product_name, category_name, company_code, company_name,
           count(DISTINCT contract_key)::bigint AS contracts,
           count(DISTINCT cliente_id_global)::bigint AS clients,
           count(DISTINCT contract_key) FILTER (WHERE link_status = 'ativo')::bigint AS active_contracts,
           count(DISTINCT contract_key) FILTER (WHERE link_status IN ('inativo', 'cancelado', 'cancelada'))::bigint AS inactive_contracts,
           count(DISTINCT contract_key) FILTER (WHERE source_status = '')::bigint AS source_status_missing,
           max(contract_date) AS latest_contract_date
      FROM records
     GROUP BY produto_id, product_code, product_name, category_name, company_code, company_name
  )
  SELECT jsonb_build_object(
    'available', true,
    'source', 'D4 · contratos oficiais do Grupo Capuzzo, papel mestre_contratual',
    'start_date', '2026-07-01',
    'latest_contract_date', (SELECT max(contract_date) FROM records),
    'months', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'month', to_char(month, 'YYYY-MM'),
        'contracts', contracts,
        'clients', clients,
        'active_contracts', active_contracts,
        'inactive_contracts', inactive_contracts,
        'source_status_missing', source_status_missing
      ) ORDER BY month)
      FROM months
    ), '[]'::jsonb),
    'services', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'product_id', produto_id,
        'code', product_code,
        'name', product_name,
        'category', category_name,
        'company_code', company_code,
        'company', company_name,
        'contracts', contracts,
        'clients', clients,
        'active_contracts', active_contracts,
        'inactive_contracts', inactive_contracts,
        'source_status_missing', source_status_missing,
        'latest_contract_date', latest_contract_date
      ) ORDER BY contracts DESC, product_name)
      FROM services
    ), '[]'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION crm_scope_private.crm_registered_contracts(text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION api_comercial.crm_escopo_contratos_registrados(p_escopo text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT crm_scope_private.crm_registered_contracts(p_escopo);
$function$;

REVOKE ALL ON FUNCTION api_comercial.crm_escopo_contratos_registrados(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION api_comercial.crm_escopo_contratos_registrados(text) TO authenticated;
