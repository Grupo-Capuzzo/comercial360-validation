-- PONTO PILOTO — RASCUNHO PARA REVISÃO.
-- Não aplicar em produção. Requer homologação, revisão de RH/Jurídico e conferência
-- dos nomes/owners existentes de portal_acesso e comercial_360 no destino.
BEGIN;

CREATE SCHEMA ponto;
REVOKE ALL ON SCHEMA ponto FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA ponto TO authenticated;

CREATE TYPE ponto.papel AS ENUM ('colaborador','gestor_ponto','rh_ponto');
CREATE TYPE ponto.tipo_marcacao AS ENUM ('entrada','pausa','retorno','saida');
CREATE TYPE ponto.estado_evidencia AS ENUM ('coletada','indisponivel','negada','nao_aplicavel');
CREATE TYPE ponto.tipo_ocorrencia AS ENUM ('foto_indisponivel','localizacao_indisponivel','localizacao_imprecisa','local_nao_autorizado');

CREATE TABLE ponto.vinculos (
  usuario_id uuid NOT NULL REFERENCES auth.users(id),
  empresa_id uuid NOT NULL REFERENCES comercial_360.empresas(empresa_id),
  papel ponto.papel NOT NULL DEFAULT 'colaborador',
  ativo boolean NOT NULL DEFAULT true,
  criado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
  atualizado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (usuario_id, empresa_id)
);

CREATE TABLE ponto.configuracoes_empresa (
  empresa_id uuid PRIMARY KEY REFERENCES comercial_360.empresas(empresa_id),
  precisao_maxima_metros numeric(10,2) NOT NULL DEFAULT 150 CHECK (precisao_maxima_metros BETWEEN 1 AND 100000),
  criado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
  atualizado_em timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE ponto.locais_autorizados (
  local_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES comercial_360.empresas(empresa_id),
  nome text NOT NULL CHECK (length(nome) BETWEEN 1 AND 120),
  latitude numeric(9,6) NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude numeric(9,6) NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  raio_metros numeric(10,2) NOT NULL CHECK (raio_metros BETWEEN 1 AND 100000),
  ativo boolean NOT NULL DEFAULT true,
  criado_em timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX locais_autorizados_empresa_ativos ON ponto.locais_autorizados(empresa_id) WHERE ativo;

CREATE TABLE ponto.marcacoes (
  marcacao_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id uuid NOT NULL REFERENCES auth.users(id),
  empresa_id uuid NOT NULL REFERENCES comercial_360.empresas(empresa_id),
  tipo ponto.tipo_marcacao NOT NULL,
  command_id uuid NOT NULL,
  command_payload jsonb NOT NULL,
  registrado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
  criado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (usuario_id, empresa_id, command_id)
);
CREATE INDEX marcacoes_por_usuario_empresa_data ON ponto.marcacoes(usuario_id, empresa_id, registrado_em DESC);

CREATE TABLE ponto.evidencias_marcacao (
  evidencia_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  marcacao_id uuid NOT NULL REFERENCES ponto.marcacoes(marcacao_id),
  estado_localizacao ponto.estado_evidencia NOT NULL,
  latitude numeric(9,6),
  longitude numeric(9,6),
  precisao_metros numeric(10,2),
  estado_foto ponto.estado_evidencia NOT NULL,
  foto_caminho text,
  criado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (estado_localizacao <> 'nao_aplicavel'),
  CHECK ((estado_localizacao = 'coletada') = (latitude IS NOT NULL AND longitude IS NOT NULL AND precisao_metros IS NOT NULL)),
  CHECK (latitude IS NULL OR latitude BETWEEN -90 AND 90),
  CHECK (longitude IS NULL OR longitude BETWEEN -180 AND 180),
  CHECK (precisao_metros IS NULL OR precisao_metros >= 0),
  CHECK ((estado_foto = 'coletada') = (foto_caminho IS NOT NULL)),
  UNIQUE (marcacao_id)
);

CREATE TABLE ponto.ocorrencias (
  ocorrencia_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  marcacao_id uuid NOT NULL REFERENCES ponto.marcacoes(marcacao_id),
  tipo ponto.tipo_ocorrencia NOT NULL,
  criada_em timestamptz NOT NULL DEFAULT clock_timestamp(),
  resolvida_em timestamptz,
  resolvida_por uuid REFERENCES auth.users(id),
  UNIQUE (marcacao_id, tipo)
);

CREATE TABLE ponto.auditoria (
  auditoria_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  empresa_id uuid NOT NULL REFERENCES comercial_360.empresas(empresa_id),
  ator_id uuid REFERENCES auth.users(id),
  evento text NOT NULL,
  recurso text NOT NULL,
  recurso_id uuid,
  dados jsonb NOT NULL DEFAULT '{}'::jsonb,
  criado_em timestamptz NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE ponto.vinculos ENABLE ROW LEVEL SECURITY;
ALTER TABLE ponto.configuracoes_empresa ENABLE ROW LEVEL SECURITY;
ALTER TABLE ponto.locais_autorizados ENABLE ROW LEVEL SECURITY;
ALTER TABLE ponto.marcacoes ENABLE ROW LEVEL SECURITY;
ALTER TABLE ponto.evidencias_marcacao ENABLE ROW LEVEL SECURITY;
ALTER TABLE ponto.ocorrencias ENABLE ROW LEVEL SECURITY;
ALTER TABLE ponto.auditoria ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA ponto FROM PUBLIC, anon, authenticated;
GRANT SELECT ON ponto.marcacoes, ponto.evidencias_marcacao, ponto.ocorrencias, ponto.auditoria TO authenticated;

CREATE FUNCTION ponto.pode_acessar(p_empresa uuid, p_gestao boolean DEFAULT false)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT auth.uid() IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM ponto.vinculos v
       WHERE v.usuario_id = auth.uid() AND v.empresa_id = p_empresa AND v.ativo
         AND (NOT p_gestao OR v.papel IN ('gestor_ponto','rh_ponto'))
     );
$$;
REVOKE ALL ON FUNCTION ponto.pode_acessar(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION ponto.pode_acessar(uuid, boolean) TO authenticated;

CREATE POLICY marcacoes_proprias_leitura ON ponto.marcacoes FOR SELECT TO authenticated
  USING (usuario_id = auth.uid() OR ponto.pode_acessar(empresa_id, true));
CREATE POLICY evidencias_por_marcacao_autorizada ON ponto.evidencias_marcacao FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM ponto.marcacoes m WHERE m.marcacao_id = evidencias_marcacao.marcacao_id AND (m.usuario_id = auth.uid() OR ponto.pode_acessar(m.empresa_id, true))));
CREATE POLICY ocorrencias_proprias_ou_gestao ON ponto.ocorrencias FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM ponto.marcacoes m WHERE m.marcacao_id = ocorrencias.marcacao_id AND (m.usuario_id = auth.uid() OR ponto.pode_acessar(m.empresa_id, true))));
CREATE POLICY auditoria_apenas_gestao ON ponto.auditoria FOR SELECT TO authenticated
  USING (ponto.pode_acessar(empresa_id, true));

