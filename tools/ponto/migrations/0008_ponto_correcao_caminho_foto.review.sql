-- Corrige a comparação do caminho: igualdade é mais segura que expressão regular.
BEGIN;
CREATE OR REPLACE FUNCTION ponto.registrar_marcacao(p_empresa uuid,p_tipo ponto.tipo_marcacao,p_command_id uuid,p_estado_localizacao ponto.estado_evidencia,p_latitude numeric DEFAULT NULL,p_longitude numeric DEFAULT NULL,p_precisao_metros numeric DEFAULT NULL,p_estado_foto ponto.estado_evidencia DEFAULT 'nao_aplicavel',p_foto_caminho text DEFAULT NULL)
RETURNS ponto.marcacoes LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE existente ponto.marcacoes; criada ponto.marcacoes; v_payload jsonb; v_precisao_maxima numeric; v_tem_locais boolean; v_local_autorizado boolean; v_storage_name text; v_caminho_esperado text;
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
 INSERT INTO ponto.marcacoes(usuario_id,empresa_id,tipo,command_id,command_payload) VALUES((select auth.uid()),p_empresa,p_tipo,p_command_id,v_payload) RETURNING * INTO criada;
 INSERT INTO ponto.evidencias_marcacao(marcacao_id,estado_localizacao,latitude,longitude,precisao_metros,estado_foto,foto_caminho) VALUES(criada.marcacao_id,p_estado_localizacao,p_latitude,p_longitude,p_precisao_metros,p_estado_foto,p_foto_caminho);
 IF p_estado_localizacao<>'coletada' THEN INSERT INTO ponto.ocorrencias(marcacao_id,tipo) VALUES(criada.marcacao_id,'localizacao_indisponivel'); END IF;
 IF p_estado_foto IN('indisponivel','negada') THEN INSERT INTO ponto.ocorrencias(marcacao_id,tipo) VALUES(criada.marcacao_id,'foto_indisponivel'); END IF;
 IF p_estado_localizacao='coletada' THEN SELECT precisao_maxima_metros INTO v_precisao_maxima FROM ponto.configuracoes_empresa WHERE empresa_id=p_empresa; v_precisao_maxima:=coalesce(v_precisao_maxima,150); IF p_precisao_metros>v_precisao_maxima THEN INSERT INTO ponto.ocorrencias(marcacao_id,tipo) VALUES(criada.marcacao_id,'localizacao_imprecisa'); END IF; SELECT EXISTS(SELECT 1 FROM ponto.locais_autorizados l WHERE l.empresa_id=p_empresa AND l.ativo) INTO v_tem_locais; IF v_tem_locais THEN SELECT EXISTS(SELECT 1 FROM ponto.locais_autorizados l WHERE l.empresa_id=p_empresa AND l.ativo AND 6371000*acos(least(1::numeric,greatest(-1::numeric,cos(radians(p_latitude))*cos(radians(l.latitude))*cos(radians(l.longitude)-radians(p_longitude))+sin(radians(p_latitude))*sin(radians(l.latitude)))))<=l.raio_metros+p_precisao_metros) INTO v_local_autorizado; IF NOT v_local_autorizado THEN INSERT INTO ponto.ocorrencias(marcacao_id,tipo) VALUES(criada.marcacao_id,'local_nao_autorizado'); END IF; END IF; END IF;
 INSERT INTO ponto.auditoria(empresa_id,ator_id,evento,recurso,recurso_id,dados) VALUES(p_empresa,(select auth.uid()),'marcacao_registrada','marcacoes',criada.marcacao_id,jsonb_build_object('tipo',p_tipo,'command_id',p_command_id)); RETURN criada;
EXCEPTION WHEN unique_violation THEN SELECT * INTO existente FROM ponto.marcacoes WHERE usuario_id=(select auth.uid()) AND empresa_id=p_empresa AND command_id=p_command_id; IF existente.command_payload IS DISTINCT FROM v_payload THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='ponto_command_conflict'; END IF; RETURN existente;
END; $$;
REVOKE ALL ON FUNCTION ponto.registrar_marcacao(uuid,ponto.tipo_marcacao,uuid,ponto.estado_evidencia,numeric,numeric,numeric,ponto.estado_evidencia,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION ponto.registrar_marcacao(uuid,ponto.tipo_marcacao,uuid,ponto.estado_evidencia,numeric,numeric,numeric,ponto.estado_evidencia,text) TO authenticated;
COMMIT;

