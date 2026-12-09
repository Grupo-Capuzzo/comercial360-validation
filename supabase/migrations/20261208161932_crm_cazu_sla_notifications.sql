-- Cazu captures leads 24/7; specialist SLA is measured only in the configured
-- business window. Notification delivery remains asynchronous and auditable.

CREATE SCHEMA IF NOT EXISTS crm;

CREATE TABLE IF NOT EXISTS crm.configuracao_sla (
  id smallint PRIMARY KEY CHECK (id = 1),
  timezone text NOT NULL DEFAULT 'America/Sao_Paulo',
  hora_inicio time without time zone NOT NULL DEFAULT '09:00',
  hora_fim time without time zone NOT NULL DEFAULT '18:00',
  minutos_sla_especialista integer NOT NULL DEFAULT 30 CHECK (minutos_sla_especialista > 0 AND minutos_sla_especialista <= 1440),
  dias_uteis smallint[] NOT NULL DEFAULT ARRAY[1,2,3,4,5]::smallint[],
  cazu_24h boolean NOT NULL DEFAULT true,
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT configuracao_sla_horario_valido CHECK (hora_inicio < hora_fim),
  CONSTRAINT configuracao_sla_dias_validos CHECK (dias_uteis <@ ARRAY[1,2,3,4,5,6,7]::smallint[] AND cardinality(dias_uteis) > 0)
);

INSERT INTO crm.configuracao_sla (id)
VALUES (1)
ON CONFLICT (id) DO NOTHING;

COMMENT ON TABLE crm.configuracao_sla IS
  'Configuração operacional do Comercial 360: especialistas 09:00-18:00 BRT em dias úteis; Cazu permanece 24h.';

CREATE OR REPLACE FUNCTION crm.calcular_prazo_especialista(
  p_inicio timestamptz,
  p_minutos integer DEFAULT NULL
)
RETURNS timestamptz
LANGUAGE plpgsql
STABLE
SET search_path TO ''
AS $$
DECLARE
  v_timezone text;
  v_inicio time without time zone;
  v_fim time without time zone;
  v_dias smallint[];
  v_restante integer := greatest(coalesce(p_minutos, 0), 0);
  v_local timestamp without time zone := coalesce(p_inicio, now()) AT TIME ZONE 'America/Sao_Paulo';
  v_data date;
  v_hora time without time zone;
  v_disponivel integer;
BEGIN
  SELECT c.timezone, c.hora_inicio, c.hora_fim, c.dias_uteis,
         coalesce(p_minutos, c.minutos_sla_especialista)
    INTO v_timezone, v_inicio, v_fim, v_dias, v_restante
    FROM crm.configuracao_sla c
   WHERE c.id = 1;

  IF p_inicio IS NULL THEN
    v_local := now() AT TIME ZONE coalesce(v_timezone, 'America/Sao_Paulo');
  ELSE
    v_local := p_inicio AT TIME ZONE coalesce(v_timezone, 'America/Sao_Paulo');
  END IF;

  IF v_restante <= 0 THEN
    RETURN p_inicio;
  END IF;

  LOOP
    v_data := v_local::date;
    v_hora := v_local::time;

    IF extract(isodow FROM v_data)::smallint = ANY(coalesce(v_dias, ARRAY[1,2,3,4,5]::smallint[]))
       AND v_hora >= coalesce(v_inicio, '09:00')
       AND v_hora < coalesce(v_fim, '18:00') THEN
      v_disponivel := greatest(0, floor(extract(epoch FROM (coalesce(v_fim, '18:00') - v_hora)) / 60)::integer);
      IF v_restante <= v_disponivel THEN
        RETURN (v_local + (v_restante * interval '1 minute')) AT TIME ZONE coalesce(v_timezone, 'America/Sao_Paulo');
      END IF;
      v_restante := v_restante - v_disponivel;
      v_local := (v_data + 1)::timestamp + coalesce(v_inicio, '09:00');
    ELSIF v_hora < coalesce(v_inicio, '09:00') THEN
      v_local := v_data::timestamp + coalesce(v_inicio, '09:00');
    ELSE
      v_local := (v_data + 1)::timestamp + coalesce(v_inicio, '09:00');
    END IF;
  END LOOP;
END;
$$;

COMMENT ON FUNCTION crm.calcular_prazo_especialista(timestamptz, integer) IS
  'Soma minutos de SLA apenas no horário configurado dos especialistas; a ingestão da Cazu não é bloqueada fora do expediente.';

