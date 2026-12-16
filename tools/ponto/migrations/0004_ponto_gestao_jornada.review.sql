-- PONTO PILOTO — gestão de jornada, ajustes e validação da evidência privada.
BEGIN;

ALTER TABLE ponto.solicitacoes_ajuste ADD COLUMN observacao_decisao text CHECK (observacao_decisao IS NULL OR length(observacao_decisao) <= 1000);
CREATE INDEX solicitacoes_ajuste_empresa_estado ON ponto.solicitacoes_ajuste(empresa_id, estado, criada_em DESC);
CREATE INDEX escalas_usuario_empresa_vigencia ON ponto.escalas(usuario_id, empresa_id, vigente_de DESC);
CREATE INDEX banco_horas_usuario_empresa_data ON ponto.lancamentos_banco_horas(usuario_id, empresa_id, data_referencia DESC);

CREATE POLICY solicitacoes_ajuste_leitura ON ponto.solicitacoes_ajuste FOR SELECT TO authenticated
  USING (usuario_id=(select auth.uid()) OR ponto.pode_acessar(empresa_id,true));
CREATE POLICY escalas_leitura ON ponto.escalas FOR SELECT TO authenticated
  USING (usuario_id=(select auth.uid()) OR ponto.pode_acessar(empresa_id,true));
CREATE POLICY banco_horas_leitura ON ponto.lancamentos_banco_horas FOR SELECT TO authenticated
  USING (usuario_id=(select auth.uid()) OR ponto.pode_acessar(empresa_id,true));
GRANT SELECT ON ponto.solicitacoes_ajuste,ponto.escalas,ponto.lancamentos_banco_horas TO authenticated;

-- A evidência só é aceita se o objeto privado tiver sido enviado pela própria sessão.
CREATE OR REPLACE FUNCTION ponto.registrar_marcacao(
  p_empresa uuid, p_tipo ponto.tipo_marcacao, p_command_id uuid,
  p_estado_localizacao ponto.estado_evidencia, p_latitude numeric DEFAULT NULL, p_longitude numeric DEFAULT NULL, p_precisao_metros numeric DEFAULT NULL,
  p_estado_foto ponto.estado_evidencia DEFAULT 'nao_aplicavel', p_foto_caminho text DEFAULT NULL
) RETURNS ponto.marcacoes LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE existente ponto.marcacoes; criada ponto.marcacoes; v_payload jsonb; v_precisao_maxima numeric; v_tem_locais boolean; v_local_autorizado boolean; v_storage_name text;
BEGIN
  IF NOT ponto.pode_acessar(p_empresa, false) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='ponto_forbidden'; END IF;
  IF p_estado_localizacao='nao_aplicavel' THEN RAISE EXCEPTION 'invalid_location_state'; END IF;
  IF (p_tipo IN ('entrada','saida') AND p_estado_foto='nao_aplicavel') OR (p_tipo IN ('pausa','retorno') AND p_estado_foto<>'nao_aplicavel') THEN RAISE EXCEPTION 'invalid_photo_state'; END IF;
  IF (p_estado_foto='coletada')<>(p_foto_caminho IS NOT NULL) OR (p_foto_caminho IS NOT NULL AND p_foto_caminho !~ ('^ponto-evidencias/'||auth.uid()::text||'/'||p_empresa::text||'/'||p_command_id::text||'\\.jpg$')) THEN RAISE EXCEPTION 'invalid_photo_path'; END IF;
  IF (p_estado_localizacao='coletada')<>(p_latitude IS NOT NULL AND p_longitude IS NOT NULL AND p_precisao_metros IS NOT NULL) THEN RAISE EXCEPTION 'invalid_location_state'; END IF;
  IF p_estado_foto='coletada' THEN
    v_storage_name:=substring(p_foto_caminho from '^ponto-evidencias/(.*)$');
    IF NOT EXISTS(SELECT 1 FROM storage.objects o WHERE o.bucket_id='ponto-evidencias' AND o.name=v_storage_name AND o.owner=(select auth.uid())) THEN RAISE EXCEPTION 'photo_object_not_found'; END IF;
  END IF;
  v_payload:=jsonb_build_object('tipo',p_tipo,'localizacao',jsonb_build_object('estado',p_estado_localizacao,'latitude',p_latitude,'longitude',p_longitude,'precisao_metros',p_precisao_metros),'foto',jsonb_build_object('estado',p_estado_foto,'caminho',p_foto_caminho));
  SELECT * INTO existente FROM ponto.marcacoes WHERE usuario_id=(select auth.uid()) AND empresa_id=p_empresa AND command_id=p_command_id;
  IF FOUND THEN IF existente.command_payload IS DISTINCT FROM v_payload THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='ponto_command_conflict'; END IF; RETURN existente; END IF;
  INSERT INTO ponto.marcacoes(usuario_id,empresa_id,tipo,command_id,command_payload) VALUES((select auth.uid()),p_empresa,p_tipo,p_command_id,v_payload) RETURNING * INTO criada;
  INSERT INTO ponto.evidencias_marcacao(marcacao_id,estado_localizacao,latitude,longitude,precisao_metros,estado_foto,foto_caminho) VALUES(criada.marcacao_id,p_estado_localizacao,p_latitude,p_longitude,p_precisao_metros,p_estado_foto,p_foto_caminho);
  IF p_estado_localizacao<>'coletada' THEN INSERT INTO ponto.ocorrencias(marcacao_id,tipo) VALUES(criada.marcacao_id,'localizacao_indisponivel'); END IF;
  IF p_estado_foto IN('indisponivel','negada') THEN INSERT INTO ponto.ocorrencias(marcacao_id,tipo) VALUES(criada.marcacao_id,'foto_indisponivel'); END IF;
  IF p_estado_localizacao='coletada' THEN
    SELECT precisao_maxima_metros INTO v_precisao_maxima FROM ponto.configuracoes_empresa WHERE empresa_id=p_empresa; v_precisao_maxima:=coalesce(v_precisao_maxima,150);
    IF p_precisao_metros>v_precisao_maxima THEN INSERT INTO ponto.ocorrencias(marcacao_id,tipo) VALUES(criada.marcacao_id,'localizacao_imprecisa'); END IF;
    SELECT EXISTS(SELECT 1 FROM ponto.locais_autorizados l WHERE l.empresa_id=p_empresa AND l.ativo) INTO v_tem_locais;
    IF v_tem_locais THEN
      SELECT EXISTS(SELECT 1 FROM ponto.locais_autorizados l WHERE l.empresa_id=p_empresa AND l.ativo AND 6371000*acos(least(1::numeric,greatest(-1::numeric,cos(radians(p_latitude))*cos(radians(l.latitude))*cos(radians(l.longitude)-radians(p_longitude))+sin(radians(p_latitude))*sin(radians(l.latitude)))))<=l.raio_metros+p_precisao_metros) INTO v_local_autorizado;
      IF NOT v_local_autorizado THEN INSERT INTO ponto.ocorrencias(marcacao_id,tipo) VALUES(criada.marcacao_id,'local_nao_autorizado'); END IF;
    END IF;
  END IF;
  INSERT INTO ponto.auditoria(empresa_id,ator_id,evento,recurso,recurso_id,dados) VALUES(p_empresa,(select auth.uid()),'marcacao_registrada','marcacoes',criada.marcacao_id,jsonb_build_object('tipo',p_tipo,'command_id',p_command_id));
  RETURN criada;
