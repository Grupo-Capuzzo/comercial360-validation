-- Compact, scoped aggregates for the group CEO dashboard. Keep this path away
-- from full CRM rows and D4 portfolio scans used by the detailed branch view.
CREATE INDEX IF NOT EXISTS crm_oportunidades_scope_stage_created_idx
  ON crm.oportunidades (produto_id, etapa_id, criado_em);
CREATE INDEX IF NOT EXISTS crm_oportunidades_scope_closed_idx
  ON crm.oportunidades (produto_id, fechada_em)
  WHERE fechada_em IS NOT NULL;
CREATE INDEX IF NOT EXISTS crm_oportunidades_customer_product_stage_idx
  ON crm.oportunidades (cliente_id_global, produto_id, etapa_id)
  WHERE cliente_id_global IS NOT NULL AND produto_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS crm_tarefas_scope_due_idx
  ON crm.tarefas (oportunidade_id, prazo_em)
  WHERE concluida_em IS NULL;
CREATE INDEX IF NOT EXISTS comercial_leads_scope_entered_idx
  ON comercial_360.leads (produto_id, data_entrada);
CREATE INDEX IF NOT EXISTS comercial_cliente_produtos_scope_idx
  ON comercial_360.cliente_produtos (produto_id, cliente_id_global);