CREATE TABLE IF NOT EXISTS crm.notificacoes_outbox (
  notificacao_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  chave_idempotencia text NOT NULL UNIQUE,
  lead_id uuid REFERENCES comercial_360.leads(lead_id) ON DELETE CASCADE,
  evento text NOT NULL,
  canal text NOT NULL CHECK (canal IN ('in_app','email','push','whatsapp')),
  estado text NOT NULL DEFAULT 'pending' CHECK (estado IN ('pending','processing','sent','failed','delegated')),
  destinatario_auth_id uuid,
  destinatario_email text,
  destinatario_telefone text,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  tentativas integer NOT NULL DEFAULT 0 CHECK (tentativas >= 0),
  proxima_tentativa_em timestamptz NOT NULL DEFAULT now(),
  enviado_em timestamptz,
  ultimo_erro text,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS notificacoes_outbox_fila_idx
  ON crm.notificacoes_outbox (estado, proxima_tentativa_em, criado_em);
CREATE INDEX IF NOT EXISTS notificacoes_outbox_lead_idx
  ON crm.notificacoes_outbox (lead_id, criado_em DESC);

ALTER TABLE crm.notificacoes_outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON crm.notificacoes_outbox FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION crm.enqueue_cazu_lead_notifications()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_due timestamptz;
  v_email text;
  v_phone text;
BEGIN
  IF NEW.origem <> 'Atendimento WhatsApp Cazu'
     OR lower(coalesce(NEW.origem_tipo, '')) <> 'hermes' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE'
     AND NEW.status IS NOT DISTINCT FROM OLD.status
     AND NEW.origem IS NOT DISTINCT FROM OLD.origem
     AND NEW.origem_tipo IS NOT DISTINCT FROM OLD.origem_tipo
     AND NEW.detalhes IS NOT DISTINCT FROM OLD.detalhes THEN
    RETURN NEW;
  END IF;

  v_due := crm.calcular_prazo_especialista(coalesce(NEW.data_entrada, NEW.criado_em, now()));
  v_email := nullif(trim(coalesce(NEW.detalhes->>'responsavel_email', '')), '');
  v_phone := nullif(trim(coalesce(NEW.detalhes->>'responsavel_telefone', '')), '');

  INSERT INTO crm.notificacoes_outbox (
    chave_idempotencia, lead_id, evento, canal, estado,
    destinatario_email, destinatario_telefone, payload, proxima_tentativa_em
  )
  SELECT
    format('cazu-lead:%s:%s', NEW.lead_id, channel),
    NEW.lead_id,
    CASE WHEN TG_OP = 'INSERT' THEN 'lead.recebido' ELSE 'lead.atualizado' END,
    channel,
    CASE WHEN channel = 'whatsapp' THEN 'delegated' ELSE 'pending' END,
    v_email,
    v_phone,
    jsonb_build_object(
      'lead_id', NEW.lead_id,
      'nome', NEW.nome,
      'origem', NEW.origem,
      'origem_tipo', NEW.origem_tipo,
      'status', NEW.status,
      'data_entrada', NEW.data_entrada,
      'sla_due_at', v_due,
      'cazu_24h', true,
      'specialist_window', '09:00-18:00 America/Sao_Paulo',
      'whatsapp_source', CASE WHEN channel = 'whatsapp' THEN 'cazu' ELSE NULL END
    ),
    now()
  FROM unnest(ARRAY['in_app','email','push','whatsapp']::text[]) AS channels(channel)
  ON CONFLICT (chave_idempotencia) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_cazu_lead_notifications ON comercial_360.leads;
CREATE TRIGGER trg_cazu_lead_notifications
AFTER INSERT OR UPDATE OF status, origem, origem_tipo, detalhes ON comercial_360.leads
FOR EACH ROW EXECUTE FUNCTION crm.enqueue_cazu_lead_notifications();

REVOKE ALL ON FUNCTION crm.enqueue_cazu_lead_notifications() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION api_comercial.crm_notificacoes_resumo(p_escopo text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_config jsonb;
  v_counts jsonb;
BEGIN
  PERFORM crm_scope_private.context(p_escopo);

  SELECT jsonb_build_object(
    'timezone', c.timezone,
    'hora_inicio', c.hora_inicio,
    'hora_fim', c.hora_fim,
    'minutos_sla_especialista', c.minutos_sla_especialista,
    'dias_uteis', c.dias_uteis,
    'cazu_24h', c.cazu_24h
  ) INTO v_config
  FROM crm.configuracao_sla c WHERE c.id = 1;

  SELECT coalesce(jsonb_object_agg(canal, total), '{}'::jsonb)
    INTO v_counts
    FROM (
      SELECT canal, count(*)::integer AS total
        FROM crm.notificacoes_outbox
       WHERE estado = 'pending'
       GROUP BY canal
    ) q;

  RETURN jsonb_build_object(
    'configuracao', coalesce(v_config, '{}'::jsonb),
    'pendentes', coalesce(v_counts, '{}'::jsonb),
    'whatsapp_delegado', (SELECT count(*)::integer FROM crm.notificacoes_outbox WHERE canal = 'whatsapp' AND estado = 'delegated'),
    'atualizado_em', now()
  );
END;
$$;

REVOKE ALL ON FUNCTION api_comercial.crm_notificacoes_resumo(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION api_comercial.crm_notificacoes_resumo(text) TO authenticated;
