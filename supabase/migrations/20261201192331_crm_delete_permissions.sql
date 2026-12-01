-- Adds an explicit delete capability for CRM-owned records. Existing users keep
-- delete disabled unless an administrator grants it for their CRM scope.
ALTER TABLE portal_acesso.permissoes
  ADD COLUMN pode_excluir boolean NOT NULL DEFAULT false;

CREATE FUNCTION crm_scope_private.company_delete_access(company uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT crm_scope_private.company_access(company, true)
    AND EXISTS (
      SELECT 1 FROM portal_acesso.permissoes p
      WHERE p.usuario_id=(SELECT auth.uid())
        AND p.empresa_id=company
        AND p.modulo='comercial'
        AND p.pode_ler AND p.pode_gravar AND p.pode_excluir
    )
$$;
REVOKE ALL ON FUNCTION crm_scope_private.company_delete_access(uuid) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION crm_scope_private.product_delete_access(product uuid, scope text)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=''
AS $$
DECLARE company uuid; target uuid;
BEGIN
  SELECT p.empresa_id INTO company
  FROM comercial_360.produtos p WHERE p.produto_id=product;
  IF NOT FOUND OR company IS NULL THEN RETURN false; END IF;

  IF scope='geral' THEN
    IF NOT crm_scope_private.general_access() OR NOT EXISTS (
      SELECT 1 FROM crm_scope_private.company_map m
      WHERE m.empresa_id=company AND m.validated_at IS NOT NULL
    ) THEN RETURN false; END IF;
  ELSE
    SELECT m.empresa_id INTO target FROM crm_scope_private.company_map m
    WHERE (m.slug=scope OR m.empresa_id::text=scope)
      AND m.validated_at IS NOT NULL;
    IF target IS NULL OR company IS DISTINCT FROM target THEN RETURN false; END IF;
  END IF;

  RETURN crm_scope_private.company_delete_access(company);
END $$;
REVOKE ALL ON FUNCTION crm_scope_private.product_delete_access(uuid,text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION crm_scope_private.context(scope text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=''
AS $$
DECLARE m crm_scope_private.company_map; u erp.portal_usuarios;
BEGIN
  SELECT * INTO u FROM erp.portal_usuarios WHERE id=crm_scope_private.erp_user();
  IF u.id IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='crm_scope_forbidden'; END IF;

  IF scope='geral' THEN
    IF NOT crm_scope_private.general_access() THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='crm_scope_forbidden'; END IF;
    RETURN jsonb_build_object(
      'scope','geral','nome','CRM GERAL','empresa_id',NULL,'general',true,
      'can_general',true,'mapped',true,
      'can_write',EXISTS(SELECT 1 FROM crm_scope_private.company_map c WHERE crm_scope_private.company_access(c.empresa_id,true)),
      'can_delete',EXISTS(SELECT 1 FROM crm_scope_private.company_map c WHERE crm_scope_private.company_delete_access(c.empresa_id))
    );
  END IF;

  SELECT * INTO m FROM crm_scope_private.company_map c
  WHERE c.slug=scope OR c.empresa_id::text=scope AND c.validated_at IS NOT NULL;
  IF m.slug IS NULL OR NOT (
    (EXISTS(SELECT 1 FROM erp.portal_usuario_empresas e WHERE e.usuario_id=u.id AND e.empresa_slug=m.slug)
      OR u.perfil='admin' AND NOT EXISTS(SELECT 1 FROM erp.portal_usuario_empresas e WHERE e.usuario_id=u.id))
    AND (u.perfil='admin' OR NOT EXISTS(SELECT 1 FROM erp.portal_usuario_modulos x WHERE x.usuario_id=u.id AND x.empresa_slug=m.slug)
      OR EXISTS(SELECT 1 FROM erp.portal_usuario_modulos x WHERE x.usuario_id=u.id AND x.empresa_slug=m.slug AND x.modulo_id='comercial'))
  ) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='crm_scope_forbidden'; END IF;

  IF u.perfil<>'admin' AND EXISTS(SELECT 1 FROM erp.portal_empresa_status st WHERE st.slug=m.slug AND st.status='inativo') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='crm_scope_forbidden';
  END IF;
  IF m.validated_at IS NOT NULL AND NOT crm_scope_private.company_access(m.empresa_id) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='crm_scope_forbidden';
  END IF;

  RETURN jsonb_build_object(
    'scope',m.slug,'nome',m.nome,'empresa_id',m.empresa_id,'general',false,
    'can_general',crm_scope_private.general_access(),'mapped',m.validated_at IS NOT NULL,
    'can_write',crm_scope_private.company_access(m.empresa_id,true),
    'can_delete',crm_scope_private.company_delete_access(m.empresa_id)
  );
END $$;

CREATE OR REPLACE FUNCTION crm_scope_private.assert_write(scope text, action text, payload jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE product uuid; opportunity uuid; task crm.tarefas; note crm.notas; lead comercial_360.leads;
BEGIN
  PERFORM crm_scope_private.context(scope);
  IF payload ? 'tarefa_id' AND NOT EXISTS(
    SELECT 1 FROM crm.tarefas t JOIN crm.oportunidades o USING(oportunidade_id)
    WHERE t.tarefa_id=(payload->>'tarefa_id')::uuid
      AND crm_scope_private.product_access(o.produto_id,scope,true)
  ) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='crm_task_forbidden'; END IF;
  IF payload ? 'nota_id' AND NOT EXISTS(
    SELECT 1 FROM crm.notas n JOIN crm.oportunidades o USING(oportunidade_id)
    WHERE n.nota_id=(payload->>'nota_id')::uuid
      AND crm_scope_private.product_access(o.produto_id,scope,true)
  ) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='crm_note_forbidden'; END IF;
  IF payload ? 'lead_id' AND NOT EXISTS(
    SELECT 1 FROM comercial_360.leads l
    WHERE l.lead_id=(payload->>'lead_id')::uuid
      AND crm_scope_private.product_access(l.produto_id,scope,true)
  ) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='crm_lead_forbidden'; END IF;
  IF payload ? 'cliente_id_global' AND NOT crm_scope_private.client_access((payload->>'cliente_id_global')::uuid,scope) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='crm_client_forbidden';
  END IF;
  IF jsonb_typeof(payload)<>'object' THEN RAISE EXCEPTION 'invalid_payload'; END IF;

  IF payload ? 'oportunidade_id' THEN
    SELECT o.oportunidade_id,o.produto_id INTO opportunity,product FROM crm.oportunidades o
    WHERE o.oportunidade_id=(payload->>'oportunidade_id')::uuid FOR UPDATE;
    IF opportunity IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='crm_record_forbidden'; END IF;
  ELSIF payload ? 'tarefa_id' THEN
    SELECT * INTO task FROM crm.tarefas WHERE tarefa_id=(payload->>'tarefa_id')::uuid FOR UPDATE;
    SELECT o.produto_id INTO product FROM crm.oportunidades o WHERE o.oportunidade_id=task.oportunidade_id FOR UPDATE;
  ELSIF payload ? 'nota_id' THEN
    SELECT * INTO note FROM crm.notas WHERE nota_id=(payload->>'nota_id')::uuid FOR UPDATE;
    SELECT o.produto_id INTO product FROM crm.oportunidades o WHERE o.oportunidade_id=note.oportunidade_id FOR UPDATE;
  ELSIF payload ? 'lead_id' THEN
    SELECT * INTO lead FROM comercial_360.leads l WHERE l.lead_id=(payload->>'lead_id')::uuid FOR UPDATE;
    product:=lead.produto_id;
  ELSE
    product:=(payload->>'produto_id')::uuid;
  END IF;

  IF NOT coalesce(crm_scope_private.product_access(product,scope,true),false) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='crm_record_forbidden';
  END IF;
  IF payload ? 'produto_id' AND NOT crm_scope_private.product_access((payload->>'produto_id')::uuid,scope,true) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='crm_product_forbidden';
  END IF;
  IF payload ?| ARRAY['empresa_id','company','empresas','produtos','items','itens'] THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='explicit_business_classification_required';
  END IF;

  IF action=ANY(ARRAY['crm_excluir_oportunidade','crm_excluir_tarefa','lead_delete'])
    AND NOT crm_scope_private.product_delete_access(product,scope) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='crm_delete_forbidden';
  END IF;

  IF action='crm_excluir_oportunidade' AND (
    EXISTS(SELECT 1 FROM crm.tarefas t WHERE t.oportunidade_id=opportunity)
    OR EXISTS(SELECT 1 FROM crm.notas n WHERE n.oportunidade_id=opportunity)
    OR EXISTS(SELECT 1 FROM crm.interacoes i WHERE i.oportunidade_id=opportunity)
    OR EXISTS(SELECT 1 FROM crm.conversoes c WHERE c.oportunidade_id=opportunity)
    OR EXISTS(SELECT 1 FROM comercial_360.leads l WHERE l.detalhes->>'crm_oportunidade_id'=opportunity::text)
  ) THEN RAISE EXCEPTION USING ERRCODE='23503',MESSAGE='crm_record_has_history'; END IF;

  IF action='crm_excluir_tarefa' AND lower(coalesce(task.status,'')) IN ('concluida','concluído','concluída','completed','done') THEN
    RAISE EXCEPTION USING ERRCODE='23503',MESSAGE='crm_record_has_history';
  END IF;
  IF action='lead_delete' AND (
    lower(coalesce(lead.status,''))='convertido'
    OR nullif(lead.detalhes->>'crm_oportunidade_id','') IS NOT NULL
  ) THEN RAISE EXCEPTION USING ERRCODE='23503',MESSAGE='crm_record_has_history'; END IF;

  IF action='crm_mover_oportunidade' AND upper(payload->>'etapa_codigo')='FECHADO' THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='formalization_required';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION api_comercial.crm_escopo_operar(p_escopo text,p_acao text,p_dados jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE id uuid; expected text[]; old_scope text;
BEGIN
  expected:=CASE p_acao
    WHEN 'crm_mover_oportunidade' THEN ARRAY['oportunidade_id','etapa_codigo','motivo_perda']
    WHEN 'crm_atualizar_oportunidade' THEN ARRAY['oportunidade_id','proxima_acao','proxima_acao_em','previsao_fechamento']
    WHEN 'crm_criar_tarefa' THEN ARRAY['oportunidade_id','titulo','descricao','tipo','prioridade','prazo_em']
    WHEN 'crm_concluir_tarefa' THEN ARRAY['tarefa_id']
    WHEN 'crm_excluir_oportunidade' THEN ARRAY['oportunidade_id']
    WHEN 'crm_excluir_tarefa' THEN ARRAY['tarefa_id']
    WHEN 'lead_create' THEN ARRAY['produto_id','nome','email','telefone','origem','objetivo','faixa_valor','investimento_mensal','interesse_simulacao']
    WHEN 'lead_status' THEN ARRAY['lead_id','status']
    WHEN 'lead_criar_oportunidade' THEN ARRAY['lead_id']
    WHEN 'lead_delete' THEN ARRAY['lead_id']
    ELSE NULL END;
  IF expected IS NULL OR jsonb_typeof(p_dados)<>'object'
    OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_dados) k WHERE NOT k=ANY(expected)) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='invalid_action_payload';
  END IF;

  PERFORM crm_scope_private.assert_write(p_escopo,p_acao,p_dados);
  old_scope:=current_setting('crm_scope.scope',true);
  PERFORM set_config('crm_scope.scope',p_escopo,true);

  IF p_acao='lead_create' THEN
    IF length(trim(p_dados->>'nome'))<2 OR length(p_dados->>'nome')>200 THEN RAISE EXCEPTION 'invalid_name'; END IF;
    INSERT INTO comercial_360.leads(produto_id,nome,email,telefone,origem,origem_tipo,status,objetivo,faixa_valor,investimento_mensal,interesse_simulacao,detalhes,criado_por)
    VALUES((p_dados->>'produto_id')::uuid,trim(p_dados->>'nome'),nullif(trim(p_dados->>'email'),''),nullif(trim(p_dados->>'telefone'),''),
      coalesce(nullif(p_dados->>'origem',''),'CRM Comercial 360'),'manual','novo',p_dados->>'objetivo',p_dados->>'faixa_valor',p_dados->>'investimento_mensal',p_dados->>'interesse_simulacao','{}',auth.uid())
    RETURNING lead_id INTO id;
  ELSIF p_acao='lead_status' THEN
    IF NOT p_dados->>'status'=ANY(ARRAY['novo','em_contato','qualificado','proposta','negociacao','convertido','perdido']) THEN RAISE EXCEPTION 'invalid_status'; END IF;
    UPDATE comercial_360.leads SET status=p_dados->>'status',atualizado_por=auth.uid(),atualizado_em=now()
    WHERE lead_id=(p_dados->>'lead_id')::uuid RETURNING lead_id INTO id;
  ELSIF p_acao='lead_criar_oportunidade' THEN
    id:=crm_scope_private.original_lead_criar_oportunidade((p_dados->>'lead_id')::uuid);
  ELSIF p_acao='crm_excluir_oportunidade' THEN
    DELETE FROM crm.oportunidades WHERE oportunidade_id=(p_dados->>'oportunidade_id')::uuid RETURNING oportunidade_id INTO id;
  ELSIF p_acao='crm_excluir_tarefa' THEN
    DELETE FROM crm.tarefas WHERE tarefa_id=(p_dados->>'tarefa_id')::uuid RETURNING tarefa_id INTO id;
  ELSIF p_acao='lead_delete' THEN
    DELETE FROM comercial_360.leads WHERE lead_id=(p_dados->>'lead_id')::uuid RETURNING lead_id INTO id;
  ELSE
    EXECUTE format('SELECT crm_scope_private.%I($1)','original_'||p_acao) INTO id USING p_dados;
  END IF;

  PERFORM set_config('crm_scope.scope',coalesce(old_scope,''),true);
  RETURN id;
END $$;
REVOKE ALL ON FUNCTION api_comercial.crm_escopo_operar(text,text,jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION api_comercial.crm_escopo_operar(text,text,jsonb) TO authenticated;

DO $grant_crm$
DECLARE required_email text; target_id uuid;
BEGIN
  FOR required_email IN SELECT unnest(ARRAY[
    'suporte@grupocapuzzo.com',
    'controladoria@grupocapuzzo.com',
    'projetos@grupocapuzzo.com'
  ]) LOOP
    SELECT a.id INTO target_id FROM auth.users a WHERE lower(a.email)=lower(required_email);
    IF target_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM erp.portal_usuarios p WHERE lower(p.email)=lower(required_email) AND p.ativo<>0
    ) THEN
      RAISE EXCEPTION 'CRM access target is not an active portal account: %', required_email;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM crm_scope_private.company_map
      WHERE slug IN ('cred','assessoria') AND validated_at IS NOT NULL)<>2 THEN
    RAISE EXCEPTION 'Expected both authorized Capuzzo CRM company mappings';
  END IF;

  INSERT INTO portal_acesso.permissoes(usuario_id,empresa_id,modulo,pode_ler,pode_gravar,pode_excluir)
  SELECT a.id,m.empresa_id,'comercial',true,true,
    lower(a.email)=lower('suporte@grupocapuzzo.com')
  FROM auth.users a
  JOIN erp.portal_usuarios p ON lower(p.email)=lower(a.email) AND p.ativo<>0
  CROSS JOIN crm_scope_private.company_map m
  WHERE lower(a.email) IN (
    'suporte@grupocapuzzo.com',
    'controladoria@grupocapuzzo.com',
    'projetos@grupocapuzzo.com'
  ) AND m.slug IN ('cred','assessoria') AND m.validated_at IS NOT NULL
    AND (lower(a.email)<>'projetos@grupocapuzzo.com' OR EXISTS (
      SELECT 1 FROM erp.portal_usuario_empresas e WHERE e.usuario_id=p.id AND e.empresa_slug=m.slug
    ))
  ON CONFLICT (usuario_id,empresa_id,modulo) DO UPDATE
    SET pode_ler=true,pode_gravar=true,
      pode_excluir=EXCLUDED.usuario_id=(SELECT id FROM auth.users WHERE lower(email)=lower('suporte@grupocapuzzo.com'));

  INSERT INTO erp.portal_usuario_modulos(usuario_id,empresa_slug,modulo_id)
  SELECT p.id,m.slug,'comercial'
  FROM erp.portal_usuarios p
  JOIN auth.users a ON lower(a.email)=lower(p.email)
  CROSS JOIN crm_scope_private.company_map m
  WHERE lower(a.email)=lower('projetos@grupocapuzzo.com')
    AND p.ativo<>0 AND m.slug IN ('cred','assessoria') AND m.validated_at IS NOT NULL
    AND EXISTS(SELECT 1 FROM erp.portal_usuario_empresas e WHERE e.usuario_id=p.id AND e.empresa_slug=m.slug)
  ON CONFLICT (usuario_id,empresa_slug,modulo_id) DO NOTHING;

  INSERT INTO erp.portal_usuario_modulos(usuario_id,empresa_slug,modulo_id)
  SELECT p.id,'_grupo','crm'
  FROM erp.portal_usuarios p
  WHERE lower(p.email)=lower('projetos@grupocapuzzo.com') AND p.ativo<>0
  ON CONFLICT (usuario_id,empresa_slug,modulo_id) DO NOTHING;
END $grant_crm$;
