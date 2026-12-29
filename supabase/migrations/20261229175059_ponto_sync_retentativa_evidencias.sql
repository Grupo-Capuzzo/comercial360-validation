BEGIN;

-- A test sandbox must retain the device event time even when Storage or the
-- API accepted the command only on a later retry. Real marks keep server time.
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

  -- Test records are isolated and never used for payroll. Keep their original
  -- event instant regardless of whether the first request or a retry succeeds.
  v_evento_em := coalesce(p_ocorrido_em, v_recebido_em);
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

-- Keep original marks immutable: the delayed photo path is resolved from the
-- existing command ID only after Storage confirms the private object exists.
CREATE OR REPLACE FUNCTION ponto.detalhe_equipe(p_empresa uuid,p_usuario uuid,p_inicio date,p_fim date)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=''
AS $function$
DECLARE v_nome text;
BEGIN
  IF p_fim<p_inicio OR p_fim-p_inicio>93 THEN RAISE EXCEPTION 'invalid_period'; END IF;
  IF NOT ((p_usuario=(select auth.uid()) AND ponto.pode_acessar(p_empresa,false)) OR ponto.pode_acessar(p_empresa,true)) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='ponto_forbidden';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM ponto.vinculos WHERE empresa_id=p_empresa AND usuario_id=p_usuario AND ativo) THEN
    RAISE EXCEPTION 'employee_not_found';
  END IF;
  SELECT coalesce(nullif(btrim(u.nome),''),'Colaborador sem nome') INTO v_nome
  FROM auth.users a LEFT JOIN erp.portal_usuarios u ON lower(u.email)=lower(a.email) AND u.ativo=1
  WHERE a.id=p_usuario;
  RETURN jsonb_build_object(
    'nome',v_nome,
    'marcacoes',(
      WITH marks AS (
        SELECT m.*, e.estado_localizacao, e.latitude, e.longitude, e.precisao_metros,
          e.estado_foto, e.foto_caminho,
          CASE WHEN e.estado_foto='indisponivel' AND m.tipo IN ('entrada','saida') AND EXISTS (
            SELECT 1 FROM storage.objects o
            WHERE o.bucket_id='ponto-evidencias'
              AND o.name=p_usuario::text||'/'||p_empresa::text||'/'||m.command_id::text||'.jpg'
              AND o.owner=p_usuario
          ) THEN 'ponto-evidencias/'||p_usuario::text||'/'||p_empresa::text||'/'||m.command_id::text||'.jpg' END AS foto_path_recebido
        FROM ponto.marcacoes m
        LEFT JOIN ponto.evidencias_marcacao e ON e.marcacao_id=m.marcacao_id
        WHERE m.empresa_id=p_empresa AND m.usuario_id=p_usuario
          AND (coalesce(m.ocorrido_em,m.registrado_em) AT TIME ZONE 'America/Sao_Paulo')::date BETWEEN p_inicio AND p_fim
      )
      SELECT coalesce(jsonb_agg(jsonb_build_object(
        'id',m.marcacao_id,'command_id',m.command_id,'tipo',m.tipo,'registrado_em',m.registrado_em,
        'ocorrido_em',coalesce(m.ocorrido_em,m.registrado_em),'sincronizado_em',m.sincronizado_em,
        'offline',m.offline,'protocolo',m.marcacao_id,
        'evidencia',jsonb_build_object(
          'localizacao',m.estado_localizacao,'latitude',m.latitude,'longitude',m.longitude,
          'precisao_metros',m.precisao_metros,
          'foto',CASE WHEN m.foto_caminho IS NOT NULL OR m.foto_path_recebido IS NOT NULL THEN 'coletada' ELSE m.estado_foto END,
          'foto_caminho',coalesce(m.foto_caminho,m.foto_path_recebido)
        ),
        'ocorrencias',(SELECT coalesce(jsonb_agg(o.tipo),'[]'::jsonb) FROM ponto.ocorrencias o
          WHERE o.marcacao_id=m.marcacao_id
            AND NOT (o.tipo='foto_indisponivel' AND coalesce(m.foto_caminho,m.foto_path_recebido) IS NOT NULL))
      ) ORDER BY coalesce(m.ocorrido_em,m.registrado_em) DESC,m.registrado_em DESC),'[]'::jsonb)
      FROM marks m
    )
  );