CREATE FUNCTION ponto.bloquear_alteracao()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'ponto_immutable'; END;
$$;
CREATE TRIGGER marcacoes_imutaveis BEFORE UPDATE OR DELETE ON ponto.marcacoes FOR EACH ROW EXECUTE FUNCTION ponto.bloquear_alteracao();
CREATE TRIGGER evidencias_imutaveis BEFORE UPDATE OR DELETE ON ponto.evidencias_marcacao FOR EACH ROW EXECUTE FUNCTION ponto.bloquear_alteracao();
CREATE TRIGGER auditoria_imutavel BEFORE UPDATE OR DELETE ON ponto.auditoria FOR EACH ROW EXECUTE FUNCTION ponto.bloquear_alteracao();

CREATE FUNCTION ponto.registrar_marcacao(
  p_empresa uuid, p_tipo ponto.tipo_marcacao, p_command_id uuid,
  p_estado_localizacao ponto.estado_evidencia, p_latitude numeric DEFAULT NULL, p_longitude numeric DEFAULT NULL, p_precisao_metros numeric DEFAULT NULL,
  p_estado_foto ponto.estado_evidencia DEFAULT 'nao_aplicavel', p_foto_caminho text DEFAULT NULL
) RETURNS ponto.marcacoes LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE existente ponto.marcacoes; criada ponto.marcacoes; v_payload jsonb; v_precisao_maxima numeric; v_tem_locais boolean; v_local_autorizado boolean;
BEGIN
  IF NOT ponto.pode_acessar(p_empresa, false) THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'ponto_forbidden'; END IF;
  IF p_estado_localizacao = 'nao_aplicavel' THEN RAISE EXCEPTION 'invalid_location_state'; END IF;
  IF (p_tipo IN ('entrada','saida') AND p_estado_foto = 'nao_aplicavel') OR (p_tipo IN ('pausa','retorno') AND p_estado_foto <> 'nao_aplicavel') THEN RAISE EXCEPTION 'invalid_photo_state'; END IF;
  IF (p_estado_foto = 'coletada') <> (p_foto_caminho IS NOT NULL) OR (p_foto_caminho IS NOT NULL AND p_foto_caminho !~ ('^ponto-evidencias/' || auth.uid()::text || '/' || p_empresa::text || '/' || p_command_id::text || '\\.jpg$')) THEN RAISE EXCEPTION 'invalid_photo_path'; END IF;
  IF (p_estado_localizacao = 'coletada') <> (p_latitude IS NOT NULL AND p_longitude IS NOT NULL AND p_precisao_metros IS NOT NULL) THEN RAISE EXCEPTION 'invalid_location_state'; END IF;
  v_payload := jsonb_build_object('tipo',p_tipo,'localizacao',jsonb_build_object('estado',p_estado_localizacao,'latitude',p_latitude,'longitude',p_longitude,'precisao_metros',p_precisao_metros),'foto',jsonb_build_object('estado',p_estado_foto,'caminho',p_foto_caminho));
  SELECT * INTO existente FROM ponto.marcacoes WHERE usuario_id = auth.uid() AND empresa_id = p_empresa AND command_id = p_command_id;
  IF FOUND THEN
    IF existente.command_payload IS DISTINCT FROM v_payload THEN RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'ponto_command_conflict'; END IF;
    RETURN existente;
  END IF;
  INSERT INTO ponto.marcacoes(usuario_id, empresa_id, tipo, command_id, command_payload)
  VALUES(auth.uid(), p_empresa, p_tipo, p_command_id, v_payload) RETURNING * INTO criada;
  INSERT INTO ponto.evidencias_marcacao(marcacao_id, estado_localizacao, latitude, longitude, precisao_metros, estado_foto, foto_caminho)
  VALUES(criada.marcacao_id, p_estado_localizacao, p_latitude, p_longitude, p_precisao_metros, p_estado_foto, p_foto_caminho);
  IF p_estado_localizacao <> 'coletada' THEN INSERT INTO ponto.ocorrencias(marcacao_id, tipo) VALUES(criada.marcacao_id, 'localizacao_indisponivel'); END IF;
  IF p_estado_foto IN ('indisponivel','negada') THEN INSERT INTO ponto.ocorrencias(marcacao_id, tipo) VALUES(criada.marcacao_id, 'foto_indisponivel'); END IF;
  IF p_estado_localizacao = 'coletada' THEN
    SELECT precisao_maxima_metros INTO v_precisao_maxima FROM ponto.configuracoes_empresa WHERE empresa_id = p_empresa;
    v_precisao_maxima := coalesce(v_precisao_maxima, 150);
    IF p_precisao_metros > v_precisao_maxima THEN INSERT INTO ponto.ocorrencias(marcacao_id, tipo) VALUES(criada.marcacao_id, 'localizacao_imprecisa'); END IF;
    SELECT EXISTS(SELECT 1 FROM ponto.locais_autorizados l WHERE l.empresa_id = p_empresa AND l.ativo) INTO v_tem_locais;
    IF v_tem_locais THEN
      SELECT EXISTS(SELECT 1 FROM ponto.locais_autorizados l WHERE l.empresa_id = p_empresa AND l.ativo AND 6371000 * acos(least(1::numeric, greatest(-1::numeric, cos(radians(p_latitude)) * cos(radians(l.latitude)) * cos(radians(l.longitude) - radians(p_longitude)) + sin(radians(p_latitude)) * sin(radians(l.latitude))))) <= l.raio_metros + p_precisao_metros) INTO v_local_autorizado;
      IF NOT v_local_autorizado THEN INSERT INTO ponto.ocorrencias(marcacao_id, tipo) VALUES(criada.marcacao_id, 'local_nao_autorizado'); END IF;
    END IF;
  END IF;
  INSERT INTO ponto.auditoria(empresa_id, ator_id, evento, recurso, recurso_id, dados)
  VALUES(p_empresa, auth.uid(), 'marcacao_registrada', 'marcacoes', criada.marcacao_id, jsonb_build_object('tipo', p_tipo, 'command_id', p_command_id));
  RETURN criada;
EXCEPTION WHEN unique_violation THEN
  SELECT * INTO existente FROM ponto.marcacoes WHERE usuario_id = auth.uid() AND empresa_id = p_empresa AND command_id = p_command_id;
  IF existente.command_payload IS DISTINCT FROM v_payload THEN RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'ponto_command_conflict'; END IF;
  RETURN existente;
END;
$$;
REVOKE ALL ON FUNCTION ponto.registrar_marcacao(uuid, ponto.tipo_marcacao, uuid, ponto.estado_evidencia, numeric, numeric, numeric, ponto.estado_evidencia, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION ponto.registrar_marcacao(uuid, ponto.tipo_marcacao, uuid, ponto.estado_evidencia, numeric, numeric, numeric, ponto.estado_evidencia, text) TO authenticated;

COMMIT;

