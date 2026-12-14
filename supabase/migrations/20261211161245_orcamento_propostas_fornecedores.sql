-- Propostas externas reutilizam as cotações internas e o cadastro mestre do Financeiro.
-- As tabelas continuam no schema erp, protegidas pelo role do portal.

ALTER TABLE erp.orc_cotacoes
  ADD COLUMN IF NOT EXISTS compartilhada_em TEXT;

ALTER TABLE erp.orc_pub_solicitacoes
  ADD COLUMN IF NOT EXISTS cotacao_escolhida_id INTEGER;

ALTER TABLE erp.orc_pub_anexos
  ADD COLUMN IF NOT EXISTS cotacao_id INTEGER;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'erp.orc_pub_solicitacoes'::regclass
      AND conname = 'orc_pub_solicitacoes_cotacao_escolhida_id_fkey'
  ) THEN
    ALTER TABLE erp.orc_pub_solicitacoes
      ADD CONSTRAINT orc_pub_solicitacoes_cotacao_escolhida_id_fkey
      FOREIGN KEY (cotacao_escolhida_id)
      REFERENCES erp.orc_cotacoes(id) ON DELETE SET NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'erp.orc_pub_anexos'::regclass
      AND conname = 'orc_pub_anexos_cotacao_id_fkey'
  ) THEN
    ALTER TABLE erp.orc_pub_anexos
      ADD CONSTRAINT orc_pub_anexos_cotacao_id_fkey
      FOREIGN KEY (cotacao_id)
      REFERENCES erp.orc_cotacoes(id) ON DELETE RESTRICT;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS orc_pub_anexos_cotacao_idx
  ON erp.orc_pub_anexos (cotacao_id, id)
  WHERE cotacao_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS orc_pub_solicitacoes_escolhida_idx
  ON erp.orc_pub_solicitacoes (cotacao_escolhida_id)
  WHERE cotacao_escolhida_id IS NOT NULL;

-- Cada pedido externo deve ter seu próprio orçamento interno; isso isola as propostas por link.
CREATE UNIQUE INDEX IF NOT EXISTS orc_pub_solicitacoes_orcamento_unico_idx
  ON erp.orc_pub_solicitacoes (orcamento_id)
  WHERE orcamento_id IS NOT NULL;

