-- Campos da solicitação interna e controles reversíveis do Kanban.
ALTER TABLE erp.orc_pub_solicitacoes
  ADD COLUMN IF NOT EXISTS solicitacao_hash text,
  ADD COLUMN IF NOT EXISTS arquivado_em text;

ALTER TABLE erp.orc_orcamentos
  ADD COLUMN IF NOT EXISTS arquivado_em text;

CREATE INDEX IF NOT EXISTS orc_pub_solicitacoes_assinatura_criada_idx
  ON erp.orc_pub_solicitacoes (solicitacao_hash, criado_em);

CREATE INDEX IF NOT EXISTS orc_orcamentos_ativos_idx
  ON erp.orc_orcamentos (empresa_slug, status, prazo)
  WHERE arquivado_em IS NULL;

CREATE TABLE IF NOT EXISTS erp.orc_solicitacoes_internas (
  orcamento_id integer PRIMARY KEY REFERENCES erp.orc_orcamentos(id) ON DELETE CASCADE,
  contato_nome text NOT NULL,
  contato_telefone text NOT NULL,
  contato_email text NOT NULL,
  whatsapp_opt_in boolean NOT NULL DEFAULT false,
  obra text NOT NULL CHECK (obra IN ('ethernexus', 'grao', 'worldgym', 'outro')),
  obra_outro text NOT NULL DEFAULT '',
  itens_quantidades text NOT NULL,
  materiais jsonb NOT NULL DEFAULT '[]'::jsonb,
  material_outro text NOT NULL DEFAULT '',
  andares jsonb NOT NULL DEFAULT '[]'::jsonb,
  prazo_desejado date NOT NULL,
  prazo_explicacao text NOT NULL DEFAULT '',
  urgencia text NOT NULL CHECK (urgencia IN ('baixa', 'normal', 'alta', 'critica')),
  loja_recomendada text NOT NULL DEFAULT '',
  observacoes text NOT NULL DEFAULT '',
  solicitacao_hash text NOT NULL,
  criado_em text NOT NULL
);

ALTER TABLE erp.orc_solicitacoes_internas ENABLE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS orc_solicitacoes_internas_assinatura_criada_idx
  ON erp.orc_solicitacoes_internas (solicitacao_hash, criado_em);