EXCEPTION WHEN unique_violation THEN
  SELECT * INTO existente FROM ponto.marcacoes WHERE usuario_id=(select auth.uid()) AND empresa_id=p_empresa AND command_id=p_command_id;
  IF existente.command_payload IS DISTINCT FROM v_payload THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='ponto_command_conflict'; END IF; RETURN existente;
END; $$;

CREATE FUNCTION ponto.solicitar_ajuste(p_empresa uuid,p_marcacao uuid,p_motivo text) RETURNS ponto.solicitacoes_ajuste LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE criada ponto.solicitacoes_ajuste;
BEGIN
 IF NOT ponto.pode_acessar(p_empresa,false) OR NOT EXISTS(SELECT 1 FROM ponto.marcacoes WHERE marcacao_id=p_marcacao AND empresa_id=p_empresa AND usuario_id=(select auth.uid())) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='ponto_forbidden'; END IF;
 INSERT INTO ponto.solicitacoes_ajuste(marcacao_id,usuario_id,empresa_id,motivo) VALUES(p_marcacao,(select auth.uid()),p_empresa,p_motivo) RETURNING * INTO criada;
 INSERT INTO ponto.auditoria(empresa_id,ator_id,evento,recurso,recurso_id,dados) VALUES(p_empresa,(select auth.uid()),'ajuste_solicitado','solicitacoes_ajuste',criada.solicitacao_id,jsonb_build_object('marcacao_id',p_marcacao));
 RETURN criada;
END; $$;

