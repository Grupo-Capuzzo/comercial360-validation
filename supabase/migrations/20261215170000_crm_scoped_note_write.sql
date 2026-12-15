-- Adds scoped note creation for CRM actions such as the required observation
-- on a loss reason of "Outro". This does not constrain loss-reason values.
CREATE OR REPLACE FUNCTION api_comercial.crm_escopo_criar_nota(
  p_escopo text,
  p_dados jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_id uuid;
  v_previous_scope text;
BEGIN
  IF p_dados IS NULL OR jsonb_typeof(p_dados) <> 'object' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'CRM_PAYLOAD_INVALIDO';
  END IF;

  PERFORM crm_scope_private.context(p_escopo);
  PERFORM crm_scope_private.assert_write(p_escopo, 'crm_criar_nota', p_dados);

  v_previous_scope := current_setting('crm_scope.scope', true);
  PERFORM set_config('crm_scope.scope', p_escopo, true);
  v_id := crm_scope_private.original_crm_criar_nota(p_dados);
  PERFORM set_config('crm_scope.scope', coalesce(v_previous_scope, ''), true);

  RETURN v_id;
END;
$function$;

REVOKE ALL ON FUNCTION api_comercial.crm_escopo_criar_nota(text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION api_comercial.crm_escopo_criar_nota(text, jsonb) TO authenticated;
