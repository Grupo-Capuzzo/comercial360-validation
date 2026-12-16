-- PONTO PILOTO — operações de gestão; nenhuma delas altera marcações originais.
BEGIN;

CREATE FUNCTION ponto.salvar_escala(p_empresa uuid,p_usuario uuid,p_vigente_de date,p_carga_diaria_minutos integer,p_intervalo_minimo_minutos integer,p_tolerancia_minutos integer,p_dias_semana smallint[],p_escala_anterior uuid DEFAULT NULL)
RETURNS ponto.escalas LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE criada ponto.escalas;
BEGIN
 IF NOT ponto.pode_acessar(p_empresa,true) OR NOT EXISTS(SELECT 1 FROM ponto.vinculos WHERE empresa_id=p_empresa AND usuario_id=p_usuario AND ativo) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='ponto_forbidden'; END IF;
 IF p_carga_diaria_minutos NOT BETWEEN 0 AND 1440 OR p_intervalo_minimo_minutos NOT BETWEEN 0 AND 720 OR p_tolerancia_minutos NOT BETWEEN 0 AND 120 OR cardinality(p_dias_semana)=0 OR EXISTS(SELECT 1 FROM unnest(p_dias_semana) d WHERE d NOT BETWEEN 1 AND 7) THEN RAISE EXCEPTION 'invalid_schedule'; END IF;
 IF p_escala_anterior IS NOT NULL THEN UPDATE ponto.escalas SET vigente_ate=p_vigente_de-1 WHERE escala_id=p_escala_anterior AND empresa_id=p_empresa AND usuario_id=p_usuario AND (vigente_ate IS NULL OR vigente_ate>=p_vigente_de); END IF;
 IF EXISTS(SELECT 1 FROM ponto.escalas WHERE empresa_id=p_empresa AND usuario_id=p_usuario AND daterange(vigente_de,coalesce(vigente_ate,'infinity'::date),'[]') @> p_vigente_de) THEN RAISE EXCEPTION 'schedule_overlap'; END IF;
 INSERT INTO ponto.escalas(usuario_id,empresa_id,vigente_de,carga_diaria_minutos,intervalo_minimo_minutos,tolerancia_minutos,dias_semana) VALUES(p_usuario,p_empresa,p_vigente_de,p_carga_diaria_minutos,p_intervalo_minimo_minutos,p_tolerancia_minutos,p_dias_semana) RETURNING * INTO criada;
 INSERT INTO ponto.auditoria(empresa_id,ator_id,evento,recurso,recurso_id,dados) VALUES(p_empresa,(select auth.uid()),'escala_salva','escalas',criada.escala_id,jsonb_build_object('usuario_id',p_usuario,'vigente_de',p_vigente_de));
 RETURN criada;
END; $$;

CREATE FUNCTION ponto.lancar_banco_horas(p_empresa uuid,p_usuario uuid,p_data date,p_minutos integer,p_origem text,p_descricao text)
RETURNS ponto.lancamentos_banco_horas LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE criado ponto.lancamentos_banco_horas;
BEGIN
 IF NOT ponto.pode_acessar(p_empresa,true) OR NOT EXISTS(SELECT 1 FROM ponto.vinculos WHERE empresa_id=p_empresa AND usuario_id=p_usuario AND ativo) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='ponto_forbidden'; END IF;
 IF p_minutos=0 OR abs(p_minutos)>1440 OR p_origem NOT IN('compensacao','credito_manual','debito_manual') OR length(trim(p_descricao))<3 THEN RAISE EXCEPTION 'invalid_bank_entry'; END IF;
 INSERT INTO ponto.lancamentos_banco_horas(usuario_id,empresa_id,data_referencia,minutos,origem,descricao) VALUES(p_usuario,p_empresa,p_data,p_minutos,p_origem,trim(p_descricao)) RETURNING * INTO criado;
 INSERT INTO ponto.auditoria(empresa_id,ator_id,evento,recurso,recurso_id,dados) VALUES(p_empresa,(select auth.uid()),'banco_horas_lancado','lancamentos_banco_horas',criado.lancamento_id,jsonb_build_object('usuario_id',p_usuario,'minutos',p_minutos,'origem',p_origem));
 RETURN criado;
END; $$;

REVOKE ALL ON FUNCTION ponto.salvar_escala(uuid,uuid,date,integer,integer,integer,smallint[],uuid),ponto.lancar_banco_horas(uuid,uuid,date,integer,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION ponto.salvar_escala(uuid,uuid,date,integer,integer,integer,smallint[],uuid),ponto.lancar_banco_horas(uuid,uuid,date,integer,text,text) TO authenticated;
COMMIT;

