-- PONTO PILOTO BÁSICO: sequência atômica, nomes do Portal e isolamento de Storage.
BEGIN;

DROP POLICY IF EXISTS ponto_evidencia_leitura ON storage.objects;
DROP POLICY IF EXISTS ponto_evidencia_upload ON storage.objects;
CREATE POLICY ponto_evidencia_upload ON storage.objects FOR INSERT TO authenticated
WITH CHECK (
  bucket_id='ponto-evidencias'
  AND (storage.foldername(name))[1]=(select auth.uid()::text)
  AND EXISTS(SELECT 1 FROM ponto.vinculos v WHERE v.usuario_id=(select auth.uid()) AND v.ativo AND v.empresa_id::text=(storage.foldername(name))[2])
);
CREATE POLICY ponto_evidencia_leitura ON storage.objects FOR SELECT TO authenticated
USING (
  bucket_id='ponto-evidencias' AND (
    (storage.foldername(name))[1]=(select auth.uid()::text)
    OR EXISTS(
      SELECT 1 FROM ponto.marcacoes m
      WHERE m.usuario_id::text=(storage.foldername(name))[1]
        AND m.empresa_id::text=(storage.foldername(name))[2]
        AND ponto.pode_acessar(m.empresa_id,true)
    )
  )
);

CREATE OR REPLACE FUNCTION ponto.registrar_marcacao(p_empresa uuid,p_tipo ponto.tipo_marcacao,p_command_id uuid,p_estado_localizacao ponto.estado_evidencia,p_latitude numeric DEFAULT NULL,p_longitude numeric DEFAULT NULL,p_precisao_metros numeric DEFAULT NULL,p_estado_foto ponto.estado_evidencia DEFAULT 'nao_aplicavel',p_foto_caminho text DEFAULT NULL)
RETURNS ponto.marcacoes LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE existente ponto.marcacoes; criada ponto.marcacoes; v_payload jsonb; v_precisao_maxima numeric; v_tem_locais boolean; v_local_autorizado boolean; v_storage_name text; v_caminho_esperado text; v_ultimo ponto.tipo_marcacao;
BEGIN
 IF NOT ponto.pode_acessar(p_empresa,false) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='ponto_forbidden'; END IF;
 IF p_estado_localizacao='nao_aplicavel' THEN RAISE EXCEPTION 'invalid_location_state'; END IF;
 IF (p_tipo IN('entrada','saida') AND p_estado_foto='nao_aplicavel') OR (p_tipo IN('pausa','retorno') AND p_estado_foto<>'nao_aplicavel') THEN RAISE EXCEPTION 'invalid_photo_state'; END IF;
 v_caminho_esperado:='ponto-evidencias/'||(select auth.uid())::text||'/'||p_empresa::text||'/'||p_command_id::text||'.jpg';
 IF (p_estado_foto='coletada')<>(p_foto_caminho IS NOT NULL) OR (p_foto_caminho IS NOT NULL AND p_foto_caminho<>v_caminho_esperado) THEN RAISE EXCEPTION 'invalid_photo_path'; END IF;
 IF (p_estado_localizacao='coletada')<>(p_latitude IS NOT NULL AND p_longitude IS NOT NULL AND p_precisao_metros IS NOT NULL) THEN RAISE EXCEPTION 'invalid_location_state'; END IF;
 IF p_estado_foto='coletada' THEN v_storage_name:=substring(p_foto_caminho from '^ponto-evidencias/(.*)$'); IF NOT EXISTS(SELECT 1 FROM storage.objects o WHERE o.bucket_id='ponto-evidencias' AND o.name=v_storage_name AND o.owner=(select auth.uid())) THEN RAISE EXCEPTION 'photo_object_not_found'; END IF; END IF;
 v_payload:=jsonb_build_object('tipo',p_tipo,'localizacao',jsonb_build_object('estado',p_estado_localizacao,'latitude',p_latitude,'longitude',p_longitude,'precisao_metros',p_precisao_metros),'foto',jsonb_build_object('estado',p_estado_foto,'caminho',p_foto_caminho));
 SELECT * INTO existente FROM ponto.marcacoes WHERE usuario_id=(select auth.uid()) AND empresa_id=p_empresa AND command_id=p_command_id;
 IF FOUND THEN IF existente.command_payload IS DISTINCT FROM v_payload THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='ponto_command_conflict'; END IF; RETURN existente; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('ponto:'||(select auth.uid())::text||':'||p_empresa::text,0));
 SELECT * INTO existente FROM ponto.marcacoes WHERE usuario_id=(select auth.uid()) AND empresa_id=p_empresa AND command_id=p_command_id;
 IF FOUND THEN IF existente.command_payload IS DISTINCT FROM v_payload THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='ponto_command_conflict'; END IF; RETURN existente; END IF;
 SELECT tipo INTO v_ultimo FROM ponto.marcacoes WHERE usuario_id=(select auth.uid()) AND empresa_id=p_empresa ORDER BY registrado_em DESC LIMIT 1;
 IF (v_ultimo IS NULL AND p_tipo<>'entrada') OR (v_ultimo='pausa' AND p_tipo<>'retorno') OR (v_ultimo IN('entrada','retorno') AND p_tipo NOT IN('pausa','saida')) OR (v_ultimo='saida' AND p_tipo<>'entrada') THEN RAISE EXCEPTION 'invalid_mark_sequence'; END IF;
 INSERT INTO ponto.marcacoes(usuario_id,empresa_id,tipo,command_id,command_payload) VALUES((select auth.uid()),p_empresa,p_tipo,p_command_id,v_payload) RETURNING * INTO criada;
 INSERT INTO ponto.evidencias_marcacao(marcacao_id,estado_localizacao,latitude,longitude,precisao_metros,estado_foto,foto_caminho) VALUES(criada.marcacao_id,p_estado_localizacao,p_latitude,p_longitude,p_precisao_metros,p_estado_foto,p_foto_caminho);
 IF p_estado_localizacao<>'coletada' THEN INSERT INTO ponto.ocorrencias(marcacao_id,tipo) VALUES(criada.marcacao_id,'localizacao_indisponivel'); END IF;
 IF p_estado_foto IN('indisponivel','negada') THEN INSERT INTO ponto.ocorrencias(marcacao_id,tipo) VALUES(criada.marcacao_id,'foto_indisponivel'); END IF;
 IF p_estado_localizacao='coletada' THEN SELECT precisao_maxima_metros INTO v_precisao_maxima FROM ponto.configuracoes_empresa WHERE empresa_id=p_empresa; v_precisao_maxima:=coalesce(v_precisao_maxima,150); IF p_precisao_metros>v_precisao_maxima THEN INSERT INTO ponto.ocorrencias(marcacao_id,tipo) VALUES(criada.marcacao_id,'localizacao_imprecisa'); END IF; SELECT EXISTS(SELECT 1 FROM ponto.locais_autorizados l WHERE l.empresa_id=p_empresa AND l.ativo) INTO v_tem_locais; IF v_tem_locais THEN SELECT EXISTS(SELECT 1 FROM ponto.locais_autorizados l WHERE l.empresa_id=p_empresa AND l.ativo AND 6371000*acos(least(1::numeric,greatest(-1::numeric,cos(radians(p_latitude))*cos(radians(l.latitude))*cos(radians(l.longitude)-radians(p_longitude))+sin(radians(p_latitude))*sin(radians(l.latitude)))))<=l.raio_metros+p_precisao_metros) INTO v_local_autorizado; IF NOT v_local_autorizado THEN INSERT INTO ponto.ocorrencias(marcacao_id,tipo) VALUES(criada.marcacao_id,'local_nao_autorizado'); END IF; END IF; END IF;
 INSERT INTO ponto.auditoria(empresa_id,ator_id,evento,recurso,recurso_id,dados) VALUES(p_empresa,(select auth.uid()),'marcacao_registrada','marcacoes',criada.marcacao_id,jsonb_build_object('tipo',p_tipo,'command_id',p_command_id)); RETURN criada;