CREATE OR REPLACE FUNCTION api_comercial.crm_resumo_executivo_grupo(
  p_data_inicio date,
  p_data_fim date,
  p_filiais text[] DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
SET jit TO 'off'
AS $function$
DECLARE
  v_context jsonb;
  v_inicio date := coalesce(p_data_inicio, (now() AT TIME ZONE 'America/Sao_Paulo')::date - 29);
  v_fim date := coalesce(p_data_fim, (now() AT TIME ZONE 'America/Sao_Paulo')::date);
  v_result jsonb;
BEGIN
  v_context := crm_scope_private.context('geral');
  IF NOT coalesce((v_context->>'mapped')::boolean, false) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='company_mapping_pending';
  END IF;
  IF v_fim < v_inicio OR v_fim - v_inicio > 1825 THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='invalid_dashboard_period';
  END IF;
  IF p_filiais IS NOT NULL AND EXISTS (
    SELECT 1 FROM unnest(p_filiais) slug
    WHERE slug <> ALL (ARRAY['assessoria','cred','ethernexus','grao','hortstufas','terceiriza','worldgym']::text[])
  ) THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='invalid_dashboard_branch';
  END IF;

  WITH accessible_companies AS MATERIALIZED (
    SELECT m.slug, m.nome, m.empresa_id
      FROM crm_scope_private.company_map m
     WHERE m.validated_at IS NOT NULL
       AND crm_scope_private.company_access(m.empresa_id, false)
       AND NOT EXISTS (
         SELECT 1 FROM erp.portal_empresa_status st
         WHERE st.slug=m.slug AND st.status='inativo'
       )
       AND (p_filiais IS NULL OR cardinality(p_filiais)=0 OR m.slug=ANY(p_filiais))
  ),
  accessible_products AS MATERIALIZED (
    SELECT p.produto_id, p.empresa_id, p.codigo, p.nome, p.ativo, c.slug, c.nome AS filial
      FROM comercial_360.produtos p
      JOIN accessible_companies c USING (empresa_id)
  ),
  visible_opportunities AS MATERIALIZED (
    SELECT o.oportunidade_id, o.cliente_id_global, o.produto_id, o.etapa_id,
           o.valor_potencial, o.criado_em, o.fechada_em, o.motivo_perda,
           p.slug, p.filial, p.codigo AS produto_codigo, p.nome AS produto_nome,
           e.codigo AS etapa_codigo, e.nome AS etapa_nome, e.tipo AS etapa_tipo,
           e.ordem AS etapa_ordem, o.responsavel_usuario_id
      FROM crm.oportunidades o
      JOIN accessible_products p USING (produto_id)
      JOIN crm.pipeline_etapas e USING (etapa_id)
  ),
  period_leads AS MATERIALIZED (
    SELECT l.lead_id, l.cliente_id_global, l.produto_id, l.status, l.objetivo,
           l.origem, l.data_entrada, p.slug, p.filial,
           EXISTS (
             SELECT 1 FROM visible_opportunities o
              WHERE o.cliente_id_global=l.cliente_id_global
                AND o.produto_id=l.produto_id
           ) AS in_funnel
      FROM comercial_360.leads l
      JOIN accessible_products p USING (produto_id)
     WHERE (l.data_entrada AT TIME ZONE 'America/Sao_Paulo')::date BETWEEN v_inicio AND v_fim
  ),
  product_counts AS (
    SELECT p.slug,
           count(DISTINCT p.produto_id) FILTER (WHERE p.ativo)::integer AS product_count,
           count(DISTINCT cp.cliente_produto_id) FILTER (WHERE lower(coalesce(cp.status,''))='ativo')::integer AS active_product_links
      FROM accessible_products p
      LEFT JOIN comercial_360.cliente_produtos cp USING (produto_id)
     GROUP BY p.slug
  ),
  branch_clients AS (
    SELECT p.slug, cp.cliente_id_global
      FROM accessible_products p
      JOIN comercial_360.cliente_produtos cp USING (produto_id)
    UNION
    SELECT o.slug, o.cliente_id_global
      FROM visible_opportunities o
     WHERE o.cliente_id_global IS NOT NULL
  ),
  client_counts AS (
    SELECT bc.slug,
           count(DISTINCT bc.cliente_id_global)::integer AS customer_count,
           count(DISTINCT bc.cliente_id_global) FILTER (WHERE lower(coalesce(cl.status_cliente,''))='ativo')::integer AS active_customer_count
      FROM branch_clients bc
      JOIN comercial_360.clientes cl USING (cliente_id_global)
     GROUP BY bc.slug
  ),
  stage_counts AS (
    SELECT slug, etapa_codigo, etapa_nome, etapa_tipo, etapa_ordem,
           count(*)::integer AS total
      FROM visible_opportunities
     WHERE etapa_tipo='aberta'
     GROUP BY slug, etapa_codigo, etapa_nome, etapa_tipo, etapa_ordem
  ),
  opportunity_counts AS (
    SELECT c.slug,
           count(o.oportunidade_id) FILTER (WHERE o.etapa_tipo='aberta')::integer AS open_count,
           count(o.oportunidade_id) FILTER (WHERE upper(o.etapa_codigo)='PROPOSTA')::integer AS proposal_count,
           count(o.oportunidade_id) FILTER (
             WHERE o.etapa_tipo='ganha'
               AND (o.fechada_em AT TIME ZONE 'America/Sao_Paulo')::date BETWEEN v_inicio AND v_fim
           )::integer AS won_count,
           count(o.oportunidade_id) FILTER (
             WHERE o.etapa_tipo='perdida'
               AND (o.fechada_em AT TIME ZONE 'America/Sao_Paulo')::date BETWEEN v_inicio AND v_fim
           )::integer AS lost_count
      FROM accessible_companies c
      LEFT JOIN visible_opportunities o ON o.slug=c.slug
     GROUP BY c.slug
  ),
  lead_counts AS (
    SELECT l.slug,
           count(*)::integer AS total,
           count(*) FILTER (WHERE lower(coalesce(l.status,''))='novo' AND NOT l.in_funnel)::integer AS new_without_opportunity,
           count(*) FILTER (WHERE l.in_funnel)::integer AS in_funnel,
           count(*) FILTER (WHERE NOT l.in_funnel AND lower(coalesce(l.status,'')) IN ('nao_convertido','perdido'))::integer AS not_converted
      FROM period_leads l
     GROUP BY l.slug
  ),
  objective_counts AS (
    SELECT l.slug, nullif(btrim(objective.value), '') AS objective, count(DISTINCT l.lead_id)::integer AS total
      FROM period_leads l
      CROSS JOIN LATERAL regexp_split_to_table(coalesce(l.objetivo,''), '[;,]') AS objective(value)
     WHERE nullif(btrim(objective.value), '') IS NOT NULL
       AND lower(coalesce(l.status,''))='novo'
       AND NOT l.in_funnel
     GROUP BY l.slug, nullif(btrim(objective.value), '')
  ),
  channel_counts AS (
    SELECT l.slug, l.filial,
           CASE
             WHEN lower(coalesce(l.origem,'')) ~ 'cazu|whats|hermes' THEN 'WhatsApp'
             WHEN lower(coalesce(l.origem,'')) ~ 'palestra|evento|sinduscon|crea' THEN 'Palestras e eventos'
             WHEN lower(coalesce(l.origem,'')) ~ 'instagram|facebook|meta|social' THEN 'Redes sociais'
             WHEN lower(coalesce(l.origem,'')) ~ 'indic|recomend|parceir' THEN 'Indicação e parceiros'
             WHEN lower(coalesce(l.origem,'')) ~ 'site|formul|landing|web' THEN 'Site e formulário'
             ELSE coalesce(nullif(btrim(l.origem), ''), 'Não informado')
           END AS channel,
           count(*)::integer AS total
      FROM period_leads l
     GROUP BY l.slug, l.filial, channel
  ),
  loss_counts AS (
    SELECT o.slug, o.filial, coalesce(nullif(btrim(o.motivo_perda),''),'Sem motivo informado') AS reason,
           count(*)::integer AS total
      FROM visible_opportunities o
     WHERE o.etapa_tipo='perdida'
       AND o.fechada_em IS NOT NULL
       AND (o.fechada_em AT TIME ZONE 'America/Sao_Paulo')::date BETWEEN v_inicio AND v_fim
     GROUP BY o.slug, o.filial, coalesce(nullif(btrim(o.motivo_perda),''),'Sem motivo informado')
  ),
  urgent_tasks AS (
    SELECT t.tarefa_id, t.titulo, t.prazo_em, t.prioridade,
           o.slug, o.filial, o.produto_nome,
           coalesce(cl.nome_preferencial, o.titulo) AS customer_name,
           responsible.nome AS responsible_name,
           (t.prazo_em < now()) AS overdue
      FROM crm.tarefas t
      JOIN visible_opportunities o ON o.oportunidade_id=t.oportunidade_id AND o.etapa_tipo='aberta'
      LEFT JOIN comercial_360.clientes cl ON cl.cliente_id_global=o.cliente_id_global
      LEFT JOIN seguranca_comercial.usuarios responsible ON responsible.usuario_id=t.responsavel_usuario_id
     WHERE t.prazo_em IS NOT NULL
       AND t.concluida_em IS NULL
       AND t.prazo_em <= now() + interval '60 minutes'
       AND lower(coalesce(t.status,'')) NOT IN ('concluida','concluído','concluido','completed','done','cancelada','cancelado')
     ORDER BY t.prazo_em ASC
     LIMIT 50
  ),
  pending_notifications AS (
    SELECT n.canal, count(*)::integer AS total
      FROM crm.notificacoes_outbox n
      JOIN period_leads l ON l.lead_id=n.lead_id
     WHERE n.estado='pending'
     GROUP BY n.canal
  )
  SELECT jsonb_build_object(
    'generated_at', now(),
    'period_start', v_inicio,
    'period_end', v_fim,
    'sla', (SELECT jsonb_build_object('timezone', timezone, 'hora_inicio', hora_inicio,
             'hora_fim', hora_fim, 'dias_uteis', dias_uteis, 'minutos_sla_especialista', minutos_sla_especialista,
             'cazu_24h', cazu_24h) FROM crm.configuracao_sla WHERE id=1),
    'notifications', jsonb_build_object(
      'pending_by_channel', coalesce((SELECT jsonb_object_agg(canal,total) FROM pending_notifications),'{}'::jsonb),
      'whatsapp_delegated', (SELECT count(*)::integer FROM crm.notificacoes_outbox n JOIN period_leads l ON l.lead_id=n.lead_id WHERE n.canal='whatsapp' AND n.estado='delegated')
    ),
    'urgent_tasks', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'task_id', tarefa_id, 'title', titulo, 'due_at', prazo_em, 'priority', prioridade,
        'branch_scope', slug, 'branch_name', filial, 'product_name', produto_nome,
        'customer_name', customer_name, 'responsible_name', responsible_name,
        'overdue', overdue
      ) ORDER BY prazo_em)
      FROM urgent_tasks
    ), '[]'::jsonb),
    'branches', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'scope', c.slug, 'name', c.nome,
        'customers_total', coalesce(cc.customer_count,0),
        'customers_active', coalesce(cc.active_customer_count,0),
        'products_total', coalesce(pc.product_count,0),
        'active_product_links', coalesce(pc.active_product_links,0),
        'leads_total', coalesce(lc.total,0),
        'leads_new_without_opportunity', coalesce(lc.new_without_opportunity,0),
        'leads_in_funnel', coalesce(lc.in_funnel,0),
        'leads_not_converted', coalesce(lc.not_converted,0),
        'open_opportunities', coalesce(oc.open_count,0),
        'proposals', coalesce(oc.proposal_count,0),
        'won_in_period', coalesce(oc.won_count,0),
        'lost_in_period', coalesce(oc.lost_count,0),
        'conversion_rate', CASE WHEN coalesce(oc.won_count,0)+coalesce(oc.lost_count,0)=0 THEN NULL
          ELSE round(100.0*oc.won_count/(oc.won_count+oc.lost_count),1) END,
        'urgent_overdue', (SELECT count(*)::integer FROM urgent_tasks ut WHERE ut.slug=c.slug AND ut.overdue),
        'urgent_due_soon', (SELECT count(*)::integer FROM urgent_tasks ut WHERE ut.slug=c.slug AND NOT ut.overdue),
        'stages', coalesce((SELECT jsonb_agg(jsonb_build_object('code',s.etapa_codigo,'name',s.etapa_nome,'count',s.total) ORDER BY s.etapa_ordem)
          FROM stage_counts s WHERE s.slug=c.slug),'[]'::jsonb),
        'new_lead_objectives', coalesce((SELECT jsonb_agg(jsonb_build_object('objective',o.objective,'count',o.total) ORDER BY o.total DESC,o.objective)
          FROM objective_counts o WHERE o.slug=c.slug),'[]'::jsonb)
      ) ORDER BY c.nome)
        FROM accessible_companies c
        LEFT JOIN client_counts cc USING (slug)
        LEFT JOIN product_counts pc USING (slug)
        LEFT JOIN lead_counts lc USING (slug)
        LEFT JOIN opportunity_counts oc USING (slug)
    ), '[]'::jsonb),
    'channels', coalesce((SELECT jsonb_agg(jsonb_build_object('branch_scope',slug,'branch_name',filial,'channel',channel,'count',total) ORDER BY channel,filial) FROM channel_counts),'[]'::jsonb),
    'loss_reasons', coalesce((SELECT jsonb_agg(jsonb_build_object('branch_scope',slug,'branch_name',filial,'reason',reason,'count',total) ORDER BY total DESC,reason) FROM loss_counts),'[]'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION api_comercial.crm_resumo_executivo_grupo(date,date,text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION api_comercial.crm_resumo_executivo_grupo(date,date,text[]) TO authenticated;

-- All chat writes pass through one idempotent RPC. The Hermes/Cazu runtime can
-- post a WhatsApp message without receiving write access to CRM tables.
CREATE OR REPLACE FUNCTION crm_scope_private.redact_message_text(p_text text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path TO ''
AS $function$
DECLARE v_text text := coalesce(p_text,'');
BEGIN
  v_text := regexp_replace(v_text, '[0-9]{2}\.?[0-9]{3}\.?[0-9]{3}/?[0-9]{4}-?[0-9]{2}|[0-9]{3}\.?[0-9]{3}\.?[0-9]{3}-?[0-9]{2}', '[dado oculto]', 'g');
  v_text := regexp_replace(v_text, '\m(cpf|cnpj|rg|cnh|cin|passaporte|documento)\M\s*[:#=-]?\s*[[:alnum:][:punct:]]{4,24}', '[dado oculto]', 'gi');
  v_text := regexp_replace(v_text, '[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}', '[dado oculto]', 'gi');
  v_text := regexp_replace(v_text, '\m(cep)\M\s*[:#=-]?\s*[0-9]{5}-?[0-9]{3}', '[dado oculto]', 'gi');
  v_text := regexp_replace(v_text, '\m(data de nascimento|nascimento|nascido(a)? em)\M\s*[:#=-]?\s*[0-9]{1,2}[/. -][0-9]{1,2}[/. -][0-9]{2,4}', '[dado oculto]', 'gi');
  v_text := regexp_replace(v_text, '\m(renda pessoal|minha renda|renda mensal|sal[aá]rio|remunera[cç][aã]o)\M[^;\n.]{0,100}', '[dado oculto]', 'gi');
  v_text := regexp_replace(v_text, '\m(meu endere[cç]o|endere[cç]o|logradouro|resido em|reside em|moro em|mora em|rua|avenida|travessa|alameda|rodovia)\M[^;\n.]{0,180}', '[dado oculto]', 'gi');
  v_text := regexp_replace(v_text, '\m(dados banc[aá]rios|ag[eê]ncia|conta banc[aá]ria|conta corrente|chave pix|banco)\M[^;\n.]{0,120}', '[dado oculto]', 'gi');
  RETURN left(v_text, 16000);
END;
$function$;
REVOKE ALL ON FUNCTION crm_scope_private.redact_message_text(text) FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS crm.whatsapp_portal_user_map (
  conta_externa_id text PRIMARY KEY CHECK (length(btrim(conta_externa_id)) BETWEEN 1 AND 255),
  usuario_id uuid NOT NULL REFERENCES seguranca_comercial.usuarios(usuario_id) ON DELETE RESTRICT,
  ativo boolean NOT NULL DEFAULT true,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_por uuid REFERENCES auth.users(id) ON DELETE RESTRICT
);
ALTER TABLE crm.whatsapp_portal_user_map ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON crm.whatsapp_portal_user_map FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION api_comercial.crm_configurar_whatsapp_usuario(
  p_conta_externa_id text,
  p_usuario_id uuid,
  p_ativo boolean DEFAULT true
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE v_portal_user bigint; v_is_admin boolean := false; v_name text;
BEGIN
  v_portal_user := crm_scope_private.erp_user();
  SELECT coalesce(u.perfil='admin',false) INTO v_is_admin
    FROM erp.portal_usuarios u WHERE u.id=v_portal_user;
  v_is_admin := coalesce(v_is_admin,false) OR EXISTS (
    SELECT 1 FROM crm_scope_private.dashboard_group_access a WHERE a.auth_user_id=auth.uid()
  );
  IF NOT v_is_admin THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='crm_admin_required'; END IF;
  IF nullif(btrim(p_conta_externa_id),'') IS NULL OR length(btrim(p_conta_externa_id))>255 THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='CRM_CONTA_WHATSAPP_INVALIDA';
  END IF;
  SELECT u.nome INTO v_name FROM seguranca_comercial.usuarios u
   WHERE u.usuario_id=p_usuario_id AND u.ativo=true;
  IF v_name IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='CRM_USUARIO_REMETENTE_INVALIDO'; END IF;
  INSERT INTO crm.whatsapp_portal_user_map(conta_externa_id,usuario_id,ativo,atualizado_em,atualizado_por)
  VALUES(btrim(p_conta_externa_id),p_usuario_id,coalesce(p_ativo,true),now(),auth.uid())
  ON CONFLICT(conta_externa_id) DO UPDATE SET
    usuario_id=EXCLUDED.usuario_id, ativo=EXCLUDED.ativo, atualizado_em=now(), atualizado_por=auth.uid();
  RETURN v_name;
END;
$function$;
REVOKE ALL ON FUNCTION api_comercial.crm_configurar_whatsapp_usuario(text,uuid,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION api_comercial.crm_configurar_whatsapp_usuario(text,uuid,boolean) TO authenticated;

-- The integration identity is separate from the five WhatsApp account-to-user
-- mappings above. It can only write through the Cazu-specific ingest RPC.
CREATE OR REPLACE FUNCTION crm_scope_private.valid_cazu_scopes(p_escopos text[])
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $function$
  SELECT coalesce(
    cardinality(p_escopos) BETWEEN 1 AND 3
    AND p_escopos <@ ARRAY['cred','assessoria','terceiriza']::text[]
    AND cardinality(p_escopos)=(SELECT count(DISTINCT s) FROM unnest(p_escopos) s),
    false
  )
$function$;
REVOKE ALL ON FUNCTION crm_scope_private.valid_cazu_scopes(text[]) FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS crm.cazu_integracao_usuarios (
  auth_user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE RESTRICT,
  escopos text[] NOT NULL CHECK (crm_scope_private.valid_cazu_scopes(escopos)),
  ativo boolean NOT NULL DEFAULT true,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_por uuid REFERENCES auth.users(id) ON DELETE RESTRICT
);
ALTER TABLE crm.cazu_integracao_usuarios ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON crm.cazu_integracao_usuarios FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION api_comercial.crm_configurar_usuario_cazu(
  p_auth_user_id uuid,
  p_escopos text[],
  p_ativo boolean DEFAULT true
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_portal_user bigint;
  v_is_admin boolean := false;
  v_perfil text;
BEGIN
  v_portal_user := crm_scope_private.erp_user();
  SELECT coalesce(u.perfil='admin',false) INTO v_is_admin
    FROM erp.portal_usuarios u WHERE u.id=v_portal_user;
  v_is_admin := coalesce(v_is_admin,false) OR EXISTS (
    SELECT 1 FROM crm_scope_private.dashboard_group_access a WHERE a.auth_user_id=(SELECT auth.uid())
  );
  IF NOT v_is_admin THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='crm_admin_required'; END IF;
  IF p_auth_user_id IS NULL OR NOT crm_scope_private.valid_cazu_scopes(p_escopos) THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='CRM_USUARIO_CAZU_INVALIDO';
  END IF;

  SELECT pu.id, pu.perfil INTO v_portal_user, v_perfil
    FROM erp.portal_usuarios pu
    JOIN auth.users au ON lower(au.email)=lower(pu.email)
   WHERE au.id=p_auth_user_id AND au.email_confirmed_at IS NOT NULL AND pu.ativo=1;
  IF v_portal_user IS NULL OR v_perfil='admin'
     OR NOT EXISTS (SELECT 1 FROM comercial_360.crm_usuarios c WHERE c.auth_user_id=p_auth_user_id AND c.ativo)
     OR NOT EXISTS (
       SELECT 1 FROM seguranca_comercial.usuarios s
        WHERE s.auth_user_id=p_auth_user_id AND s.ativo AND s.perfil<>'pendente'
          AND NOT s.pode_ver_dados_pessoais AND NOT s.pode_ver_valores
     )
     OR EXISTS (
       SELECT 1 FROM unnest(p_escopos) requested(scope)
        WHERE NOT EXISTS (SELECT 1 FROM erp.portal_usuario_empresas e WHERE e.usuario_id=v_portal_user AND e.empresa_slug=requested.scope)
           OR NOT EXISTS (SELECT 1 FROM portal_acesso.permissoes p
                           JOIN crm_scope_private.company_map m ON m.empresa_id=p.empresa_id
                          WHERE p.usuario_id=p_auth_user_id AND m.slug=requested.scope
                            AND p.modulo='comercial' AND p.pode_ler AND p.pode_gravar AND NOT p.pode_excluir)
     ) THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='CRM_USUARIO_CAZU_SEM_ACESSO_MINIMO';
  END IF;

  INSERT INTO crm.cazu_integracao_usuarios(auth_user_id,escopos,ativo,atualizado_em,atualizado_por)
  VALUES(p_auth_user_id,p_escopos,coalesce(p_ativo,true),now(),auth.uid())
  ON CONFLICT(auth_user_id) DO UPDATE SET
    escopos=EXCLUDED.escopos,ativo=EXCLUDED.ativo,atualizado_em=now(),atualizado_por=auth.uid();
END;
$function$;
REVOKE ALL ON FUNCTION api_comercial.crm_configurar_usuario_cazu(uuid,text[],boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION api_comercial.crm_configurar_usuario_cazu(uuid,text[],boolean) TO authenticated;

-- Dedicated Cazu identities do not need permission to inspect personal data.
CREATE OR REPLACE FUNCTION crm_scope_private.erp_user()
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT min(u.id)
    FROM erp.portal_usuarios u
    JOIN auth.users a ON lower(a.email)=lower(u.email)
   WHERE a.id=(SELECT auth.uid()) AND a.email_confirmed_at IS NOT NULL AND u.ativo=1
     AND EXISTS (SELECT 1 FROM comercial_360.crm_usuarios c WHERE c.auth_user_id=a.id AND c.ativo)
     AND EXISTS (
       SELECT 1 FROM seguranca_comercial.usuarios s
        WHERE s.auth_user_id=a.id AND s.ativo AND s.perfil<>'pendente'
          AND (s.pode_ver_dados_pessoais OR EXISTS (
            SELECT 1 FROM crm.cazu_integracao_usuarios ci WHERE ci.auth_user_id=a.id AND ci.ativo
          ))
     )
     AND portal_acesso.sessao_ativa()
  HAVING count(*)=1
$function$;

CREATE OR REPLACE FUNCTION seguranca_comercial.crm_usuario_operacional(p_exigir_valores boolean DEFAULT false)
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE v_usuario_id uuid;
BEGIN
  SELECT u.usuario_id INTO v_usuario_id
    FROM seguranca_comercial.usuarios u
   WHERE u.auth_user_id=(SELECT auth.uid()) AND u.ativo AND u.perfil<>'pendente'
     AND (u.pode_ver_dados_pessoais OR EXISTS (
       SELECT 1 FROM crm.cazu_integracao_usuarios ci WHERE ci.auth_user_id=(SELECT auth.uid()) AND ci.ativo
     ))
     AND (NOT p_exigir_valores OR u.pode_ver_valores)
   LIMIT 1;
  IF v_usuario_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE=CASE WHEN p_exigir_valores THEN 'CRM_VALORES_ACESSO_NEGADO' ELSE 'CRM_ESCRITA_ACESSO_NEGADO' END;
  END IF;
  RETURN v_usuario_id;
END;
$function$;

CREATE OR REPLACE FUNCTION api_comercial.crm_registrar_mensagem(
  p_escopo text,
  p_produto_id uuid,
  p_cliente_id_global uuid,
  p_texto text,
  p_remetente_tipo text,
  p_direcao text,
  p_provedor text,
  p_conta_externa_id text,
  p_contato_externo_id text,
  p_external_message_id text,
  p_oportunidade_id uuid DEFAULT NULL,
  p_responsavel_usuario_id uuid DEFAULT NULL,
  p_telefone_contato text DEFAULT NULL,
  p_tipo text DEFAULT 'texto',
  p_ocorrido_em timestamptz DEFAULT now(),
  p_status_conversa text DEFAULT 'aberta',
  p_anexo_id_externo text DEFAULT NULL,
  p_anexo_nome text DEFAULT NULL,
  p_anexo_mime_type text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_context jsonb;
  v_conversa crm.conversas;
  v_mensagem_id uuid;
  v_interacao_usuario uuid;
  v_existing_conversa_id uuid;
  v_sender_name text;
  v_texto text;
  v_phone text;
  v_cazu crm.cazu_integracao_usuarios;
BEGIN
  SELECT * INTO v_cazu FROM crm.cazu_integracao_usuarios ci
   WHERE ci.auth_user_id=(SELECT auth.uid()) AND ci.ativo AND p_escopo=ANY(ci.escopos);
  IF v_cazu.auth_user_id IS NULL OR p_escopo NOT IN ('cred','assessoria','terceiriza') THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='CRM_CAZU_INTEGRACAO_FORBIDDEN';
  END IF;
  v_context := crm_scope_private.context(p_escopo);
  IF NOT coalesce((v_context->>'can_write')::boolean,false)
     OR NOT crm_scope_private.product_access(p_produto_id,p_escopo,true) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='crm_write_forbidden';
  END IF;
  IF p_produto_id IS NULL OR p_cliente_id_global IS NULL
     OR nullif(btrim(p_provedor),'') IS NULL
     OR nullif(btrim(p_conta_externa_id),'') IS NULL
     OR nullif(btrim(p_contato_externo_id),'') IS NULL
     OR nullif(btrim(p_external_message_id),'') IS NULL
     OR p_direcao IS NULL OR p_remetente_tipo IS NULL OR p_tipo IS NULL OR p_status_conversa IS NULL
     OR p_direcao NOT IN ('recebida','enviada')
     OR p_remetente_tipo NOT IN ('cliente','usuario','agente','sistema','desconhecido')
     OR p_tipo NOT IN ('texto','imagem','audio','video','documento','figurinha','localizacao','contato','template','sistema','desconhecido')
     OR p_status_conversa NOT IN ('aberta','em_atendimento','encerrada') THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='CRM_MENSAGEM_INVALIDA';
  END IF;
  IF (p_direcao='recebida' AND p_remetente_tipo<>'cliente')
     OR (p_direcao='enviada' AND p_remetente_tipo NOT IN ('usuario','agente','sistema')) THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='CRM_AUTOR_DIRECAO_INVALIDOS';
  END IF;
  IF p_remetente_tipo='usuario' THEN
    SELECT u.usuario_id,u.nome INTO v_interacao_usuario,v_sender_name
      FROM crm.whatsapp_portal_user_map map
      JOIN seguranca_comercial.usuarios u ON u.usuario_id=map.usuario_id
     WHERE map.conta_externa_id=btrim(p_conta_externa_id)
       AND map.ativo=true AND u.ativo=true;
    IF v_sender_name IS NULL THEN
      RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='CRM_CONTA_WHATSAPP_SEM_USUARIO';
    END IF;
  ELSIF p_remetente_tipo='agente' THEN
    v_sender_name := 'Cazu';
  ELSIF p_remetente_tipo='cliente' THEN
    v_sender_name := 'Cliente';
  ELSE
    v_sender_name := 'Sistema';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM comercial_360.clientes c WHERE c.cliente_id_global=p_cliente_id_global) THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='CRM_CLIENTE_NAO_ENCONTRADO';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM comercial_360.leads l
     WHERE l.cliente_id_global=p_cliente_id_global AND l.produto_id=p_produto_id
    UNION ALL
    SELECT 1 FROM comercial_360.cliente_produtos cp
     WHERE cp.cliente_id_global=p_cliente_id_global AND cp.produto_id=p_produto_id
    UNION ALL
    SELECT 1 FROM crm.oportunidades o
     WHERE o.cliente_id_global=p_cliente_id_global AND o.produto_id=p_produto_id
  ) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='CRM_CLIENTE_PRODUTO_FORA_ESCOPO';
  END IF;
  IF p_oportunidade_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM crm.oportunidades o
    WHERE o.oportunidade_id=p_oportunidade_id AND o.cliente_id_global=p_cliente_id_global
      AND o.produto_id=p_produto_id
  ) THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='CRM_OPORTUNIDADE_CLIENTE_DIVERGENTE';
  END IF;

  IF nullif(btrim(p_telefone_contato),'') IS NOT NULL THEN
    v_phone := regexp_replace(p_telefone_contato, '[^0-9]', '', 'g');
    IF length(v_phone) IN (10,11) THEN v_phone := '+55'||v_phone;
    ELSIF length(v_phone) BETWEEN 12 AND 15 THEN v_phone := '+'||v_phone;
    ELSE v_phone := NULL;
    END IF;
  END IF;
  IF length(coalesce(p_anexo_id_externo,'')) > 512
     OR length(coalesce(p_anexo_nome,'')) > 512
     OR length(coalesce(p_anexo_mime_type,'')) > 255 THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='CRM_ANEXO_INVALIDO';
  END IF;

  INSERT INTO crm.conversas (
    cliente_id_global, canal, provedor, conta_externa_id, contato_externo_id,
    telefone_contato, status, origem, responsavel_usuario_id,
    iniciado_em, ultima_mensagem_em
  ) VALUES (
    p_cliente_id_global, 'whatsapp', btrim(p_provedor), btrim(p_conta_externa_id), btrim(p_contato_externo_id),
    v_phone, CASE WHEN p_remetente_tipo='usuario' THEN 'em_atendimento' ELSE p_status_conversa END,
    'Cazu (WhatsApp)', p_responsavel_usuario_id,
    coalesce(p_ocorrido_em,now()), coalesce(p_ocorrido_em,now())
  )
  ON CONFLICT (canal, provedor, conta_externa_id, contato_externo_id)
  DO UPDATE SET
    ultima_mensagem_em = greatest(crm.conversas.ultima_mensagem_em, EXCLUDED.ultima_mensagem_em),
    telefone_contato = coalesce(EXCLUDED.telefone_contato, crm.conversas.telefone_contato),
    responsavel_usuario_id = coalesce(EXCLUDED.responsavel_usuario_id, crm.conversas.responsavel_usuario_id),
    status = CASE WHEN crm.conversas.status='encerrada' THEN 'aberta'
                  WHEN EXCLUDED.status='em_atendimento' THEN 'em_atendimento'
                  ELSE crm.conversas.status END,
    atualizado_em = now()
  RETURNING * INTO v_conversa;

  IF v_conversa.cliente_id_global IS DISTINCT FROM p_cliente_id_global THEN
    RAISE EXCEPTION USING ERRCODE='23505', MESSAGE='CRM_CONVERSA_CLIENTE_CONFLITO';
  END IF;
  IF v_conversa.cazu_pausada AND p_direcao='enviada' AND p_remetente_tipo='agente' THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='CRM_CAZU_CONTATO_PAUSADO';
  END IF;

  v_texto := crm_scope_private.redact_message_text(p_texto);
  INSERT INTO crm.mensagens (
    conversa_id, provedor, conta_externa_id, external_message_id,
    direcao, tipo, texto, remetente_tipo, remetente_nome,
    enviada_por_usuario_id, enviada_por_agente, origem, status_entrega,
    ocorrido_em, recebida_em, enviada_em, anexo_id_externo, anexo_nome,
    anexo_mime_type, sensibilidade
  ) VALUES (
    v_conversa.conversa_id, btrim(p_provedor), btrim(p_conta_externa_id), btrim(p_external_message_id),
    p_direcao, p_tipo, nullif(v_texto,''), p_remetente_tipo, v_sender_name,
    v_interacao_usuario, CASE WHEN p_remetente_tipo='agente' THEN 'Cazu' END,
    'Cazu (WhatsApp)', CASE WHEN p_direcao='recebida' THEN 'recebida' ELSE 'enviada' END,
    coalesce(p_ocorrido_em,now()),
    CASE WHEN p_direcao='recebida' THEN coalesce(p_ocorrido_em,now()) END,
    CASE WHEN p_direcao='enviada' THEN coalesce(p_ocorrido_em,now()) END,
    nullif(btrim(p_anexo_id_externo),''),
    crm_scope_private.redact_message_text(nullif(btrim(p_anexo_nome),'')),
    nullif(btrim(p_anexo_mime_type),''),
    'nao_classificada'
  )
  ON CONFLICT (provedor, conta_externa_id, external_message_id) DO NOTHING
  RETURNING mensagem_id INTO v_mensagem_id;

  IF v_mensagem_id IS NULL THEN
    SELECT m.mensagem_id,m.conversa_id INTO v_mensagem_id,v_existing_conversa_id FROM crm.mensagens m
     WHERE m.provedor=btrim(p_provedor) AND m.conta_externa_id=btrim(p_conta_externa_id)
       AND m.external_message_id=btrim(p_external_message_id);
    IF v_existing_conversa_id IS DISTINCT FROM v_conversa.conversa_id THEN
      RAISE EXCEPTION USING ERRCODE='23505', MESSAGE='CRM_EXTERNAL_MESSAGE_ID_CONFLITO';
    END IF;
    RETURN v_mensagem_id;
  END IF;

  INSERT INTO crm.interacoes (
    cliente_id_global, oportunidade_id, conversa_id, canal, direcao, tipo,
    resumo, ocorrido_em, usuario_id, agente, origem
  ) VALUES (
    p_cliente_id_global, p_oportunidade_id, v_conversa.conversa_id, 'whatsapp',
    CASE WHEN p_direcao='recebida' THEN 'entrada' ELSE 'saida' END,
    'mensagem', CASE WHEN length(coalesce(v_texto,''))>=2 THEN v_texto ELSE '['||p_tipo||']' END, coalesce(p_ocorrido_em,now()),
    v_interacao_usuario, v_sender_name, 'Cazu (WhatsApp)'
  );

  RETURN v_mensagem_id;
END;
$function$;
REVOKE ALL ON FUNCTION api_comercial.crm_registrar_mensagem(text,uuid,uuid,text,text,text,text,text,text,text,uuid,uuid,text,text,timestamptz,text,text,text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION api_comercial.crm_registrar_mensagem(text,uuid,uuid,text,text,text,text,text,text,text,uuid,uuid,text,text,timestamptz,text,text,text,text) TO authenticated;

ALTER TABLE crm.conversas
  ADD COLUMN IF NOT EXISTS cazu_pausada boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS cazu_pausada_por uuid REFERENCES seguranca_comercial.usuarios(usuario_id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS cazu_pausada_em timestamptz;
ALTER TABLE crm.conversas
  ADD CONSTRAINT conversas_cazu_pause_consistency_check
  CHECK (NOT cazu_pausada OR (cazu_pausada_por IS NOT NULL AND cazu_pausada_em IS NOT NULL));

CREATE OR REPLACE FUNCTION api_comercial.crm_definir_pausa_cazu(
  p_escopo text,
  p_conversa_id uuid,
  p_pausada boolean,
  p_conta_externa_id text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE v_conversa crm.conversas; v_usuario_id uuid; v_user_name text; v_context jsonb;
BEGIN
  IF p_escopo NOT IN ('cred','assessoria','terceiriza') THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='crm_write_forbidden';
  END IF;
  v_context := crm_scope_private.context(p_escopo);
  IF NOT coalesce((v_context->>'can_write')::boolean,false) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='crm_write_forbidden';
  END IF;
  IF p_conversa_id IS NULL OR p_pausada IS NULL OR nullif(btrim(p_conta_externa_id),'') IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='CRM_PAUSA_INVALIDA';
  END IF;
  SELECT u.usuario_id,u.nome INTO v_usuario_id,v_user_name
    FROM crm.whatsapp_portal_user_map map
    JOIN seguranca_comercial.usuarios u ON u.usuario_id=map.usuario_id
   WHERE map.conta_externa_id=btrim(p_conta_externa_id) AND map.ativo=true AND u.ativo=true;
  IF v_usuario_id IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='CRM_CONTA_WHATSAPP_SEM_USUARIO'; END IF;
  UPDATE crm.conversas c
     SET cazu_pausada=p_pausada,
         cazu_pausada_por=CASE WHEN p_pausada THEN v_usuario_id ELSE c.cazu_pausada_por END,
         cazu_pausada_em=CASE WHEN p_pausada THEN now() ELSE c.cazu_pausada_em END,
         status=CASE WHEN p_pausada THEN 'em_atendimento' ELSE 'aberta' END,
         atualizado_em=now()
   WHERE c.conversa_id=p_conversa_id
     AND c.conta_externa_id=btrim(p_conta_externa_id)
     AND (crm_scope_private.client_access(c.cliente_id_global,p_escopo)
       OR EXISTS (SELECT 1 FROM comercial_360.leads l JOIN comercial_360.produtos p USING(produto_id)
         WHERE l.cliente_id_global=c.cliente_id_global
           AND crm_scope_private.product_access(p.produto_id,p_escopo,true)))
   RETURNING c.* INTO v_conversa;
  IF v_conversa.conversa_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='P0002', MESSAGE='CRM_CONVERSA_NAO_ENCONTRADA';
  END IF;
  INSERT INTO crm.interacoes(
    cliente_id_global,conversa_id,canal,direcao,tipo,resumo,ocorrido_em,usuario_id,agente,origem
  ) VALUES (
    v_conversa.cliente_id_global,v_conversa.conversa_id,'whatsapp','interna','estado_cazu',
    CASE WHEN p_pausada THEN 'Cazu pausada por '||v_user_name ELSE 'Cazu retomada por '||v_user_name END,
    now(),v_usuario_id,v_user_name,'Portal'
  );
  RETURN v_conversa.conversa_id;
END;
$function$;
REVOKE ALL ON FUNCTION api_comercial.crm_definir_pausa_cazu(text,uuid,boolean,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION api_comercial.crm_definir_pausa_cazu(text,uuid,boolean,text) TO authenticated;

CREATE OR REPLACE FUNCTION api_comercial.crm_escopo_interacoes(p_escopo text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE v_threads jsonb; v_recent jsonb;
BEGIN
  IF p_escopo <> 'geral' THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='crm_scope_forbidden';
  END IF;
  PERFORM crm_scope_private.context(p_escopo);

  SELECT coalesce(jsonb_agg(thread ORDER BY last_at DESC),'[]'::jsonb)
    INTO v_threads
    FROM (
      SELECT jsonb_build_object(
        'conversation_id', c.conversa_id,
        'client_id', c.cliente_id_global,
        'client_name', coalesce(cl.nome_preferencial,'Cliente'),
        'channel', c.canal,
        'provider', c.provedor,
        'account_id', c.conta_externa_id,
        'status', c.status,
        'cazu_paused', c.cazu_pausada,
        'paused_at', c.cazu_pausada_em,
        'paused_by', paused_by.nome,
        'started_at', c.iniciado_em,
        'last_at', c.ultima_mensagem_em,
        'branches', coalesce(branches.names,'[]'::jsonb),
        'messages', coalesce(messages.rows,'[]'::jsonb)
      ) AS thread,
      c.ultima_mensagem_em AS last_at
      FROM crm.conversas c
      JOIN comercial_360.clientes cl USING (cliente_id_global)
      LEFT JOIN seguranca_comercial.usuarios paused_by ON paused_by.usuario_id=c.cazu_pausada_por
      LEFT JOIN LATERAL (
        SELECT jsonb_agg(DISTINCT to_jsonb(m.nome)) AS names
          FROM (
            SELECT map.nome FROM comercial_360.cliente_produtos cp
              JOIN comercial_360.produtos p USING (produto_id)
              JOIN crm_scope_private.company_map map USING (empresa_id)
             WHERE cp.cliente_id_global=c.cliente_id_global
               AND map.validated_at IS NOT NULL
               AND crm_scope_private.company_access(map.empresa_id,false)
               AND NOT EXISTS (SELECT 1 FROM erp.portal_empresa_status st WHERE st.slug=map.slug AND st.status='inativo')
            UNION
            SELECT map.nome FROM crm.oportunidades o
              JOIN comercial_360.produtos p USING (produto_id)
              JOIN crm_scope_private.company_map map USING (empresa_id)
             WHERE o.cliente_id_global=c.cliente_id_global
               AND map.validated_at IS NOT NULL
               AND crm_scope_private.company_access(map.empresa_id,false)
               AND NOT EXISTS (SELECT 1 FROM erp.portal_empresa_status st WHERE st.slug=map.slug AND st.status='inativo')
          ) m
      ) branches ON true
      LEFT JOIN LATERAL (
        SELECT jsonb_agg(row_data ORDER BY occurred_at) AS rows
          FROM (
            SELECT jsonb_build_object(
              'message_id', m.mensagem_id,
              'text', crm_scope_private.redact_message_text(coalesce(m.texto,'')),
              'direction', m.direcao,
              'kind', m.tipo,
              'author_type', m.remetente_tipo,
              'author_name', CASE WHEN m.remetente_tipo='usuario' THEN coalesce(sender.nome,m.remetente_nome,'Equipe')
                                  WHEN m.remetente_tipo='agente' THEN 'Cazu'
                                  WHEN m.remetente_tipo='cliente' THEN 'Cliente'
                                  ELSE coalesce(m.remetente_nome,'Sistema') END,
              'occurred_at', m.ocorrido_em,
              'attachment_name', crm_scope_private.redact_message_text(m.anexo_nome),
              'attachment_type', m.anexo_mime_type,
              'delivery_status', m.status_entrega
            ) AS row_data, m.ocorrido_em AS occurred_at
              FROM crm.mensagens m
              LEFT JOIN seguranca_comercial.usuarios sender ON sender.usuario_id=m.enviada_por_usuario_id
             WHERE m.conversa_id=c.conversa_id
             ORDER BY m.ocorrido_em DESC
             LIMIT 100
          ) recent_messages
      ) messages ON true
      WHERE EXISTS (
          SELECT 1 FROM comercial_360.cliente_produtos cp
            JOIN comercial_360.produtos p USING(produto_id)
            JOIN crm_scope_private.company_map map USING(empresa_id)
           WHERE cp.cliente_id_global=c.cliente_id_global
             AND map.validated_at IS NOT NULL
             AND crm_scope_private.company_access(map.empresa_id,false)
             AND NOT EXISTS (SELECT 1 FROM erp.portal_empresa_status st WHERE st.slug=map.slug AND st.status='inativo')
          UNION
          SELECT 1 FROM crm.oportunidades o
            JOIN comercial_360.produtos p USING(produto_id)
            JOIN crm_scope_private.company_map map USING(empresa_id)
           WHERE o.cliente_id_global=c.cliente_id_global
             AND map.validated_at IS NOT NULL
             AND crm_scope_private.company_access(map.empresa_id,false)
             AND NOT EXISTS (SELECT 1 FROM erp.portal_empresa_status st WHERE st.slug=map.slug AND st.status='inativo')
          UNION
          SELECT 1 FROM comercial_360.leads l
            JOIN comercial_360.produtos p USING (produto_id)
            JOIN crm_scope_private.company_map map USING (empresa_id)
           WHERE l.cliente_id_global=c.cliente_id_global
             AND map.validated_at IS NOT NULL
             AND crm_scope_private.company_access(map.empresa_id,false)
             AND NOT EXISTS (SELECT 1 FROM erp.portal_empresa_status st WHERE st.slug=map.slug AND st.status='inativo')
      )
      ORDER BY c.ultima_mensagem_em DESC NULLS LAST
      LIMIT 150
    ) result;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'interaction_id', i.interacao_id,
    'client_name', coalesce(cl.nome_preferencial,'Cliente'),
    'channel', i.canal,
    'summary', crm_scope_private.redact_message_text(i.resumo),
    'direction', i.direcao,
    'author_name', coalesce(sender.nome,i.agente,'Equipe'),
    'occurred_at', i.ocorrido_em
  ) ORDER BY i.ocorrido_em DESC),'[]'::jsonb)
    INTO v_recent
    FROM (
      SELECT * FROM crm.interacoes x
       WHERE x.conversa_id IS NULL
         AND x.cliente_id_global IS NOT NULL
         AND EXISTS (
           SELECT 1 FROM comercial_360.cliente_produtos cp
             JOIN comercial_360.produtos p USING(produto_id)
             JOIN crm_scope_private.company_map map USING(empresa_id)
            WHERE cp.cliente_id_global=x.cliente_id_global
              AND map.validated_at IS NOT NULL
              AND crm_scope_private.company_access(map.empresa_id,false)
              AND NOT EXISTS (SELECT 1 FROM erp.portal_empresa_status st WHERE st.slug=map.slug AND st.status='inativo')
           UNION
           SELECT 1 FROM crm.oportunidades o
             JOIN comercial_360.produtos p USING(produto_id)
             JOIN crm_scope_private.company_map map USING(empresa_id)
            WHERE o.cliente_id_global=x.cliente_id_global
              AND map.validated_at IS NOT NULL
              AND crm_scope_private.company_access(map.empresa_id,false)
              AND NOT EXISTS (SELECT 1 FROM erp.portal_empresa_status st WHERE st.slug=map.slug AND st.status='inativo')
           UNION
           SELECT 1 FROM comercial_360.leads l
             JOIN comercial_360.produtos p USING(produto_id)
             JOIN crm_scope_private.company_map map USING(empresa_id)
            WHERE l.cliente_id_global=x.cliente_id_global
              AND map.validated_at IS NOT NULL
              AND crm_scope_private.company_access(map.empresa_id,false)
              AND NOT EXISTS (SELECT 1 FROM erp.portal_empresa_status st WHERE st.slug=map.slug AND st.status='inativo')
         )
       ORDER BY x.ocorrido_em DESC
       LIMIT 150
    ) i
    JOIN comercial_360.clientes cl USING (cliente_id_global)
    LEFT JOIN seguranca_comercial.usuarios sender ON sender.usuario_id=i.usuario_id;

  RETURN jsonb_build_object('threads',coalesce(v_threads,'[]'::jsonb),'recent_interactions',coalesce(v_recent,'[]'::jsonb));
END;
$function$;
REVOKE ALL ON FUNCTION api_comercial.crm_escopo_interacoes(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION api_comercial.crm_escopo_interacoes(text) TO authenticated;

-- Enforce one open opportunity per customer/product even when a caller races
-- another writer. Cazu stage changes are additionally checked against its
-- authenticated integration identity.
CREATE TABLE IF NOT EXISTS crm.open_opportunity_guard (
  cliente_id_global uuid NOT NULL,
  produto_id uuid NOT NULL,
  oportunidade_id uuid NOT NULL UNIQUE REFERENCES crm.oportunidades(oportunidade_id) ON DELETE CASCADE,
  PRIMARY KEY (cliente_id_global, produto_id)
);
ALTER TABLE crm.open_opportunity_guard ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON crm.open_opportunity_guard FROM PUBLIC, anon, authenticated;

INSERT INTO crm.open_opportunity_guard(cliente_id_global, produto_id, oportunidade_id)
SELECT o.cliente_id_global, o.produto_id, o.oportunidade_id
  FROM crm.oportunidades o
  JOIN crm.pipeline_etapas e USING (etapa_id)
 WHERE o.cliente_id_global IS NOT NULL AND o.produto_id IS NOT NULL AND e.tipo='aberta'
ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION crm_scope_private.guard_single_open_opportunity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_stage_type text;
  v_guard_owner uuid;
BEGIN
  IF TG_OP='DELETE' THEN
    DELETE FROM crm.open_opportunity_guard WHERE oportunidade_id=OLD.oportunidade_id;
    RETURN OLD;
  END IF;

  SELECT e.tipo INTO v_stage_type FROM crm.pipeline_etapas e WHERE e.etapa_id=NEW.etapa_id;
  IF TG_OP='UPDATE' AND (OLD.cliente_id_global,OLD.produto_id) IS DISTINCT FROM (NEW.cliente_id_global,NEW.produto_id) THEN
    DELETE FROM crm.open_opportunity_guard WHERE oportunidade_id=OLD.oportunidade_id;
  END IF;
  IF v_stage_type='aberta' AND NEW.cliente_id_global IS NOT NULL AND NEW.produto_id IS NOT NULL THEN
    -- The unique guard row arbitrates concurrent inserts. ON CONFLICT waits for
    -- a concurrent transaction and returns its committed owner even when the
    -- outer opportunity statement began before that transaction committed.
    INSERT INTO crm.open_opportunity_guard(cliente_id_global,produto_id,oportunidade_id)
    VALUES(NEW.cliente_id_global,NEW.produto_id,NEW.oportunidade_id)
    ON CONFLICT(cliente_id_global,produto_id) DO UPDATE
      SET oportunidade_id=crm.open_opportunity_guard.oportunidade_id
    RETURNING oportunidade_id INTO v_guard_owner;
    IF v_guard_owner IS DISTINCT FROM NEW.oportunidade_id THEN
      RAISE EXCEPTION USING ERRCODE='23505', MESSAGE='CRM_OPORTUNIDADE_ABERTA_DUPLICADA';
    END IF;
  ELSE
    DELETE FROM crm.open_opportunity_guard WHERE oportunidade_id=NEW.oportunidade_id;
  END IF;

  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION crm_scope_private.guard_single_open_opportunity() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS crm_guard_single_open_opportunity ON crm.oportunidades;
CREATE TRIGGER crm_guard_single_open_opportunity
AFTER INSERT OR UPDATE OF cliente_id_global,produto_id,etapa_id OR DELETE ON crm.oportunidades
FOR EACH ROW EXECUTE FUNCTION crm_scope_private.guard_single_open_opportunity();

CREATE OR REPLACE FUNCTION crm_scope_private.guard_cazu_opportunity_changes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_cazu boolean;
  v_old crm.pipeline_etapas;
  v_new crm.pipeline_etapas;
  v_negociacao_ordem smallint;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM crm.cazu_integracao_usuarios ci
     WHERE ci.auth_user_id=(SELECT auth.uid()) AND ci.ativo
  ) INTO v_cazu;
  IF NOT v_cazu THEN RETURN NEW; END IF;

  SELECT * INTO v_old FROM crm.pipeline_etapas WHERE etapa_id=OLD.etapa_id;
  SELECT * INTO v_new FROM crm.pipeline_etapas WHERE etapa_id=NEW.etapa_id;
  SELECT ordem INTO v_negociacao_ordem FROM crm.pipeline_etapas WHERE codigo='NEGOCIACAO';

  IF v_old.tipo IN ('ganha','perdida') THEN
    IF (to_jsonb(NEW)-'atualizado_em') IS DISTINCT FROM (to_jsonb(OLD)-'atualizado_em') THEN
      RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='CRM_CAZU_OPORTUNIDADE_FECHADA_IMUTAVEL';
    END IF;
    RETURN NEW;
  END IF;
  IF v_new.tipo IN ('ganha','perdida') THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='CRM_CAZU_NAO_FECHA_OPORTUNIDADE';
  END IF;
  IF v_new.ordem < v_old.ordem
     AND NOT (v_old.codigo='REMARKETING' AND v_new.tipo='aberta' AND v_new.ordem<=v_negociacao_ordem) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='CRM_CAZU_NAO_RETROCEDE_ETAPA';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION crm_scope_private.guard_cazu_opportunity_changes() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS crm_guard_cazu_opportunity_changes ON crm.oportunidades;
CREATE TRIGGER crm_guard_cazu_opportunity_changes
BEFORE UPDATE ON crm.oportunidades
FOR EACH ROW EXECUTE FUNCTION crm_scope_private.guard_cazu_opportunity_changes();

-- Remove the date-specific November routing rule. A new event only revives an
-- existing open REMARKETING opportunity to the new-lead stage, then the Cazu
-- event pipeline can advance it normally. Other open stages never regress.
CREATE OR REPLACE FUNCTION crm_scope_private.original_lead_criar_oportunidade(p_lead_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_lead comercial_360.leads%ROWTYPE;
  v_produto_nome text;
  v_oportunidade_id uuid;
  v_origem text;
  v_etapa_codigo text := 'NOVO_LEAD';
  v_etapa_atual text;
BEGIN
  IF p_lead_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='LEAD_ID_OBRIGATORIO';
  END IF;
  PERFORM seguranca_comercial.crm_usuario_operacional(false);
  SELECT * INTO v_lead FROM comercial_360.leads l WHERE l.lead_id=p_lead_id;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0002', MESSAGE='LEAD_NAO_ENCONTRADO'; END IF;

  v_origem := 'lead:'||p_lead_id::text;
  SELECT o.oportunidade_id,e.codigo INTO v_oportunidade_id,v_etapa_atual
    FROM crm.oportunidades o
    JOIN crm.pipeline_etapas e ON e.etapa_id=o.etapa_id
   WHERE o.origem_oportunidade=v_origem
   ORDER BY o.criado_em LIMIT 1;

  IF v_oportunidade_id IS NULL AND v_lead.cliente_id_global IS NOT NULL AND v_lead.produto_id IS NOT NULL THEN
    SELECT o.oportunidade_id,e.codigo INTO v_oportunidade_id,v_etapa_atual
      FROM crm.oportunidades o
      JOIN crm.pipeline_etapas e ON e.etapa_id=o.etapa_id
     WHERE o.cliente_id_global=v_lead.cliente_id_global
       AND o.produto_id=v_lead.produto_id
       AND e.tipo='aberta'
     ORDER BY o.criado_em DESC LIMIT 1;
  END IF;

  IF v_oportunidade_id IS NOT NULL THEN
    IF v_etapa_atual='REMARKETING' THEN
      UPDATE crm.oportunidades o
         SET etapa_id=next_stage.etapa_id,
             probabilidade=next_stage.probabilidade_padrao,
             etapa_alterada_em=now(), atualizado_em=now()
        FROM crm.pipeline_etapas next_stage
       WHERE o.oportunidade_id=v_oportunidade_id
         AND next_stage.codigo='NOVO_LEAD';
      v_etapa_atual := 'NOVO_LEAD';
    END IF;
    UPDATE comercial_360.leads
       SET detalhes=coalesce(detalhes,'{}'::jsonb)||jsonb_build_object(
             'crm_oportunidade_id',v_oportunidade_id,
             'crm_encaminhado_em',now(),
             'crm_etapa_inicial',coalesce(v_etapa_atual,'NOVO_LEAD')
           ),
           atualizado_por=auth.uid(), atualizado_em=now()
     WHERE lead_id=p_lead_id;
    RETURN v_oportunidade_id;
  END IF;

  SELECT p.nome INTO v_produto_nome FROM comercial_360.produtos p WHERE p.produto_id=v_lead.produto_id;
  v_oportunidade_id := seguranca_comercial.crm_criar_oportunidade(jsonb_build_object(
    'nome_prospect',v_lead.nome,
    'titulo',coalesce(v_produto_nome,'Oportunidade')||' - '||v_lead.nome,
    'produto_id',v_lead.produto_id,
    'etapa_codigo','NOVO_LEAD',
    'origem_oportunidade',v_origem,
    'cliente_id_global',v_lead.cliente_id_global,
    'proxima_acao',CASE WHEN nullif(btrim(v_lead.objetivo),'') IS NOT NULL
      THEN 'Retomar lead da Cazu e validar objetivo: '||btrim(v_lead.objetivo)
      ELSE 'Realizar follow-up e qualificar a oportunidade' END
  ));
  UPDATE comercial_360.leads
     SET detalhes=coalesce(detalhes,'{}'::jsonb)||jsonb_build_object(
           'crm_oportunidade_id',v_oportunidade_id,
           'crm_encaminhado_em',now(),
           'crm_etapa_inicial','NOVO_LEAD'
         ),
         atualizado_por=auth.uid(), atualizado_em=now()
   WHERE lead_id=p_lead_id;
  RETURN v_oportunidade_id;
END;
$function$;
