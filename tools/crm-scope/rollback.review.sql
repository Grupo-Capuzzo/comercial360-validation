-- REVIEW ONLY. Revert application commit together with DB rollback.
-- No customer/opportunity/financial data is deleted.
BEGIN;
DO $restore$ DECLARE f record; BEGIN
 FOR f IN SELECT * FROM crm_scope_private.original_functions LOOP EXECUTE f.definition; END LOOP;
END $restore$;
DROP POLICY crm_company_read ON comercial_360.leads;
DROP POLICY crm_company_insert ON comercial_360.leads;
DROP POLICY crm_company_update ON comercial_360.leads;
DROP POLICY crm_company_products ON comercial_360.produtos;
DROP POLICY crm_company_links ON comercial_360.cliente_produtos;
DROP POLICY crm_company_clients ON comercial_360.clientes;
DROP FUNCTION api_comercial.crm_escopo_contexto(text),api_comercial.crm_escopo_consultar(text,text,integer),api_comercial.crm_escopo_operar(text,text,jsonb);
DROP INDEX comercial_360.crm_scope_lead_product;
UPDATE comercial_360.produtos p SET empresa_id=b.empresa_id,atualizado_em=b.atualizado_em
FROM crm_scope_private.rollback_product_ownership b WHERE b.produto_id=p.produto_id;
DELETE FROM portal_acesso.permissoes p USING crm_scope_private.rollback_seeded_permissions b
WHERE p.usuario_id=b.usuario_id AND p.empresa_id=b.empresa_id AND p.modulo=b.modulo
 AND p.pode_ler AND NOT p.pode_gravar;
DELETE FROM portal_acesso.empresas_portal p USING crm_scope_private.rollback_created_portal_companies b
WHERE p.empresa_id=b.empresa_id
 AND NOT EXISTS(SELECT 1 FROM portal_acesso.permissoes x WHERE x.empresa_id=p.empresa_id);
UPDATE crm_scope_private.company_map SET empresa_id=NULL,validated_at=NULL,validated_by=NULL,evidence=NULL;
DELETE FROM comercial_360.empresas e USING crm_scope_private.rollback_created_companies b
WHERE e.codigo=b.codigo
 AND NOT EXISTS(SELECT 1 FROM comercial_360.produtos p WHERE p.empresa_id=e.empresa_id)
 AND NOT EXISTS(SELECT 1 FROM portal_acesso.empresas_portal p WHERE p.empresa_id=e.empresa_id)
 AND NOT EXISTS(SELECT 1 FROM portal_acesso.permissoes p WHERE p.empresa_id=e.empresa_id);
DROP SCHEMA crm_scope_private CASCADE;
COMMIT;