END; $$;

CREATE OR REPLACE FUNCTION ponto.meu_ponto(p_empresa uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_hoje date:=(now() AT TIME ZONE 'America/Sao_Paulo')::date; v_usuario uuid:=(select auth.uid()); v_ultimo ponto.tipo_marcacao;
BEGIN
 IF NOT ponto.pode_acessar(p_empresa,false) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='ponto_forbidden'; END IF;
 SELECT tipo INTO v_ultimo FROM ponto.marcacoes WHERE usuario_id=v_usuario AND empresa_id=p_empresa ORDER BY registrado_em DESC LIMIT 1;
 RETURN jsonb_build_object('estado',ponto.estado_atual(p_empresa),'gestao',ponto.pode_acessar(p_empresa,true),'opcoes',CASE WHEN v_ultimo IS NULL OR v_ultimo='saida' THEN jsonb_build_array('entrada') WHEN v_ultimo='pausa' THEN jsonb_build_array('retorno') ELSE jsonb_build_array('pausa','saida') END,'jornada',ponto.calcular_jornada(p_empresa,v_usuario,v_hoje),'marcacoes',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',m.marcacao_id,'tipo',m.tipo,'registrado_em',m.registrado_em,'protocolo',m.marcacao_id,'evidencia',jsonb_build_object('localizacao',e.estado_localizacao,'foto',e.estado_foto),'ocorrencias',(SELECT coalesce(jsonb_agg(o.tipo),'[]'::jsonb) FROM ponto.ocorrencias o WHERE o.marcacao_id=m.marcacao_id)) ORDER BY m.registrado_em),'[]'::jsonb) FROM ponto.marcacoes m JOIN ponto.evidencias_marcacao e ON e.marcacao_id=m.marcacao_id WHERE m.usuario_id=v_usuario AND m.empresa_id=p_empresa AND (m.registrado_em AT TIME ZONE 'America/Sao_Paulo')::date=v_hoje),'historico',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',m.marcacao_id,'tipo',m.tipo,'registrado_em',m.registrado_em,'protocolo',m.marcacao_id) ORDER BY m.registrado_em DESC),'[]'::jsonb) FROM (SELECT * FROM ponto.marcacoes WHERE usuario_id=v_usuario AND empresa_id=p_empresa ORDER BY registrado_em DESC LIMIT 60) m));
