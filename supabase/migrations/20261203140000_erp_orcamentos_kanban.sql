-- Consolida solicitações públicas e orçamentos no mesmo Kanban.
-- Destino: schema erp do projeto servopa-integrations.

ALTER TABLE erp.orc_pub_solicitacoes
  ADD COLUMN IF NOT EXISTS kanban_status TEXT;

UPDATE erp.orc_pub_solicitacoes
SET kanban_status = CASE
  WHEN etapa_publica = 'disponivel' THEN 'aprovado'
  WHEN etapa_publica = 'encerrado' AND resposta_publicada_em IS NOT NULL THEN 'aprovado'
  WHEN etapa_publica = 'encerrado' THEN 'analise'
  WHEN etapa_publica = 'preparando' THEN 'recebido'
  WHEN etapa_publica = 'cotando' THEN 'aguardando'
  WHEN etapa_publica = 'analise' THEN 'analise'
  WHEN status_interno = 'preparando_resposta' THEN 'recebido'
  WHEN status_interno = 'cotando' THEN 'aguardando'
  WHEN status_interno = 'em_analise' THEN 'analise'
  ELSE 'entrada'
END
WHERE kanban_status IS NULL;

ALTER TABLE erp.orc_pub_solicitacoes
  ALTER COLUMN kanban_status SET DEFAULT 'entrada',
  ALTER COLUMN kanban_status SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'erp.orc_pub_solicitacoes'::regclass
      AND conname = 'orc_pub_solicitacoes_kanban_status_check'
  ) THEN
    ALTER TABLE erp.orc_pub_solicitacoes
      ADD CONSTRAINT orc_pub_solicitacoes_kanban_status_check
      CHECK (kanban_status IN (
        'entrada','solicitar','solicitado','aguardando','recebido',
        'analise','ajuste','aprovado','lancado'
      ));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS orc_pub_solicitacoes_kanban_idx
  ON erp.orc_pub_solicitacoes (empresa_slug, kanban_status, prazo_desejado, urgencia);
