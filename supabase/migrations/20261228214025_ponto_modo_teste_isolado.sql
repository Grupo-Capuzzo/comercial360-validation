BEGIN;

-- The test workflow has its own immutable rows and never participates in the
-- production day state, real team panel, or real reports.
CREATE OR REPLACE FUNCTION ponto.pode_usar_modo_teste(p_empresa uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT (SELECT auth.uid()) IS NOT NULL
    AND lower(coalesce((SELECT auth.jwt() ->> 'email'), '')) = 'projetos@grupocapuzzo.com'
    AND p_empresa = 'eedb1f91-0f95-4072-a80c-ff216f97e8de'::uuid
    AND ponto.pode_acessar(p_empresa, false);
$function$;

REVOKE ALL ON FUNCTION ponto.pode_usar_modo_teste(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION ponto.pode_usar_modo_teste(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION ponto.identidade_ponto(p_empresa uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_usuario uuid := (SELECT auth.uid());
  v_nome text;
BEGIN
  IF NOT ponto.pode_acessar(p_empresa, false) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'ponto_forbidden';
  END IF;

  SELECT coalesce(nullif(btrim(pu.nome), ''), nullif(split_part(au.email, '@', 1), ''), 'Colaborador')
    INTO v_nome
  FROM auth.users au
  LEFT JOIN erp.portal_usuarios pu ON lower(pu.email) = lower(au.email) AND pu.ativo = 1
  WHERE au.id = v_usuario;

  RETURN jsonb_build_object(
    'nome', coalesce(v_nome, 'Colaborador'),
    'modo_teste_autorizado', ponto.pode_usar_modo_teste(p_empresa)
  );
END;
$function$;

REVOKE ALL ON FUNCTION ponto.identidade_ponto(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION ponto.identidade_ponto(uuid) TO authenticated;

CREATE TABLE ponto.marcacoes_teste (
  marcacao_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id uuid NOT NULL REFERENCES auth.users(id),
  empresa_id uuid NOT NULL REFERENCES comercial_360.empresas(empresa_id),
  sessao_id uuid NOT NULL,
  tipo ponto.tipo_marcacao NOT NULL,
  command_id uuid NOT NULL,
  command_payload jsonb NOT NULL,
  registrado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
  criado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
  ocorrido_em timestamptz NOT NULL,
  sincronizado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
  offline boolean NOT NULL DEFAULT false,
  estado_localizacao ponto.estado_evidencia NOT NULL,
  latitude numeric,
  longitude numeric,
  precisao_metros numeric,
  estado_foto ponto.estado_evidencia NOT NULL,
  foto_caminho text,
  CONSTRAINT marcacoes_teste_location_state_check CHECK (estado_localizacao <> 'nao_aplicavel'),
  CONSTRAINT marcacoes_teste_location_values_check CHECK (
    (estado_localizacao = 'coletada') =
    (latitude IS NOT NULL AND longitude IS NOT NULL AND precisao_metros IS NOT NULL)
  ),
  CONSTRAINT marcacoes_teste_latitude_check CHECK (latitude IS NULL OR latitude BETWEEN -90 AND 90),
  CONSTRAINT marcacoes_teste_longitude_check CHECK (longitude IS NULL OR longitude BETWEEN -180 AND 180),
  CONSTRAINT marcacoes_teste_accuracy_check CHECK (precisao_metros IS NULL OR precisao_metros BETWEEN 0 AND 100000),
  CONSTRAINT marcacoes_teste_photo_path_check CHECK ((estado_foto = 'coletada') = (foto_caminho IS NOT NULL)),
  CONSTRAINT marcacoes_teste_photo_kind_check CHECK (
    (tipo IN ('entrada', 'saida') AND estado_foto <> 'nao_aplicavel') OR
    (tipo IN ('pausa', 'retorno') AND estado_foto = 'nao_aplicavel')
  ),
  CONSTRAINT marcacoes_teste_command_unique UNIQUE (usuario_id, empresa_id, command_id)
);

CREATE UNIQUE INDEX marcacoes_teste_daily_kind_unique
  ON ponto.marcacoes_teste (
    usuario_id,
    empresa_id,
    sessao_id,
    ((ocorrido_em AT TIME ZONE 'America/Sao_Paulo')::date),
    tipo
  );
CREATE INDEX marcacoes_teste_session_day_idx
  ON ponto.marcacoes_teste (usuario_id, empresa_id, sessao_id, ocorrido_em DESC);

ALTER TABLE ponto.marcacoes_teste ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ponto.marcacoes_teste FROM PUBLIC, anon, authenticated;
GRANT SELECT ON ponto.marcacoes_teste TO authenticated;
CREATE POLICY marcacoes_teste_proprias_leitura ON ponto.marcacoes_teste
  FOR SELECT TO authenticated
  USING (usuario_id = (SELECT auth.uid()) AND ponto.pode_usar_modo_teste(empresa_id));

CREATE TRIGGER marcacoes_teste_immutability
  BEFORE UPDATE OR DELETE ON ponto.marcacoes_teste
  FOR EACH ROW EXECUTE FUNCTION ponto.bloquear_alteracao();

CREATE OR REPLACE FUNCTION ponto.registrar_marcacao_teste(
  p_empresa uuid,
  p_sessao_id uuid,
  p_tipo ponto.tipo_marcacao,
  p_command_id uuid,
  p_estado_localizacao ponto.estado_evidencia,
  p_latitude numeric,
  p_longitude numeric,
  p_precisao_metros numeric,
  p_estado_foto ponto.estado_evidencia,
  p_foto_caminho text,
  p_ocorrido_em timestamptz,
  p_offline boolean
)
RETURNS ponto.marcacoes_teste
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_usuario uuid := (SELECT auth.uid());
  v_recebido_em timestamptz := clock_timestamp();
  v_evento_em timestamptz;
  v_dia date;
  v_ultimo ponto.tipo_marcacao;
  v_caminho_esperado text;
  v_storage_name text;
  v_payload jsonb;
  v_existente ponto.marcacoes_teste;
  v_criada ponto.marcacoes_teste;
BEGIN
  IF NOT ponto.pode_usar_modo_teste(p_empresa) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'ponto_test_forbidden';
  END IF;
  IF p_sessao_id IS NULL OR p_command_id IS NULL THEN RAISE EXCEPTION 'invalid_test_session'; END IF;
  IF p_offline AND p_ocorrido_em IS NULL THEN RAISE EXCEPTION 'invalid_occurrence_time'; END IF;
  IF p_ocorrido_em IS NOT NULL AND p_ocorrido_em > v_recebido_em + interval '10 minutes' THEN
    RAISE EXCEPTION 'invalid_occurrence_time';
  END IF;
  IF p_estado_localizacao = 'nao_aplicavel' THEN RAISE EXCEPTION 'invalid_location_state'; END IF;
  IF (p_estado_localizacao = 'coletada') <>
     (p_latitude IS NOT NULL AND p_longitude IS NOT NULL AND p_precisao_metros IS NOT NULL) THEN
    RAISE EXCEPTION 'invalid_location_state';
  END IF;
  IF p_estado_localizacao <> 'coletada' AND
     (p_latitude IS NOT NULL OR p_longitude IS NOT NULL OR p_precisao_metros IS NOT NULL) THEN
    RAISE EXCEPTION 'invalid_location_state';
  END IF;
  IF p_precisao_metros IS NOT NULL AND (p_precisao_metros < 0 OR p_precisao_metros > 100000) THEN
    RAISE EXCEPTION 'invalid_location_state';
  END IF;
  IF (p_tipo IN ('entrada', 'saida') AND p_estado_foto = 'nao_aplicavel') OR
     (p_tipo IN ('pausa', 'retorno') AND p_estado_foto <> 'nao_aplicavel') THEN
    RAISE EXCEPTION 'invalid_photo_state';
  END IF;

  v_caminho_esperado := 'ponto-evidencias/' || v_usuario::text || '/' || p_empresa::text ||
    '/teste/' || p_sessao_id::text || '/' || p_command_id::text || '.jpg';
  IF (p_estado_foto = 'coletada') <> (p_foto_caminho IS NOT NULL) OR
     (p_foto_caminho IS NOT NULL AND p_foto_caminho <> v_caminho_esperado) THEN
    RAISE EXCEPTION 'invalid_photo_path';
  END IF;
  IF p_estado_foto = 'coletada' THEN
    v_storage_name := substring(p_foto_caminho FROM '^ponto-evidencias/(.*)$');
    IF NOT EXISTS (
      SELECT 1 FROM storage.objects o
      WHERE o.bucket_id = 'ponto-evidencias' AND o.name = v_storage_name AND o.owner = v_usuario
    ) THEN
      RAISE EXCEPTION 'photo_object_not_found';
    END IF;
  END IF;

  v_evento_em := CASE WHEN p_offline THEN p_ocorrido_em ELSE v_recebido_em END;
  v_dia := (v_evento_em AT TIME ZONE 'America/Sao_Paulo')::date;
  v_payload := jsonb_build_object(
    'modo', 'teste', 'sessao_id', p_sessao_id, 'tipo', p_tipo,
    'localizacao', jsonb_build_object('estado', p_estado_localizacao, 'latitude', p_latitude, 'longitude', p_longitude, 'precisao_metros', p_precisao_metros),
    'foto', jsonb_build_object('estado', p_estado_foto, 'caminho', p_foto_caminho),
    'ocorrido_em', p_ocorrido_em, 'offline', p_offline
  );

  PERFORM pg_advisory_xact_lock(hashtextextended(
    'ponto-teste:' || v_usuario::text || ':' || p_empresa::text || ':' || p_sessao_id::text || ':' || v_dia::text, 0
  ));
  SELECT * INTO v_existente FROM ponto.marcacoes_teste
  WHERE usuario_id = v_usuario AND empresa_id = p_empresa AND command_id = p_command_id;
  IF FOUND THEN
    IF v_existente.command_payload IS DISTINCT FROM v_payload THEN
      RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'ponto_command_conflict';
    END IF;
    RETURN v_existente;
  END IF;

  SELECT m.tipo INTO v_ultimo
  FROM ponto.marcacoes_teste m
  WHERE m.usuario_id = v_usuario AND m.empresa_id = p_empresa AND m.sessao_id = p_sessao_id
    AND (m.ocorrido_em AT TIME ZONE 'America/Sao_Paulo')::date = v_dia
  ORDER BY m.ocorrido_em DESC, m.registrado_em DESC
  LIMIT 1;

  IF (v_ultimo IS NULL AND p_tipo <> 'entrada')
     OR (v_ultimo = 'entrada' AND p_tipo NOT IN ('pausa', 'saida'))
     OR (v_ultimo = 'pausa' AND p_tipo <> 'retorno')
     OR (v_ultimo = 'retorno' AND p_tipo <> 'saida')
     OR v_ultimo = 'saida' THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'invalid_mark_sequence';
  END IF;

  INSERT INTO ponto.marcacoes_teste (
    usuario_id, empresa_id, sessao_id, tipo, command_id, command_payload,
    registrado_em, criado_em, ocorrido_em, sincronizado_em, offline,
    estado_localizacao, latitude, longitude, precisao_metros, estado_foto, foto_caminho
  ) VALUES (
    v_usuario, p_empresa, p_sessao_id, p_tipo, p_command_id, v_payload,
    v_recebido_em, v_recebido_em, v_evento_em, v_recebido_em, p_offline,
    p_estado_localizacao, p_latitude, p_longitude, p_precisao_metros, p_estado_foto, p_foto_caminho
  ) RETURNING * INTO v_criada;

  INSERT INTO ponto.auditoria(empresa_id, ator_id, evento, recurso, recurso_id, dados)
  VALUES (
    p_empresa, v_usuario, 'marcacao_teste_registrada', 'marcacoes_teste', v_criada.marcacao_id,
    jsonb_build_object(
      'modo', 'teste', 'sessao_id', p_sessao_id, 'command_id', p_command_id,
      'tipo', p_tipo, 'offline', p_offline, 'ocorrido_em', v_evento_em, 'sincronizado_em', v_recebido_em
    )
  );

  RETURN v_criada;
END;
$function$;

REVOKE ALL ON FUNCTION ponto.registrar_marcacao_teste(uuid,uuid,ponto.tipo_marcacao,uuid,ponto.estado_evidencia,numeric,numeric,numeric,ponto.estado_evidencia,text,timestamptz,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION ponto.registrar_marcacao_teste(uuid,uuid,ponto.tipo_marcacao,uuid,ponto.estado_evidencia,numeric,numeric,numeric,ponto.estado_evidencia,text,timestamptz,boolean) TO authenticated;

CREATE OR REPLACE FUNCTION ponto.meu_ponto_teste(p_empresa uuid, p_sessao_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_usuario uuid := (SELECT auth.uid());
  v_hoje date := (clock_timestamp() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_ultimo ponto.tipo_marcacao;
  v_nome text;
BEGIN
  IF NOT ponto.pode_usar_modo_teste(p_empresa) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'ponto_test_forbidden';
  END IF;
  IF p_sessao_id IS NULL THEN RAISE EXCEPTION 'invalid_test_session'; END IF;

  SELECT coalesce(nullif(btrim(pu.nome), ''), nullif(split_part(au.email, '@', 1), ''), 'Colaborador')
    INTO v_nome
  FROM auth.users au
  LEFT JOIN erp.portal_usuarios pu ON lower(pu.email) = lower(au.email) AND pu.ativo = 1
  WHERE au.id = v_usuario;

  SELECT m.tipo INTO v_ultimo
  FROM ponto.marcacoes_teste m
  WHERE m.usuario_id = v_usuario AND m.empresa_id = p_empresa AND m.sessao_id = p_sessao_id
    AND (m.ocorrido_em AT TIME ZONE 'America/Sao_Paulo')::date = v_hoje
  ORDER BY m.ocorrido_em DESC, m.registrado_em DESC LIMIT 1;

  RETURN jsonb_build_object(
    'data', v_hoje,
    'nome', coalesce(v_nome, 'Colaborador'),
    'estado', CASE v_ultimo WHEN 'entrada' THEN 'em_jornada' WHEN 'retorno' THEN 'em_jornada' WHEN 'pausa' THEN 'em_intervalo' WHEN 'saida' THEN 'jornada_encerrada' ELSE 'fora_da_jornada' END,
    'gestao', false,
    'equipe_teste_autorizada', true,
    'opcoes', CASE WHEN v_ultimo IS NULL THEN jsonb_build_array('entrada') WHEN v_ultimo = 'entrada' THEN jsonb_build_array('pausa','saida') WHEN v_ultimo = 'pausa' THEN jsonb_build_array('retorno') WHEN v_ultimo = 'retorno' THEN jsonb_build_array('saida') ELSE '[]'::jsonb END,
    'marcacoes', (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
        'id', m.marcacao_id, 'tipo', m.tipo, 'registrado_em', m.registrado_em, 'ocorrido_em', m.ocorrido_em,
        'sincronizado_em', m.sincronizado_em, 'offline', m.offline, 'protocolo', m.marcacao_id,
        'evidencia', jsonb_build_object('localizacao', m.estado_localizacao, 'latitude', m.latitude, 'longitude', m.longitude, 'precisao_metros', m.precisao_metros, 'foto', m.estado_foto, 'foto_caminho', m.foto_caminho),
        'ocorrencias', to_jsonb(array_remove(ARRAY[
          CASE WHEN m.estado_localizacao IN ('indisponivel','negada') THEN 'localizacao_indisponivel'::text END,
          CASE WHEN m.estado_localizacao = 'coletada' AND m.precisao_metros > 300 THEN 'localizacao_imprecisa'::text END,
          CASE WHEN m.estado_foto IN ('indisponivel','negada') THEN 'foto_indisponivel'::text END
        ], NULL))
      ) ORDER BY m.ocorrido_em, m.registrado_em), '[]'::jsonb)
      FROM ponto.marcacoes_teste m
      WHERE m.usuario_id = v_usuario AND m.empresa_id = p_empresa AND m.sessao_id = p_sessao_id
        AND (m.ocorrido_em AT TIME ZONE 'America/Sao_Paulo')::date = v_hoje
    ),
    'historico', (
      SELECT coalesce(jsonb_agg(jsonb_build_object('id', m.marcacao_id, 'tipo', m.tipo, 'registrado_em', m.registrado_em, 'ocorrido_em', m.ocorrido_em, 'sincronizado_em', m.sincronizado_em, 'offline', m.offline, 'protocolo', m.marcacao_id)
        ORDER BY m.ocorrido_em DESC, m.registrado_em DESC), '[]'::jsonb)
      FROM (SELECT * FROM ponto.marcacoes_teste WHERE usuario_id = v_usuario AND empresa_id = p_empresa AND sessao_id = p_sessao_id ORDER BY ocorrido_em DESC LIMIT 60) m
    ),
    'pendencias', (
      SELECT coalesce(jsonb_agg(jsonb_build_object('data', d.dia, 'ultima_marcacao', d.tipo) ORDER BY d.dia DESC), '[]'::jsonb)
      FROM (
        SELECT DISTINCT ON ((m.ocorrido_em AT TIME ZONE 'America/Sao_Paulo')::date)
          (m.ocorrido_em AT TIME ZONE 'America/Sao_Paulo')::date AS dia, m.tipo
        FROM ponto.marcacoes_teste m
        WHERE m.usuario_id = v_usuario AND m.empresa_id = p_empresa AND m.sessao_id = p_sessao_id
          AND (m.ocorrido_em AT TIME ZONE 'America/Sao_Paulo')::date < v_hoje
        ORDER BY (m.ocorrido_em AT TIME ZONE 'America/Sao_Paulo')::date, m.ocorrido_em DESC
      ) d WHERE d.tipo IN ('entrada','pausa','retorno')
    )
  );
END;
$function$;

REVOKE ALL ON FUNCTION ponto.meu_ponto_teste(uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION ponto.meu_ponto_teste(uuid,uuid) TO authenticated;

CREATE OR REPLACE FUNCTION ponto.painel_equipe_periodo(p_empresa uuid, p_inicio date, p_fim date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_resumo jsonb;
  v_colaboradores jsonb;
BEGIN
  IF p_inicio IS NULL OR p_fim IS NULL OR p_fim < p_inicio OR p_fim - p_inicio > 93 THEN
    RAISE EXCEPTION 'invalid_period';
  END IF;
  IF NOT ponto.pode_acessar(p_empresa, true) THEN RETURN NULL; END IF;

  WITH pessoas AS (
    SELECT v.usuario_id,
      coalesce(nullif(btrim(pu.nome), ''), 'Colaborador sem nome') AS nome
    FROM ponto.vinculos v
    JOIN auth.users au ON au.id = v.usuario_id
    LEFT JOIN erp.portal_usuarios pu ON lower(pu.email) = lower(au.email) AND pu.ativo = 1
    WHERE v.empresa_id = p_empresa AND v.ativo
  ), dias AS (
    SELECT gs::date AS dia FROM generate_series(p_inicio, p_fim, interval '1 day') gs
  ), linhas AS (
    SELECT p.usuario_id, p.nome, d.dia,
      coalesce((SELECT CASE m.tipo WHEN 'entrada' THEN 'em_jornada' WHEN 'retorno' THEN 'em_jornada' WHEN 'pausa' THEN 'em_intervalo' WHEN 'saida' THEN 'jornada_encerrada' END
        FROM ponto.marcacoes m WHERE m.usuario_id = p.usuario_id AND m.empresa_id = p_empresa
          AND (coalesce(m.ocorrido_em, m.registrado_em) AT TIME ZONE 'America/Sao_Paulo')::date = d.dia
        ORDER BY coalesce(m.ocorrido_em, m.registrado_em) DESC, m.registrado_em DESC LIMIT 1), 'fora_da_jornada') AS estado,
      (SELECT count(*) FROM ponto.marcacoes m WHERE m.usuario_id = p.usuario_id AND m.empresa_id = p_empresa
        AND (coalesce(m.ocorrido_em, m.registrado_em) AT TIME ZONE 'America/Sao_Paulo')::date = d.dia) AS marcacoes_no_dia,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('tipo', m.tipo, 'horario', coalesce(m.ocorrido_em, m.registrado_em)) ORDER BY coalesce(m.ocorrido_em, m.registrado_em), m.registrado_em), '[]'::jsonb)
        FROM ponto.marcacoes m WHERE m.usuario_id = p.usuario_id AND m.empresa_id = p_empresa
          AND (coalesce(m.ocorrido_em, m.registrado_em) AT TIME ZONE 'America/Sao_Paulo')::date = d.dia) AS marcacoes
    FROM pessoas p CROSS JOIN dias d
    WHERE d.dia = p_fim OR EXISTS (
      SELECT 1 FROM ponto.marcacoes m WHERE m.usuario_id = p.usuario_id AND m.empresa_id = p_empresa
        AND (coalesce(m.ocorrido_em, m.registrado_em) AT TIME ZONE 'America/Sao_Paulo')::date = d.dia
    )
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('usuario_id', usuario_id, 'nome', nome, 'data', dia, 'estado', estado, 'marcacoes_no_dia', marcacoes_no_dia, 'marcacoes', marcacoes) ORDER BY nome, dia DESC), '[]'::jsonb)
  INTO v_colaboradores FROM linhas;

  WITH pessoas AS (
    SELECT v.usuario_id FROM ponto.vinculos v WHERE v.empresa_id = p_empresa AND v.ativo
  ), situacoes AS (
    SELECT p.usuario_id,
      (SELECT m.tipo FROM ponto.marcacoes m WHERE m.usuario_id = p.usuario_id AND m.empresa_id = p_empresa
        AND (coalesce(m.ocorrido_em, m.registrado_em) AT TIME ZONE 'America/Sao_Paulo')::date = p_fim
        ORDER BY coalesce(m.ocorrido_em, m.registrado_em) DESC, m.registrado_em DESC LIMIT 1) AS ultimo
    FROM pessoas p
  )
  SELECT jsonb_build_object(
    'total_colaboradores', count(*),
    'em_jornada', count(*) FILTER (WHERE ultimo IN ('entrada','retorno')),
    'em_intervalo', count(*) FILTER (WHERE ultimo = 'pausa'),
    'jornadas_encerradas', count(*) FILTER (WHERE ultimo = 'saida')
  ) INTO v_resumo FROM situacoes;

  RETURN jsonb_build_object('data', p_fim, 'inicio', p_inicio, 'fim', p_fim, 'resumo', v_resumo, 'colaboradores', v_colaboradores);
END;
$function$;

REVOKE ALL ON FUNCTION ponto.painel_equipe_periodo(uuid,date,date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION ponto.painel_equipe_periodo(uuid,date,date) TO authenticated;

CREATE OR REPLACE FUNCTION ponto.painel_teste(p_empresa uuid, p_inicio date, p_fim date, p_sessao_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_usuario uuid := (SELECT auth.uid());
  v_nome text;
  v_ultimo ponto.tipo_marcacao;
  v_resumo jsonb;
  v_colaboradores jsonb;
BEGIN
  IF p_inicio IS NULL OR p_fim IS NULL OR p_fim < p_inicio OR p_fim - p_inicio > 93 THEN
    RAISE EXCEPTION 'invalid_period';
  END IF;
  IF p_sessao_id IS NULL OR NOT ponto.pode_usar_modo_teste(p_empresa) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'ponto_test_forbidden';
  END IF;

  SELECT coalesce(nullif(btrim(pu.nome), ''), nullif(split_part(au.email, '@', 1), ''), 'Colaborador')
    INTO v_nome
  FROM auth.users au LEFT JOIN erp.portal_usuarios pu ON lower(pu.email) = lower(au.email) AND pu.ativo = 1
  WHERE au.id = v_usuario;

  SELECT m.tipo INTO v_ultimo FROM ponto.marcacoes_teste m
  WHERE m.usuario_id = v_usuario AND m.empresa_id = p_empresa AND m.sessao_id = p_sessao_id
    AND (m.ocorrido_em AT TIME ZONE 'America/Sao_Paulo')::date = p_fim
  ORDER BY m.ocorrido_em DESC, m.registrado_em DESC LIMIT 1;
  v_resumo := jsonb_build_object(
    'total_colaboradores', 1,
    'em_jornada', CASE WHEN v_ultimo IN ('entrada','retorno') THEN 1 ELSE 0 END,
    'em_intervalo', CASE WHEN v_ultimo = 'pausa' THEN 1 ELSE 0 END,
    'jornadas_encerradas', CASE WHEN v_ultimo = 'saida' THEN 1 ELSE 0 END
  );

  WITH dias_sessoes AS (
    SELECT DISTINCT m.sessao_id, (m.ocorrido_em AT TIME ZONE 'America/Sao_Paulo')::date AS dia
    FROM ponto.marcacoes_teste m
    WHERE m.usuario_id = v_usuario AND m.empresa_id = p_empresa
      AND (m.ocorrido_em AT TIME ZONE 'America/Sao_Paulo')::date BETWEEN p_inicio AND p_fim
    UNION
    SELECT p_sessao_id, p_fim
  ), linhas AS (
    SELECT ds.sessao_id, ds.dia,
      (SELECT min(m.ocorrido_em) FROM ponto.marcacoes_teste m WHERE m.usuario_id = v_usuario AND m.empresa_id = p_empresa AND m.sessao_id = ds.sessao_id) AS sessao_inicio,
      coalesce((SELECT CASE m.tipo WHEN 'entrada' THEN 'em_jornada' WHEN 'retorno' THEN 'em_jornada' WHEN 'pausa' THEN 'em_intervalo' WHEN 'saida' THEN 'jornada_encerrada' END
        FROM ponto.marcacoes_teste m WHERE m.usuario_id = v_usuario AND m.empresa_id = p_empresa AND m.sessao_id = ds.sessao_id
          AND (m.ocorrido_em AT TIME ZONE 'America/Sao_Paulo')::date = ds.dia ORDER BY m.ocorrido_em DESC LIMIT 1), 'fora_da_jornada') AS estado,
      (SELECT count(*) FROM ponto.marcacoes_teste m WHERE m.usuario_id = v_usuario AND m.empresa_id = p_empresa AND m.sessao_id = ds.sessao_id
        AND (m.ocorrido_em AT TIME ZONE 'America/Sao_Paulo')::date = ds.dia) AS marcacoes_no_dia,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('tipo', m.tipo, 'horario', m.ocorrido_em) ORDER BY m.ocorrido_em), '[]'::jsonb)
        FROM ponto.marcacoes_teste m WHERE m.usuario_id = v_usuario AND m.empresa_id = p_empresa AND m.sessao_id = ds.sessao_id
          AND (m.ocorrido_em AT TIME ZONE 'America/Sao_Paulo')::date = ds.dia) AS marcacoes
    FROM dias_sessoes ds
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('usuario_id', v_usuario, 'nome', coalesce(v_nome,'Colaborador'), 'data', dia, 'estado', estado, 'sessao_id', sessao_id, 'sessao_inicio', sessao_inicio, 'marcacoes_no_dia', marcacoes_no_dia, 'marcacoes', marcacoes) ORDER BY dia DESC, sessao_inicio NULLS FIRST), '[]'::jsonb)
  INTO v_colaboradores FROM linhas;

  RETURN jsonb_build_object('data', p_fim, 'inicio', p_inicio, 'fim', p_fim, 'resumo', v_resumo, 'colaboradores', v_colaboradores);
END;
$function$;

REVOKE ALL ON FUNCTION ponto.painel_teste(uuid,date,date,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION ponto.painel_teste(uuid,date,date,uuid) TO authenticated;

CREATE OR REPLACE FUNCTION ponto.detalhe_teste_equipe(p_empresa uuid, p_usuario uuid, p_inicio date, p_fim date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_usuario uuid := (SELECT auth.uid());
  v_nome text;
BEGIN
  IF p_fim < p_inicio OR p_fim - p_inicio > 93 THEN RAISE EXCEPTION 'invalid_period'; END IF;
  IF p_usuario <> v_usuario OR NOT ponto.pode_usar_modo_teste(p_empresa) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'ponto_test_forbidden';
  END IF;

  SELECT coalesce(nullif(btrim(pu.nome), ''), nullif(split_part(au.email, '@', 1), ''), 'Colaborador')
    INTO v_nome
  FROM auth.users au LEFT JOIN erp.portal_usuarios pu ON lower(pu.email) = lower(au.email) AND pu.ativo = 1
  WHERE au.id = v_usuario;

  RETURN jsonb_build_object(
    'nome', coalesce(v_nome, 'Colaborador'),
    'marcacoes', (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
        'id', m.marcacao_id, 'tipo', m.tipo, 'registrado_em', m.registrado_em, 'ocorrido_em', m.ocorrido_em,
        'sincronizado_em', m.sincronizado_em, 'offline', m.offline, 'protocolo', m.marcacao_id, 'sessao_id', m.sessao_id,
        'evidencia', jsonb_build_object('localizacao', m.estado_localizacao, 'latitude', m.latitude, 'longitude', m.longitude, 'precisao_metros', m.precisao_metros, 'foto', m.estado_foto, 'foto_caminho', m.foto_caminho),
        'ocorrencias', to_jsonb(array_remove(ARRAY[
          CASE WHEN m.estado_localizacao IN ('indisponivel','negada') THEN 'localizacao_indisponivel'::text END,
          CASE WHEN m.estado_localizacao = 'coletada' AND m.precisao_metros > 300 THEN 'localizacao_imprecisa'::text END,
          CASE WHEN m.estado_foto IN ('indisponivel','negada') THEN 'foto_indisponivel'::text END
        ], NULL))
      ) ORDER BY m.ocorrido_em DESC, m.registrado_em DESC), '[]'::jsonb)
      FROM ponto.marcacoes_teste m
      WHERE m.usuario_id = v_usuario AND m.empresa_id = p_empresa
        AND (m.ocorrido_em AT TIME ZONE 'America/Sao_Paulo')::date BETWEEN p_inicio AND p_fim
    )
  );