END; $$;

CREATE OR REPLACE FUNCTION ponto.painel_equipe(p_empresa uuid,p_data date DEFAULT (now() AT TIME ZONE 'America/Sao_Paulo')::date)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT CASE WHEN NOT ponto.pode_acessar(p_empresa,true) THEN NULL ELSE jsonb_build_object('data',p_data,'colaboradores',coalesce((SELECT jsonb_agg(jsonb_build_object('usuario_id',v.usuario_id,'nome',coalesce(nullif(btrim(u.nome),''),'Colaborador sem nome'),'estado',coalesce((SELECT CASE m.tipo WHEN 'entrada' THEN 'em_jornada' WHEN 'retorno' THEN 'em_jornada' WHEN 'pausa' THEN 'em_intervalo' ELSE 'fora_da_jornada' END FROM ponto.marcacoes m WHERE m.usuario_id=v.usuario_id AND m.empresa_id=p_empresa ORDER BY m.registrado_em DESC LIMIT 1),'fora_da_jornada'),'marcacoes_no_dia',(SELECT count(*) FROM ponto.marcacoes m WHERE m.usuario_id=v.usuario_id AND m.empresa_id=p_empresa AND (m.registrado_em AT TIME ZONE 'America/Sao_Paulo')::date=p_data),'jornada',ponto.calcular_jornada(p_empresa,v.usuario_id,p_data)) ORDER BY coalesce(nullif(btrim(u.nome),''),'Colaborador sem nome')) FROM ponto.vinculos v JOIN auth.users a ON a.id=v.usuario_id LEFT JOIN erp.portal_usuarios u ON lower(u.email)=lower(a.email) AND u.ativo=1 WHERE v.empresa_id=p_empresa AND v.ativo),'[]'::jsonb)) END;
$$;

CREATE OR REPLACE FUNCTION ponto.detalhe_equipe(p_empresa uuid,p_usuario uuid,p_inicio date,p_fim date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE v_nome text;
BEGIN
 IF p_fim<p_inicio OR p_fim-p_inicio>93 THEN RAISE EXCEPTION 'invalid_period'; END IF;
 IF NOT ((p_usuario=(select auth.uid()) AND ponto.pode_acessar(p_empresa,false)) OR ponto.pode_acessar(p_empresa,true)) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='ponto_forbidden'; END IF;
 IF NOT EXISTS(SELECT 1 FROM ponto.vinculos WHERE empresa_id=p_empresa AND usuario_id=p_usuario AND ativo) THEN RAISE EXCEPTION 'employee_not_found'; END IF;
 SELECT coalesce(nullif(btrim(u.nome),''),'Colaborador sem nome') INTO v_nome FROM auth.users a LEFT JOIN erp.portal_usuarios u ON lower(u.email)=lower(a.email) AND u.ativo=1 WHERE a.id=p_usuario;
 RETURN jsonb_build_object('nome',v_nome,'marcacoes',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',m.marcacao_id,'tipo',m.tipo,'registrado_em',m.registrado_em,'protocolo',m.marcacao_id,'evidencia',jsonb_build_object('localizacao',e.estado_localizacao,'latitude',e.latitude,'longitude',e.longitude,'precisao_metros',e.precisao_metros,'foto',e.estado_foto,'foto_caminho',e.foto_caminho),'ocorrencias',(SELECT coalesce(jsonb_agg(o.tipo),'[]'::jsonb) FROM ponto.ocorrencias o WHERE o.marcacao_id=m.marcacao_id)) ORDER BY m.registrado_em DESC),'[]'::jsonb) FROM ponto.marcacoes m JOIN ponto.evidencias_marcacao e ON e.marcacao_id=m.marcacao_id WHERE m.empresa_id=p_empresa AND m.usuario_id=p_usuario AND (m.registrado_em AT TIME ZONE 'America/Sao_Paulo')::date BETWEEN p_inicio AND p_fim));
END; $$;

REVOKE ALL ON FUNCTION ponto.registrar_marcacao(uuid,ponto.tipo_marcacao,uuid,ponto.estado_evidencia,numeric,numeric,numeric,ponto.estado_evidencia,text),ponto.meu_ponto(uuid),ponto.painel_equipe(uuid,date),ponto.detalhe_equipe(uuid,uuid,date,date) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION ponto.registrar_marcacao(uuid,ponto.tipo_marcacao,uuid,ponto.estado_evidencia,numeric,numeric,numeric,ponto.estado_evidencia,text),ponto.meu_ponto(uuid),ponto.painel_equipe(uuid,date),ponto.detalhe_equipe(uuid,uuid,date,date) TO authenticated;
COMMIT;

