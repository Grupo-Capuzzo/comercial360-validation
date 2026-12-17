-- PONTO PILOTO — fluxo funcional, Storage privado e consultas do Portal.
BEGIN;

ALTER ROLE authenticator SET pgrst.db_schemas='public, graphql_public, comercial_360, api_comercial, portal_acesso, financeiro, ponto';
NOTIFY pgrst, 'reload config';
NOTIFY pgrst, 'reload schema';

INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
VALUES('ponto-evidencias','ponto-evidencias',false,5242880,ARRAY['image/jpeg'])
ON CONFLICT (id) DO UPDATE SET public=false,file_size_limit=5242880,allowed_mime_types=ARRAY['image/jpeg'];

CREATE POLICY ponto_evidencia_upload ON storage.objects FOR INSERT TO authenticated
WITH CHECK (bucket_id='ponto-evidencias' AND (storage.foldername(name))[1]=(select auth.uid()::text));
CREATE POLICY ponto_evidencia_leitura ON storage.objects FOR SELECT TO authenticated
USING (bucket_id='ponto-evidencias' AND ((storage.foldername(name))[1]=(select auth.uid()::text) OR EXISTS(SELECT 1 FROM ponto.marcacoes m WHERE m.usuario_id=(storage.foldername(name))[1]::uuid AND ponto.pode_acessar(m.empresa_id,true))));

CREATE FUNCTION ponto.estado_atual(p_empresa uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT CASE (SELECT tipo FROM ponto.marcacoes WHERE usuario_id=(select auth.uid()) AND empresa_id=p_empresa ORDER BY registrado_em DESC LIMIT 1)
    WHEN 'entrada' THEN 'em_jornada' WHEN 'retorno' THEN 'em_jornada' WHEN 'pausa' THEN 'em_intervalo' ELSE 'fora_da_jornada' END;
$$;
REVOKE ALL ON FUNCTION ponto.estado_atual(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION ponto.estado_atual(uuid) TO authenticated;

CREATE FUNCTION ponto.meu_ponto(p_empresa uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE v_hoje date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
BEGIN
 IF NOT ponto.pode_acessar(p_empresa,false) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='ponto_forbidden'; END IF;
 RETURN jsonb_build_object(
  'estado',ponto.estado_atual(p_empresa),
  'marcacoes',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',m.marcacao_id,'tipo',m.tipo,'registrado_em',m.registrado_em,'protocolo',m.marcacao_id,'evidencia',jsonb_build_object('localizacao',e.estado_localizacao,'foto',e.estado_foto)) ORDER BY m.registrado_em),'[]'::jsonb) FROM ponto.marcacoes m JOIN ponto.evidencias_marcacao e ON e.marcacao_id=m.marcacao_id WHERE m.usuario_id=(select auth.uid()) AND m.empresa_id=p_empresa AND (m.registrado_em AT TIME ZONE 'America/Sao_Paulo')::date=v_hoje),
  'historico',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',m.marcacao_id,'tipo',m.tipo,'registrado_em',m.registrado_em,'protocolo',m.marcacao_id) ORDER BY m.registrado_em DESC),'[]'::jsonb) FROM ponto.marcacoes m WHERE m.usuario_id=(select auth.uid()) AND m.empresa_id=p_empresa)
 );
END; $$;
REVOKE ALL ON FUNCTION ponto.meu_ponto(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION ponto.meu_ponto(uuid) TO authenticated;

CREATE FUNCTION ponto.equipe_ponto(p_empresa uuid, p_data date DEFAULT (now() AT TIME ZONE 'America/Sao_Paulo')::date)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT CASE WHEN NOT ponto.pode_acessar(p_empresa,true) THEN NULL ELSE coalesce(jsonb_agg(jsonb_build_object('usuario_id',v.usuario_id,'estado',CASE last.tipo WHEN 'entrada' THEN 'em_jornada' WHEN 'retorno' THEN 'em_jornada' WHEN 'pausa' THEN 'em_intervalo' ELSE 'fora_da_jornada' END,'marcacoes',coalesce(day.total,0)) ORDER BY v.usuario_id),'[]'::jsonb) END
 FROM ponto.vinculos v
 LEFT JOIN LATERAL (SELECT tipo FROM ponto.marcacoes m WHERE m.usuario_id=v.usuario_id AND m.empresa_id=v.empresa_id ORDER BY registrado_em DESC LIMIT 1) last ON true
 LEFT JOIN LATERAL (SELECT count(*) total FROM ponto.marcacoes m WHERE m.usuario_id=v.usuario_id AND m.empresa_id=v.empresa_id AND (m.registrado_em AT TIME ZONE 'America/Sao_Paulo')::date=p_data) day ON true
 WHERE v.empresa_id=p_empresa AND v.ativo;
$$;
REVOKE ALL ON FUNCTION ponto.equipe_ponto(uuid,date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION ponto.equipe_ponto(uuid,date) TO authenticated;

CREATE TABLE ponto.escalas (escala_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),usuario_id uuid NOT NULL REFERENCES auth.users(id),empresa_id uuid NOT NULL REFERENCES comercial_360.empresas(empresa_id),vigente_de date NOT NULL,vigente_ate date,carga_diaria_minutos integer NOT NULL CHECK(carga_diaria_minutos BETWEEN 0 AND 1440),intervalo_minimo_minutos integer NOT NULL DEFAULT 0 CHECK(intervalo_minimo_minutos BETWEEN 0 AND 720),tolerancia_minutos integer NOT NULL DEFAULT 0 CHECK(tolerancia_minutos BETWEEN 0 AND 120),dias_semana smallint[] NOT NULL DEFAULT ARRAY[1,2,3,4,5],criado_em timestamptz NOT NULL DEFAULT clock_timestamp(),CHECK(vigente_ate IS NULL OR vigente_ate>=vigente_de));
CREATE TABLE ponto.solicitacoes_ajuste (solicitacao_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),marcacao_id uuid REFERENCES ponto.marcacoes(marcacao_id),usuario_id uuid NOT NULL REFERENCES auth.users(id),empresa_id uuid NOT NULL REFERENCES comercial_360.empresas(empresa_id),motivo text NOT NULL CHECK(length(motivo) BETWEEN 3 AND 1000),estado text NOT NULL DEFAULT 'pendente' CHECK(estado IN('pendente','aprovada','recusada')),decidida_por uuid REFERENCES auth.users(id),decidida_em timestamptz,criada_em timestamptz NOT NULL DEFAULT clock_timestamp(),CHECK(decidida_por IS NULL OR decidida_por<>usuario_id));
CREATE TABLE ponto.lancamentos_banco_horas (lancamento_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),usuario_id uuid NOT NULL REFERENCES auth.users(id),empresa_id uuid NOT NULL REFERENCES comercial_360.empresas(empresa_id),data_referencia date NOT NULL,minutos integer NOT NULL,origem text NOT NULL,descricao text NOT NULL,criado_em timestamptz NOT NULL DEFAULT clock_timestamp());
ALTER TABLE ponto.escalas ENABLE ROW LEVEL SECURITY; ALTER TABLE ponto.solicitacoes_ajuste ENABLE ROW LEVEL SECURITY; ALTER TABLE ponto.lancamentos_banco_horas ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ponto.escalas,ponto.solicitacoes_ajuste,ponto.lancamentos_banco_horas FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION ponto.registrar_marcacao(uuid,ponto.tipo_marcacao,uuid,ponto.estado_evidencia,numeric,numeric,numeric,ponto.estado_evidencia,text) TO authenticated;
COMMIT;

