-- Explain cadastro validation separately from commercial product activity.
-- This read-only RPC preserves the existing scope checks and does not change
-- customer identities, contract status or integration ownership.
CREATE OR REPLACE FUNCTION api_comercial.crm_escopo_cliente_status(p_escopo text, p_cliente_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_detail jsonb;
  v_cpf text;
  v_source text;
  v_source_status text;
  v_collected_at timestamptz;
  v_pending jsonb;
  v_explanation text;
  v_next_step text;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'crm_scope_forbidden';
  END IF;
  PERFORM crm_scope_private.context(p_escopo);
  IF NOT crm_scope_private.client_access(p_cliente_id, p_escopo) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'crm_client_forbidden';
  END IF;

  v_detail := api_comercial.crm_escopo_cliente_detalhe(p_escopo, p_cliente_id);
  SELECT c.cpf_cnpj_normalizado INTO v_cpf
    FROM comercial_360.clientes c WHERE c.cliente_id_global = p_cliente_id;

  SELECT r.fonte_codigo,
         coalesce(nullif(btrim(r.payload->>'status_calculado'), ''), nullif(btrim(r.payload->>'status'), '')),
         r.ultima_coleta_em
    INTO v_source, v_source_status, v_collected_at
    FROM integracao_d4.registros_raw r
   WHERE r.fonte_codigo IN ('D4_STATUS_CLIENTES', 'D4_CLIENTES')
     AND (r.cliente_id_global = p_cliente_id OR (v_cpf IS NOT NULL AND r.cpf_normalizado = v_cpf))
   ORDER BY CASE WHEN r.fonte_codigo = 'D4_STATUS_CLIENTES' THEN 0 ELSE 1 END,
            r.ultima_coleta_em DESC NULLS LAST, r.registro_raw_id
   LIMIT 1;

  -- Only cadastro-level issues are returned. Contract issues from another
  -- company must not cross a branch boundary through the shared identity.
  SELECT coalesce(jsonb_agg(jsonb_build_object('field', q.campo, 'reason', q.motivo)
           ORDER BY q.campo, q.motivo), '[]'::jsonb)
    INTO v_pending
    FROM qualidade_dados.v_pendencias_qualidade q
   WHERE q.cliente_id_global = p_cliente_id AND q.entidade = 'cliente';

  IF v_detail->>'status_cliente' = 'em_validacao' THEN
    IF lower(coalesce(v_source_status, '')) = 'sem contrato calculável' THEN
      v_explanation := 'O D4 informou “sem contrato calculável” para o cadastro. A integração converte essa situação em “em validação”. Isso se refere ao status geral recebido do D4; os contratos ativos da Servopa são verificados separadamente e continuam ativos.';
      v_next_step := 'Conferir o status calculado do cadastro no D4. Use a situação de cada produto abaixo para o atendimento comercial.';
    ELSIF v_source_status IS NOT NULL THEN
      v_explanation := 'O status geral do cadastro está em validação. A situação recebida da origem aparece abaixo para conferência. Isso não altera a situação dos contratos e produtos.';
      v_next_step := 'Conferir o status geral na fonte indicada e as eventuais pendências de campo abaixo.';
    ELSE
      v_explanation := 'A integração ainda não confirmou o status geral deste cadastro. Não foi localizada uma situação de origem que explique a classificação. Os produtos e contratos mantêm seus próprios status.';
      v_next_step := 'Conferir a origem do status geral do cadastro e as eventuais pendências de campo abaixo.';
    END IF;
  ELSE
    v_explanation := 'O status geral do cadastro e a atividade dos produtos são informações independentes. As pendências de campo abaixo não encerram contratos ativos.';
    v_next_step := 'Revisar somente as pendências cadastrais de campo listadas.';
  END IF;

  RETURN v_detail || jsonb_build_object('validation', jsonb_build_object(
    'explanation', v_explanation, 'source', v_source,
    'source_status', v_source_status, 'collected_at', v_collected_at,
    'pending_items', v_pending, 'next_step', v_next_step
  ));
END;
$function$;

REVOKE ALL ON FUNCTION api_comercial.crm_escopo_cliente_status(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION api_comercial.crm_escopo_cliente_status(text, uuid) TO authenticated;
