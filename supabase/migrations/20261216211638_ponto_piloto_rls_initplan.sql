-- PONTO PILOTO — correção de desempenho das políticas RLS.
-- Aplicada no projeto servopa-integrations em 16/12/2026.
BEGIN;

CREATE OR REPLACE FUNCTION ponto.pode_acessar(p_empresa uuid, p_gestao boolean DEFAULT false)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT (select auth.uid()) IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM ponto.vinculos v
       WHERE v.usuario_id = (select auth.uid()) AND v.empresa_id = p_empresa AND v.ativo
         AND (NOT p_gestao OR v.papel IN ('gestor_ponto','rh_ponto'))
     );
$$;

DROP POLICY marcacoes_proprias_leitura ON ponto.marcacoes;
CREATE POLICY marcacoes_proprias_leitura ON ponto.marcacoes FOR SELECT TO authenticated
  USING (usuario_id = (select auth.uid()) OR ponto.pode_acessar(empresa_id, true));

DROP POLICY evidencias_por_marcacao_autorizada ON ponto.evidencias_marcacao;
CREATE POLICY evidencias_por_marcacao_autorizada ON ponto.evidencias_marcacao FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM ponto.marcacoes m WHERE m.marcacao_id = evidencias_marcacao.marcacao_id AND (m.usuario_id = (select auth.uid()) OR ponto.pode_acessar(m.empresa_id, true))));

DROP POLICY ocorrencias_proprias_ou_gestao ON ponto.ocorrencias;
CREATE POLICY ocorrencias_proprias_ou_gestao ON ponto.ocorrencias FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM ponto.marcacoes m WHERE m.marcacao_id = ocorrencias.marcacao_id AND (m.usuario_id = (select auth.uid()) OR ponto.pode_acessar(m.empresa_id, true))));

COMMIT;

