-- Permit a follow-up task to inherit the opportunity owner.
-- The original task function still validates the user and rejects any other
-- unsupported payload keys; scope validation still receives the opportunity.
CREATE OR REPLACE FUNCTION seguranca_comercial.crm_criar_tarefa(p_dados jsonb)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_scope text := coalesce(nullif(current_setting('crm_scope.scope', true), ''), 'geral');
BEGIN
  PERFORM crm_scope_private.assert_write(
    v_scope,
    'crm_criar_tarefa',
    p_dados - 'responsavel_usuario_id'
  );

  RETURN crm_scope_private.original_crm_criar_tarefa(p_dados);
END;
$function$;
