-- PONTO PILOTO — dados mínimos para os dois painéis reais do Portal.
BEGIN;

CREATE OR REPLACE FUNCTION ponto.meu_ponto(p_empresa uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_hoje date:=(now() AT TIME ZONE 'America/Sao_Paulo')::date; v_usuario uuid:=(select auth.uid());
BEGIN
 IF NOT ponto.pode_acessar(p_empresa,false) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='ponto_forbidden'; END IF;
 RETURN jsonb_build_object(
  'estado',ponto.estado_atual(p_empresa),
  'gestao',ponto.pode_acessar(p_empresa,true),
  'jornada',ponto.calcular_jornada(p_empresa,v_usuario,v_hoje),
  'banco_horas',ponto.extrato_banco_horas(p_empresa,v_usuario,date_trunc('month',v_hoje)::date,v_hoje),
  'marcacoes',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',m.marcacao_id,'tipo',m.tipo,'registrado_em',m.registrado_em,'protocolo',m.marcacao_id,'evidencia',jsonb_build_object('localizacao',e.estado_localizacao,'foto',e.estado_foto),'ocorrencias',(SELECT coalesce(jsonb_agg(o.tipo),'[]'::jsonb) FROM ponto.ocorrencias o WHERE o.marcacao_id=m.marcacao_id)) ORDER BY m.registrado_em),'[]'::jsonb) FROM ponto.marcacoes m JOIN ponto.evidencias_marcacao e ON e.marcacao_id=m.marcacao_id WHERE m.usuario_id=v_usuario AND m.empresa_id=p_empresa AND (m.registrado_em AT TIME ZONE 'America/Sao_Paulo')::date=v_hoje),
  'historico',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',m.marcacao_id,'tipo',m.tipo,'registrado_em',m.registrado_em,'protocolo',m.marcacao_id) ORDER BY m.registrado_em DESC),'[]'::jsonb) FROM (SELECT * FROM ponto.marcacoes WHERE usuario_id=v_usuario AND empresa_id=p_empresa ORDER BY registrado_em DESC LIMIT 60) m),
  'ajustes',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',s.solicitacao_id,'marcacao_id',s.marcacao_id,'motivo',s.motivo,'estado',s.estado,'criada_em',s.criada_em,'observacao',s.observacao_decisao) ORDER BY s.criada_em DESC),'[]'::jsonb) FROM ponto.solicitacoes_ajuste s WHERE s.usuario_id=v_usuario AND s.empresa_id=p_empresa)
 );
END; $$;

CREATE FUNCTION ponto.painel_equipe(p_empresa uuid,p_data date DEFAULT (now() AT TIME ZONE 'America/Sao_Paulo')::date)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT CASE WHEN NOT ponto.pode_acessar(p_empresa,true) THEN NULL ELSE jsonb_build_object(
  'data',p_data,
  'colaboradores',coalesce((SELECT jsonb_agg(jsonb_build_object('usuario_id',v.usuario_id,'estado',coalesce((SELECT CASE m.tipo WHEN 'entrada' THEN 'em_jornada' WHEN 'retorno' THEN 'em_jornada' WHEN 'pausa' THEN 'em_intervalo' ELSE 'fora_da_jornada' END FROM ponto.marcacoes m WHERE m.usuario_id=v.usuario_id AND m.empresa_id=p_empresa ORDER BY m.registrado_em DESC LIMIT 1),'fora_da_jornada'),'marcacoes_no_dia',(SELECT count(*) FROM ponto.marcacoes m WHERE m.usuario_id=v.usuario_id AND m.empresa_id=p_empresa AND (m.registrado_em AT TIME ZONE 'America/Sao_Paulo')::date=p_data),'jornada',ponto.calcular_jornada(p_empresa,v.usuario_id,p_data)) ORDER BY v.usuario_id) FROM ponto.vinculos v WHERE v.empresa_id=p_empresa AND v.ativo),'[]'::jsonb),
  'pendencias',(SELECT count(*) FROM ponto.solicitacoes_ajuste s WHERE s.empresa_id=p_empresa AND s.estado='pendente')
 ) END;
$$;

CREATE FUNCTION ponto.detalhe_equipe(p_empresa uuid,p_usuario uuid,p_inicio date,p_fim date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF p_fim<p_inicio OR p_fim-p_inicio>93 THEN RAISE EXCEPTION 'invalid_period'; END IF;
 IF NOT ponto.pode_acessar(p_empresa,true) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='ponto_forbidden'; END IF;
 IF NOT EXISTS(SELECT 1 FROM ponto.vinculos WHERE empresa_id=p_empresa AND usuario_id=p_usuario AND ativo) THEN RAISE EXCEPTION 'employee_not_found'; END IF;
 RETURN jsonb_build_object('marcacoes',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',m.marcacao_id,'tipo',m.tipo,'registrado_em',m.registrado_em,'protocolo',m.marcacao_id,'evidencia',jsonb_build_object('localizacao',e.estado_localizacao,'latitude',e.latitude,'longitude',e.longitude,'precisao_metros',e.precisao_metros,'foto',e.estado_foto,'foto_caminho',e.foto_caminho),'ocorrencias',(SELECT coalesce(jsonb_agg(o.tipo),'[]'::jsonb) FROM ponto.ocorrencias o WHERE o.marcacao_id=m.marcacao_id)) ORDER BY m.registrado_em DESC),'[]'::jsonb) FROM ponto.marcacoes m JOIN ponto.evidencias_marcacao e ON e.marcacao_id=m.marcacao_id WHERE m.empresa_id=p_empresa AND m.usuario_id=p_usuario AND (m.registrado_em AT TIME ZONE 'America/Sao_Paulo')::date BETWEEN p_inicio AND p_fim),'ajustes',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',s.solicitacao_id,'marcacao_id',s.marcacao_id,'motivo',s.motivo,'estado',s.estado,'criada_em',s.criada_em,'observacao',s.observacao_decisao) ORDER BY s.criada_em DESC),'[]'::jsonb) FROM ponto.solicitacoes_ajuste s WHERE s.empresa_id=p_empresa AND s.usuario_id=p_usuario),'banco_horas',ponto.extrato_banco_horas(p_empresa,p_usuario,p_inicio,p_fim));
END; $$;

REVOKE ALL ON FUNCTION ponto.meu_ponto(uuid),ponto.painel_equipe(uuid,date),ponto.detalhe_equipe(uuid,uuid,date,date) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION ponto.meu_ponto(uuid),ponto.painel_equipe(uuid,date),ponto.detalhe_equipe(uuid,uuid,date,date) TO authenticated;
COMMIT;