END;
$function$;

REVOKE ALL ON FUNCTION ponto.detalhe_teste_equipe(uuid,uuid,date,date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION ponto.detalhe_teste_equipe(uuid,uuid,date,date) TO authenticated;

CREATE OR REPLACE FUNCTION ponto_private.pode_enviar_evidencia_teste(p_empresa text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT CASE
    WHEN p_empresa ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      THEN ponto.pode_usar_modo_teste(p_empresa::uuid)
    ELSE false
  END;
$function$;

REVOKE ALL ON FUNCTION ponto_private.pode_enviar_evidencia_teste(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION ponto_private.pode_enviar_evidencia_teste(text) TO authenticated;

DROP POLICY IF EXISTS ponto_evidencia_upload ON storage.objects;
CREATE POLICY ponto_evidencia_upload ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'ponto-evidencias'
    AND (storage.foldername(name))[1] = (SELECT auth.uid()::text)
    AND (storage.foldername(name))[3] IS DISTINCT FROM 'teste'
    AND ponto_private.pode_enviar_evidencia((storage.foldername(name))[2])
  );

CREATE POLICY ponto_evidencia_upload_teste ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'ponto-evidencias'
    AND (storage.foldername(name))[1] = (SELECT auth.uid()::text)
    AND (storage.foldername(name))[3] = 'teste'
    AND (storage.foldername(name))[4] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    AND storage.filename(name) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.jpg$'
    AND ponto_private.pode_enviar_evidencia_teste((storage.foldername(name))[2])
  );

COMMIT;
