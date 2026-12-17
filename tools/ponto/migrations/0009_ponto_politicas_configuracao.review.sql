-- Políticas explícitas para as tabelas administrativas; os privilégios diretos continuam revogados.
BEGIN;
CREATE POLICY vinculos_leitura_propria_ou_gestao ON ponto.vinculos FOR SELECT TO authenticated USING (usuario_id=(select auth.uid()) OR ponto.pode_acessar(empresa_id,true));
CREATE POLICY configuracoes_empresa_leitura_gestao ON ponto.configuracoes_empresa FOR SELECT TO authenticated USING (ponto.pode_acessar(empresa_id,true));
CREATE POLICY locais_autorizados_leitura_gestao ON ponto.locais_autorizados FOR SELECT TO authenticated USING (ponto.pode_acessar(empresa_id,true));
COMMIT;