CREATE FUNCTION ponto.decidir_ajuste(p_solicitacao uuid,p_aprovar boolean,p_observacao text DEFAULT NULL) RETURNS ponto.solicitacoes_ajuste LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE atual ponto.solicitacoes_ajuste;
BEGIN
 SELECT * INTO atual FROM ponto.solicitacoes_ajuste WHERE solicitacao_id=p_solicitacao FOR UPDATE;
 IF NOT FOUND OR NOT ponto.pode_acessar(atual.empresa_id,true) OR atual.usuario_id=(select auth.uid()) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='ponto_forbidden'; END IF;
 IF atual.estado<>'pendente' THEN RAISE EXCEPTION 'adjustment_already_decided'; END IF;
 UPDATE ponto.solicitacoes_ajuste SET estado=CASE WHEN p_aprovar THEN 'aprovada' ELSE 'recusada' END,decidida_por=(select auth.uid()),decidida_em=clock_timestamp(),observacao_decisao=p_observacao WHERE solicitacao_id=p_solicitacao RETURNING * INTO atual;
 INSERT INTO ponto.auditoria(empresa_id,ator_id,evento,recurso,recurso_id,dados) VALUES(atual.empresa_id,(select auth.uid()),'ajuste_decidido','solicitacoes_ajuste',atual.solicitacao_id,jsonb_build_object('estado',atual.estado));
 RETURN atual;
END; $$;

CREATE FUNCTION ponto.calcular_jornada(p_empresa uuid,p_usuario uuid,p_data date) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE m record; v_inicio timestamptz; v_total integer:=0; v_esperado integer; v_escala uuid; v_agora timestamptz:=clock_timestamp();
BEGIN
 IF NOT (p_usuario=(select auth.uid()) AND ponto.pode_acessar(p_empresa,false)) AND NOT ponto.pode_acessar(p_empresa,true) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='ponto_forbidden'; END IF;
 SELECT escala_id,carga_diaria_minutos INTO v_escala,v_esperado FROM ponto.escalas WHERE usuario_id=p_usuario AND empresa_id=p_empresa AND vigente_de<=p_data AND (vigente_ate IS NULL OR vigente_ate>=p_data) AND extract(isodow FROM p_data)=ANY(dias_semana) ORDER BY vigente_de DESC LIMIT 1;
 FOR m IN SELECT tipo,registrado_em FROM ponto.marcacoes WHERE usuario_id=p_usuario AND empresa_id=p_empresa AND (registrado_em AT TIME ZONE 'America/Sao_Paulo')::date=p_data ORDER BY registrado_em LOOP
   IF m.tipo IN('entrada','retorno') THEN v_inicio:=m.registrado_em; ELSIF m.tipo IN('pausa','saida') AND v_inicio IS NOT NULL THEN v_total:=v_total+greatest(0,extract(epoch FROM (m.registrado_em-v_inicio))/60)::integer; v_inicio:=NULL; END IF;
 END LOOP;
 IF v_inicio IS NOT NULL AND p_data=(v_agora AT TIME ZONE 'America/Sao_Paulo')::date THEN v_total:=v_total+greatest(0,extract(epoch FROM (v_agora-v_inicio))/60)::integer; END IF;
 RETURN jsonb_build_object('data',p_data,'minutos_trabalhados',v_total,'minutos_previstos',v_esperado,'saldo_minutos',CASE WHEN v_esperado IS NULL THEN NULL ELSE v_total-v_esperado END,'escala_id',v_escala,'provisorio',v_inicio IS NOT NULL);
END; $$;

CREATE FUNCTION ponto.extrato_banco_horas(p_empresa uuid,p_usuario uuid,p_inicio date,p_fim date) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE v_total integer:=0; r record; v_dia jsonb; v_dias jsonb:='[]'::jsonb;
BEGIN
 IF p_fim<p_inicio OR p_fim-p_inicio>366 THEN RAISE EXCEPTION 'invalid_period'; END IF;
 IF NOT (p_usuario=(select auth.uid()) AND ponto.pode_acessar(p_empresa,false)) AND NOT ponto.pode_acessar(p_empresa,true) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='ponto_forbidden'; END IF;
 FOR r IN SELECT d::date dia FROM generate_series(p_inicio,p_fim,interval '1 day') d LOOP v_dia:=ponto.calcular_jornada(p_empresa,p_usuario,r.dia); v_total:=v_total+coalesce((v_dia->>'saldo_minutos')::integer,0); v_dias:=v_dias||jsonb_build_array(v_dia); END LOOP;
 SELECT v_total+coalesce(sum(minutos),0) INTO v_total FROM ponto.lancamentos_banco_horas WHERE empresa_id=p_empresa AND usuario_id=p_usuario AND data_referencia BETWEEN p_inicio AND p_fim;
 RETURN jsonb_build_object('inicio',p_inicio,'fim',p_fim,'saldo_minutos',v_total,'dias',v_dias);
END; $$;

REVOKE ALL ON FUNCTION ponto.solicitar_ajuste(uuid,uuid,text),ponto.decidir_ajuste(uuid,boolean,text),ponto.calcular_jornada(uuid,uuid,date),ponto.extrato_banco_horas(uuid,uuid,date,date) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION ponto.solicitar_ajuste(uuid,uuid,text),ponto.decidir_ajuste(uuid,boolean,text),ponto.calcular_jornada(uuid,uuid,date),ponto.extrato_banco_horas(uuid,uuid,date,date) TO authenticated;
COMMIT;

