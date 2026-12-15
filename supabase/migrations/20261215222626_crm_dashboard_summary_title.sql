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
    SELECT o.oportunidade_id, o.cliente_id_global, o.produto_id, o.etapa_id, o.origem_oportunidade,
           o.titulo, o.valor_potencial, o.criado_em, o.fechada_em, o.motivo_perda,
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
              WHERE o.produto_id=l.produto_id
                AND ((l.cliente_id_global IS NOT NULL AND o.cliente_id_global=l.cliente_id_global)
                  OR o.origem_oportunidade='lead:'||l.lead_id::text)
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
           coalesce(cl.nome_preferencial, o.titulo, 'Cliente') AS customer_name,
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
NOTIFY pgrst, 'reload schema';
