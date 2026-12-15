BEGIN;

-- Keep an audit trail when legacy free-text reasons are normalized to the
-- closed CRM list, and link every "Outro" loss to its observation note.
ALTER TABLE crm.oportunidades
  ADD COLUMN motivo_perda_nota_id uuid;

ALTER TABLE crm.notas
  ADD CONSTRAINT notas_nota_oportunidade_unique
  UNIQUE (nota_id, oportunidade_id);

DO $migration$
DECLARE
  legacy record;
  v_nota_id uuid;
  v_prefix constant text := 'Observação de encerramento (motivo Outro):';
BEGIN
  FOR legacy IN
    SELECT o.oportunidade_id, o.cliente_id_global, o.motivo_perda,
           o.criada_por_usuario_id
    FROM crm.oportunidades o
    WHERE o.motivo_perda IS NOT NULL
      AND o.motivo_perda <> ALL (ARRAY[
        'Sem resposta', 'Parcela ou valor', 'Fechou com concorrente',
        'Sem interesse', 'Crédito não aprovado', 'Contato errado', 'Outro'
      ]::text[])
    FOR UPDATE
  LOOP
    INSERT INTO crm.notas (
      cliente_id_global,
      oportunidade_id,
      conteudo,
      autor_usuario_id
    )
    VALUES (
      legacy.cliente_id_global,
      legacy.oportunidade_id,
      v_prefix || E'\nMotivo legado anterior: ' ||
        coalesce(nullif(btrim(legacy.motivo_perda), ''), '(vazio)') ||
        E'. Registro normalizado para "Outro" ao ativar a lista fechada de motivos.',
      legacy.criada_por_usuario_id
    )
    RETURNING nota_id INTO v_nota_id;

    UPDATE crm.oportunidades
    SET motivo_perda = 'Outro',
        motivo_perda_nota_id = v_nota_id,
        atualizado_em = clock_timestamp()
    WHERE oportunidade_id = legacy.oportunidade_id;
  END LOOP;

  -- Existing "Outro" values must already have a corresponding observation.
  UPDATE crm.oportunidades o
  SET motivo_perda_nota_id = (
    SELECT note.nota_id
    FROM crm.notas note
    WHERE note.oportunidade_id = o.oportunidade_id
      AND left(note.conteudo, length(v_prefix)) = v_prefix
      AND length(btrim(substr(note.conteudo, length(v_prefix) + 1))) > 0
    ORDER BY note.criado_em DESC
    LIMIT 1
  )
  WHERE o.motivo_perda = 'Outro'
    AND o.motivo_perda_nota_id IS NULL;

  IF EXISTS (
    SELECT 1 FROM crm.oportunidades
    WHERE motivo_perda = 'Outro' AND motivo_perda_nota_id IS NULL
  ) THEN
    RAISE EXCEPTION 'Existing Outro loss reason has no observation note; review before applying closed reasons';
  END IF;
END
$migration$;

ALTER TABLE crm.oportunidades
  ADD CONSTRAINT oportunidades_motivo_perda_lista_check
  CHECK (
    motivo_perda IS NULL OR motivo_perda = ANY (ARRAY[
      'Sem resposta', 'Parcela ou valor', 'Fechou com concorrente',
      'Sem interesse', 'Crédito não aprovado', 'Contato errado', 'Outro'
    ]::text[])
  );

ALTER TABLE crm.oportunidades
  ADD CONSTRAINT oportunidades_motivo_perda_nota_check
  CHECK (
    CASE
      WHEN motivo_perda = 'Outro' THEN motivo_perda_nota_id IS NOT NULL
      ELSE motivo_perda_nota_id IS NULL
    END
  );

ALTER TABLE crm.oportunidades
  ADD CONSTRAINT oportunidades_motivo_perda_nota_fk
  FOREIGN KEY (motivo_perda_nota_id, oportunidade_id)
  REFERENCES crm.notas (nota_id, oportunidade_id)
  ON DELETE RESTRICT;

CREATE OR REPLACE FUNCTION crm_scope_private.validar_nota_motivo_perda()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_conteudo text;
  v_prefix constant text := 'Observação de encerramento (motivo Outro):';
BEGIN
  IF NEW.motivo_perda = 'Outro' THEN
    SELECT n.conteudo INTO v_conteudo
    FROM crm.notas n
    WHERE n.nota_id = NEW.motivo_perda_nota_id
      AND n.oportunidade_id = NEW.oportunidade_id;

    IF v_conteudo IS NULL
       OR left(v_conteudo, length(v_prefix)) <> v_prefix
       OR length(btrim(substr(v_conteudo, length(v_prefix) + 1))) = 0 THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'CRM_OBSERVACAO_OUTRO_OBRIGATORIA';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION crm_scope_private.validar_nota_motivo_perda() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER oportunidades_validar_nota_motivo_perda
