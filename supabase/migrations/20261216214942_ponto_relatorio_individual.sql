-- Permite que o colaborador extraia exclusivamente seu próprio relatório.
BEGIN;
CREATE OR REPLACE FUNCTION ponto.detalhe_equipe(p_empresa uuid,p_usuario uuid,p_inicio date,p_fim date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF p_fim<p_inicio OR p_fim-p_inicio>93 THEN RAISE EXCEPTION 'invalid_period'; END IF;
 IF NOT ((p_usuario=(select auth.uid()) AND ponto.pode_acessar(p_empresa,false)) OR ponto.pode_acessar(p_empresa,true)) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='ponto_forbidden'; END IF;
 IF NOT EXISTS(SELECT 1 FROM ponto.vinculos WHERE empresa_id=p_empresa AND usuario_id=p_usuario AND ativo) THEN RAISE EXCEPTION 'employee_not_found'; END IF;
 RETURN jsonb_build_object('marcacoes',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',m.marcacao_id,'tipo',m.tipo,'registrado_em',m.registrado_em,'protocolo',m.marcacao_id,'evidencia',jsonb_build_object('localizacao',e.estado_localizacao,'latitude',e.latitude,'longitude',e.longitude,'precisao_metros',e.precisao_metros,'foto',e.estado_foto,'foto_caminho',e.foto_caminho),'ocorrencias',(SELECT coalesce(jsonb_agg(o.tipo),'[]'::jsonb) FROM ponto.ocorrencias o WHERE o.marcacao_id=m.marcacao_id)) ORDER BY m.registrado_em DESC),'[]'::jsonb) FROM ponto.marcacoes m JOIN ponto.evidencias_marcacao e ON e.marcacao_id=m.marcacao_id WHERE m.empresa_id=p_empresa AND m.usuario_id=p_usuario AND (m.registrado_em AT TIME ZONE 'America/Sao_Paulo')::date BETWEEN p_inicio AND p_fim),'ajustes',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',s.solicitacao_id,'marcacao_id',s.marcacao_id,'motivo',s.motivo,'estado',s.estado,'criada_em',s.criada_em,'observacao',s.observacao_decisao) ORDER BY s.criada_em DESC),'[]'::jsonb) FROM ponto.solicitacoes_ajuste s WHERE s.empresa_id=p_empresa AND s.usuario_id=p_usuario),'banco_horas',ponto.extrato_banco_horas(p_empresa,p_usuario,p_inicio,p_fim));
END; $$;
REVOKE ALL ON FUNCTION ponto.detalhe_equipe(uuid,uuid,date,date) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION ponto.detalhe_equipe(uuid,uuid,date,date) TO authenticated;
COMMIT;

