
CREATE TABLE IF NOT EXISTS erp.portal_agenda_google_tokens (
  usuario_id bigint PRIMARY KEY REFERENCES erp.portal_usuarios(id) ON DELETE CASCADE,
  google_email text NOT NULL,
  tokens_cifrados text NOT NULL,
  atualizado_em text NOT NULL DEFAULT to_char(now() AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM-DD HH24:MI:SS'),
  CONSTRAINT portal_agenda_google_tokens_email_chk CHECK (length(trim(google_email)) > 0),
  CONSTRAINT portal_agenda_google_tokens_cipher_chk CHECK (length(tokens_cifrados) > 0)
);

ALTER TABLE erp.portal_agenda_google_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp.portal_agenda_google_tokens FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE erp.portal_agenda_google_tokens FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA erp TO erp_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE erp.portal_agenda_google_tokens TO erp_app;
CREATE POLICY portal_agenda_google_tokens_erp_app
  ON erp.portal_agenda_google_tokens FOR ALL TO erp_app
  USING (true) WITH CHECK (true);

COMMENT ON TABLE erp.portal_agenda_google_tokens IS
  'Credenciais OAuth criptografadas da agenda Google conectada a cada usuário do Portal. A tabela é acessada somente pelo backend do Portal.';