BEFORE INSERT OR UPDATE OF motivo_perda, motivo_perda_nota_id, oportunidade_id
ON crm.oportunidades
FOR EACH ROW
EXECUTE FUNCTION crm_scope_private.validar_nota_motivo_perda();

CREATE OR REPLACE FUNCTION crm_scope_private.original_crm_mover_oportunidade(p_dados jsonb)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_usuario uuid;
  v_id uuid;
  v_etapa uuid;
  v_tipo text;
  v_prob numeric;
  v_motivo text;
  v_nota_id uuid;
  v_prefix constant text := 'Observação de encerramento (motivo Outro):';
BEGIN
  IF p_dados IS NULL OR jsonb_typeof(p_dados) <> 'object'
     OR nullif(p_dados->>'oportunidade_id', '') IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'CRM_PAYLOAD_INVALIDO';
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_object_keys(p_dados) k
    WHERE k NOT IN ('oportunidade_id', 'etapa_id', 'etapa_codigo', 'motivo_perda')
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'CRM_CAMPO_NAO_PERMITIDO';
  END IF;

  v_usuario := seguranca_comercial.crm_usuario_operacional(false);
  v_id := (p_dados->>'oportunidade_id')::uuid;

  IF p_dados ? 'etapa_id' AND nullif(p_dados->>'etapa_id', '') IS NOT NULL THEN
    SELECT e.etapa_id, e.tipo, e.probabilidade_padrao
    INTO v_etapa, v_tipo, v_prob
    FROM crm.pipeline_etapas e
    WHERE e.etapa_id = (p_dados->>'etapa_id')::uuid AND e.ativo = true;
  ELSE
    SELECT e.etapa_id, e.tipo, e.probabilidade_padrao
    INTO v_etapa, v_tipo, v_prob
    FROM crm.pipeline_etapas e
    WHERE e.codigo = upper(btrim(p_dados->>'etapa_codigo')) AND e.ativo = true;
  END IF;

  IF v_etapa IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'CRM_ETAPA_INVALIDA';
  END IF;

  v_motivo := nullif(btrim(p_dados->>'motivo_perda'), '');
  v_nota_id := NULL;

  IF v_tipo = 'perdida' THEN
    IF v_motivo IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'CRM_MOTIVO_PERDA_OBRIGATORIO';
    END IF;

    IF NOT (v_motivo = ANY (ARRAY[
      'Sem resposta', 'Parcela ou valor', 'Fechou com concorrente',
      'Sem interesse', 'Crédito não aprovado', 'Contato errado', 'Outro'
    ]::text[])) THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'CRM_MOTIVO_PERDA_INVALIDO';
    END IF;

    IF v_motivo = 'Outro' THEN
      SELECT n.nota_id INTO v_nota_id
      FROM crm.notas n
      WHERE n.oportunidade_id = v_id
        AND n.autor_usuario_id IS NOT DISTINCT FROM v_usuario
        AND left(n.conteudo, length(v_prefix)) = v_prefix
        AND length(btrim(substr(n.conteudo, length(v_prefix) + 1))) > 0
      ORDER BY n.criado_em DESC
      LIMIT 1;

      IF v_nota_id IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'CRM_OBSERVACAO_OUTRO_OBRIGATORIA';
      END IF;
    END IF;
  ELSE
    v_motivo := NULL;
  END IF;

  UPDATE crm.oportunidades o
  SET etapa_id = v_etapa,
      probabilidade = v_prob,
      fechada_em = CASE WHEN v_tipo IN ('ganha', 'perdida')
        THEN coalesce(o.fechada_em, pg_catalog.clock_timestamp()) ELSE NULL END,
      motivo_perda = CASE WHEN v_tipo = 'perdida' THEN v_motivo ELSE NULL END,
      motivo_perda_nota_id = CASE WHEN v_tipo = 'perdida' THEN v_nota_id ELSE NULL END,
      atualizado_em = pg_catalog.clock_timestamp()
  WHERE o.oportunidade_id = v_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'CRM_OPORTUNIDADE_NAO_ENCONTRADA';
  END IF;

  RETURN v_id;
END;
$function$;

REVOKE ALL ON FUNCTION crm_scope_private.original_crm_mover_oportunidade(jsonb)
  FROM PUBLIC, anon, authenticated;

COMMIT;
