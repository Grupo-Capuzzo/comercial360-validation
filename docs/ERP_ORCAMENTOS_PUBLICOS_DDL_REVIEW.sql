-- Aplicado ao projeto Supabase servopa-integrations em 2026-12-02.
-- Migração principal: 20261202175436_erp_orcamentos_publicos.
-- Índices FK aplicados: 20261202175816_erp_orcamentos_publicos_fk_indexes.
-- Este arquivo documenta o esquema aplicado; mudanças futuras devem ser migrações incrementais.
-- Tipos conferidos em information_schema em 2026-12-02:
--   erp.orc_orcamentos.id = integer
--   erp.portal_usuarios.id = bigint
--   erp.erp_arquivos.caminho = text, conteudo = bytea, tipo = text, tamanho = bigint.

BEGIN;

CREATE TABLE IF NOT EXISTS erp.orc_pub_lotes (
  id BIGSERIAL PRIMARY KEY,
  token_id TEXT NOT NULL UNIQUE CHECK (token_id ~ '^[0-9a-f]{64}$'),
  token_hash TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  contato_nome TEXT NOT NULL,
  contato_telefone TEXT NOT NULL,
  contato_email TEXT NOT NULL,
  whatsapp_opt_in BOOLEAN NOT NULL DEFAULT FALSE,
  whatsapp_opt_in_em TEXT,
  whatsapp_opt_in_versao TEXT NOT NULL DEFAULT '',
  whatsapp_opt_out_em TEXT,
  criado_em TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  user_agent TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS orc_pub_lotes_criado_idx ON erp.orc_pub_lotes (criado_em DESC);

CREATE TABLE IF NOT EXISTS erp.orc_pub_solicitacoes (
  id BIGSERIAL PRIMARY KEY,
  lote_id BIGINT NOT NULL REFERENCES erp.orc_pub_lotes(id) ON DELETE CASCADE,
  obra TEXT NOT NULL CHECK (obra IN ('ethernexus','grao','worldgym','outro')),
  obra_outro TEXT NOT NULL DEFAULT '',
  itens_quantidades TEXT NOT NULL,
  materiais JSONB NOT NULL,
  material_outro TEXT NOT NULL DEFAULT '',
  andares JSONB NOT NULL DEFAULT '[]'::jsonb,
  prazo_desejado DATE NOT NULL,
  prazo_explicacao TEXT NOT NULL DEFAULT '',
  urgencia TEXT NOT NULL CHECK (urgencia IN ('baixa','normal','alta','critica')),
  loja_recomendada TEXT NOT NULL DEFAULT '',
  observacoes TEXT NOT NULL DEFAULT '',
  status_interno TEXT NOT NULL DEFAULT 'triagem'
    CHECK (status_interno IN ('triagem','em_analise','cotando','preparando_resposta','encerrado')),
  etapa_publica TEXT NOT NULL DEFAULT 'recebido'
    CHECK (etapa_publica IN ('recebido','analise','cotando','preparando','disponivel','encerrado')),
  empresa_slug TEXT CHECK (empresa_slug IN ('ethernexus','grao','worldgym')),
  responsavel_id BIGINT REFERENCES erp.portal_usuarios(id) ON DELETE SET NULL,
  orcamento_id INTEGER REFERENCES erp.orc_orcamentos(id) ON DELETE SET NULL,
  resposta_publicada_texto TEXT NOT NULL DEFAULT '',
  resposta_publicada_em TEXT,
  criado_em TEXT NOT NULL,
  atualizado_em TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS orc_pub_solicitacoes_lote_idx ON erp.orc_pub_solicitacoes (lote_id, id);
CREATE INDEX IF NOT EXISTS orc_pub_solicitacoes_fila_idx ON erp.orc_pub_solicitacoes (empresa_slug, status_interno, prazo_desejado, urgencia);
CREATE INDEX IF NOT EXISTS orc_pub_solicitacoes_responsavel_idx ON erp.orc_pub_solicitacoes (responsavel_id) WHERE responsavel_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS orc_pub_solicitacoes_orcamento_idx ON erp.orc_pub_solicitacoes (orcamento_id) WHERE orcamento_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS erp.orc_pub_eventos (
  id BIGSERIAL PRIMARY KEY,
  solicitacao_id BIGINT NOT NULL REFERENCES erp.orc_pub_solicitacoes(id) ON DELETE CASCADE,
  autor_id BIGINT REFERENCES erp.portal_usuarios(id) ON DELETE SET NULL,
  tipo TEXT NOT NULL CHECK (tipo IN ('etapa','nota','interno','publicacao')),
  texto TEXT NOT NULL,
  compartilhado BOOLEAN NOT NULL DEFAULT FALSE,
  criado_em TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS orc_pub_eventos_solicitacao_idx ON erp.orc_pub_eventos (solicitacao_id, id);
CREATE INDEX IF NOT EXISTS orc_pub_eventos_autor_idx ON erp.orc_pub_eventos (autor_id) WHERE autor_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS erp.orc_pub_anexos (
  id BIGSERIAL PRIMARY KEY,
  solicitacao_id BIGINT NOT NULL REFERENCES erp.orc_pub_solicitacoes(id) ON DELETE CASCADE,
  caminho TEXT NOT NULL UNIQUE REFERENCES erp.erp_arquivos(caminho) ON DELETE CASCADE,
  nome TEXT NOT NULL,
  tipo TEXT NOT NULL DEFAULT 'application/octet-stream',
  tamanho BIGINT NOT NULL CHECK (tamanho >= 0),
  compartilhado BOOLEAN NOT NULL DEFAULT FALSE,
  compartilhado_em TEXT,
  autor_id BIGINT REFERENCES erp.portal_usuarios(id) ON DELETE SET NULL,
  criado_em TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS orc_pub_anexos_solicitacao_idx ON erp.orc_pub_anexos (solicitacao_id, id);
CREATE INDEX IF NOT EXISTS orc_pub_anexos_autor_idx ON erp.orc_pub_anexos (autor_id) WHERE autor_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS erp.orc_pub_notificacoes (
  id BIGSERIAL PRIMARY KEY,
  lote_id BIGINT NOT NULL REFERENCES erp.orc_pub_lotes(id) ON DELETE CASCADE,
  solicitacao_id BIGINT REFERENCES erp.orc_pub_solicitacoes(id) ON DELETE SET NULL,
  canal TEXT NOT NULL CHECK (canal IN ('email','whatsapp')),
  evento TEXT NOT NULL CHECK (evento IN ('recebido','resposta')),
  destinatario TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  estado TEXT NOT NULL DEFAULT 'pendente' CHECK (estado IN ('pendente','enviando','enviado','falha','ignorado')),
  idempotencia_key TEXT NOT NULL UNIQUE,
  tentativas INTEGER NOT NULL DEFAULT 0 CHECK (tentativas >= 0),
  erro TEXT,
  proxima_tentativa_em TEXT NOT NULL,
  criado_em TEXT NOT NULL,
  atualizado_em TEXT NOT NULL,
  enviado_em TEXT
);
CREATE INDEX IF NOT EXISTS orc_pub_notificacoes_fila_idx ON erp.orc_pub_notificacoes (estado, proxima_tentativa_em, id);
CREATE INDEX IF NOT EXISTS orc_pub_notificacoes_lote_idx ON erp.orc_pub_notificacoes (lote_id, criado_em);
CREATE INDEX IF NOT EXISTS orc_pub_notificacoes_solicitacao_idx ON erp.orc_pub_notificacoes (solicitacao_id) WHERE solicitacao_id IS NOT NULL;

ALTER TABLE erp.orc_pub_lotes ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp.orc_pub_solicitacoes ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp.orc_pub_eventos ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp.orc_pub_anexos ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp.orc_pub_notificacoes ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['orc_pub_lotes','orc_pub_solicitacoes','orc_pub_eventos','orc_pub_anexos','orc_pub_notificacoes'] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'erp' AND tablename = t AND policyname = t || '_erp_app'
    ) THEN
      EXECUTE format('CREATE POLICY %I ON erp.%I FOR ALL TO erp_app USING (true) WITH CHECK (true)', t || '_erp_app', t);
    END IF;
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON
  erp.orc_pub_lotes, erp.orc_pub_solicitacoes, erp.orc_pub_eventos,
  erp.orc_pub_anexos, erp.orc_pub_notificacoes TO erp_app;
GRANT USAGE, SELECT, UPDATE ON SEQUENCE
  erp.orc_pub_lotes_id_seq, erp.orc_pub_solicitacoes_id_seq,
  erp.orc_pub_eventos_id_seq, erp.orc_pub_anexos_id_seq,
  erp.orc_pub_notificacoes_id_seq TO erp_app;

COMMIT;
