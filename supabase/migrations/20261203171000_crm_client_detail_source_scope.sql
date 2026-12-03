-- Keep Servopa-only contact fields inside scopes authorized for Consórcio.
-- The base CRM detail RPC still enforces client_access; this API wrapper only
-- replaces fields whose source would otherwise cross a company boundary.
CREATE OR REPLACE FUNCTION api_comercial.crm_escopo_cliente_detalhe(p_escopo text, p_cliente_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_detail jsonb;
  v_client comercial_360.clientes%ROWTYPE;
  v_erp jsonb;
  v_cpf text;
  v_can_read_servopa boolean := false;
BEGIN
  v_detail := crm_scope_private.crm_client_details(p_escopo, p_cliente_id);

  SELECT EXISTS (
    SELECT 1 FROM comercial_360.produtos p
     WHERE p.codigo = 'CONSORCIO'
       AND crm_scope_private.product_access(p.produto_id, p_escopo, false)
  ) INTO v_can_read_servopa;
  IF v_can_read_servopa THEN
    RETURN v_detail;
  END IF;

  SELECT * INTO v_client
    FROM comercial_360.clientes c
   WHERE c.cliente_id_global = p_cliente_id;
  v_cpf := regexp_replace(coalesce(v_client.cpf_cnpj_normalizado, ''), '\D', '', 'g');

  SELECT to_jsonb(e) INTO v_erp
    FROM erp.clients e
   WHERE regexp_replace(coalesce(e.cpf, ''), '\D', '', 'g') = v_cpf
   ORDER BY e.id DESC
   LIMIT 1;

  RETURN v_detail || jsonb_build_object(
    'nome_completo', coalesce(nullif(btrim(v_erp->>'full_name'), ''), v_client.nome_preferencial),
    'endereco', coalesce(nullif(btrim(v_client.endereco_cadastral), ''),
      nullif(concat_ws(', ', nullif(v_erp->>'address_street', ''), nullif(v_erp->>'address_district', ''), nullif(v_erp->>'address_city', ''), nullif(v_erp->>'address_state', ''), nullif(v_erp->>'address_zip', '')), '')),
    'whatsapp', coalesce(nullif(btrim(v_erp->>'phone'), ''), v_client.telefone_preferencial),
    'email', coalesce(nullif(btrim(v_erp->>'email'), ''), v_client.email_preferencial),
    'data_nascimento', NULL,
    'fonte_dados', 'Cadastro ERP + Comercial 360'
  );
END;
$function$;
REVOKE ALL ON FUNCTION api_comercial.crm_escopo_cliente_detalhe(text,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION api_comercial.crm_escopo_cliente_detalhe(text,uuid) TO authenticated;

COMMENT ON FUNCTION api_comercial.crm_escopo_cliente_detalhe(text,uuid) IS
  'Ficha Comercial 360 escopada; dados cadastrais Servopa só aparecem em escopo que autoriza Consórcio.';