END;
$function$;

REVOKE ALL ON FUNCTION ponto.detalhe_equipe(uuid,uuid,date,date) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION ponto.detalhe_equipe(uuid,uuid,date,date) TO authenticated;

-- A test history lookup must include a single session, never all test sessions.
CREATE OR REPLACE FUNCTION ponto.detalhe_teste_equipe(p_empresa uuid,p_usuario uuid,p_inicio date,p_fim date,p_sessao_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=''
AS $function$
DECLARE
  v_usuario uuid := (SELECT auth.uid());
  v_nome text;
BEGIN
  IF p_fim<p_inicio OR p_fim-p_inicio>93 THEN RAISE EXCEPTION 'invalid_period'; END IF;
  IF p_sessao_id IS NULL OR p_usuario<>v_usuario OR NOT ponto.pode_usar_modo_teste(p_empresa) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='ponto_test_forbidden';
  END IF;

  SELECT coalesce(nullif(btrim(pu.nome),''),nullif(split_part(au.email,'@',1),''),'Colaborador')
    INTO v_nome
  FROM auth.users au LEFT JOIN erp.portal_usuarios pu ON lower(pu.email)=lower(au.email) AND pu.ativo=1
  WHERE au.id=v_usuario;

  RETURN jsonb_build_object(
    'nome',coalesce(v_nome,'Colaborador'),
    'marcacoes',(
      SELECT coalesce(jsonb_agg(jsonb_build_object(
        'id',m.marcacao_id,'command_id',m.command_id,'tipo',m.tipo,'registrado_em',m.registrado_em,
        'ocorrido_em',m.ocorrido_em,'sincronizado_em',m.sincronizado_em,'offline',m.offline,
        'protocolo',m.marcacao_id,'sessao_id',m.sessao_id,
        'evidencia',jsonb_build_object(
          'localizacao',m.estado_localizacao,'latitude',m.latitude,'longitude',m.longitude,
          'precisao_metros',m.precisao_metros,
          'foto',CASE WHEN m.foto_caminho IS NOT NULL OR received.path IS NOT NULL THEN 'coletada' ELSE m.estado_foto END,
          'foto_caminho',coalesce(m.foto_caminho,received.path)
        ),
        'ocorrencias',to_jsonb(array_remove(ARRAY[
          CASE WHEN m.estado_localizacao IN ('indisponivel','negada') THEN 'localizacao_indisponivel'::text END,
          CASE WHEN m.estado_localizacao='coletada' AND m.precisao_metros>300 THEN 'localizacao_imprecisa'::text END,
          CASE WHEN m.estado_foto IN ('indisponivel','negada') AND coalesce(m.foto_caminho,received.path) IS NULL THEN 'foto_indisponivel'::text END
        ],NULL))
      ) ORDER BY m.ocorrido_em DESC,m.registrado_em DESC),'[]'::jsonb)
      FROM ponto.marcacoes_teste m
      LEFT JOIN LATERAL (
        SELECT 'ponto-evidencias/'||m.usuario_id::text||'/'||m.empresa_id::text||'/teste/'||m.sessao_id::text||'/'||m.command_id::text||'.jpg' AS path
        WHERE m.estado_foto='indisponivel' AND m.tipo IN ('entrada','saida') AND EXISTS (
          SELECT 1 FROM storage.objects o
          WHERE o.bucket_id='ponto-evidencias'
            AND o.name=m.usuario_id::text||'/'||m.empresa_id::text||'/teste/'||m.sessao_id::text||'/'||m.command_id::text||'.jpg'
            AND o.owner=m.usuario_id
        )
      ) received ON true
      WHERE m.usuario_id=v_usuario AND m.empresa_id=p_empresa AND m.sessao_id=p_sessao_id
        AND (m.ocorrido_em AT TIME ZONE 'America/Sao_Paulo')::date BETWEEN p_inicio AND p_fim
    )
  );
END;
$function$;

REVOKE ALL ON FUNCTION ponto.detalhe_teste_equipe(uuid,uuid,date,date) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION ponto.detalhe_teste_equipe(uuid,uuid,date,date,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION ponto.detalhe_teste_equipe(uuid,uuid,date,date,uuid) TO authenticated;

COMMIT;

