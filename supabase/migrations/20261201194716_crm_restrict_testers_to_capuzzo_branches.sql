DO $validate_scope$
BEGIN
  IF (SELECT count(*) FROM crm_scope_private.company_map
      WHERE slug IN ('cred','assessoria') AND validated_at IS NOT NULL) <> 2 THEN
    RAISE EXCEPTION 'Expected both authorized Capuzzo CRM company mappings';
  END IF;
END $validate_scope$;

DELETE FROM portal_acesso.permissoes p
USING auth.users a
WHERE p.usuario_id=a.id
  AND lower(a.email) IN (
    'controladoria@grupocapuzzo.com',
    'projetos@grupocapuzzo.com',
    'isabella@grupocapuzzo.com'
  )
  AND p.modulo='comercial'
  AND NOT EXISTS (
    SELECT 1 FROM crm_scope_private.company_map m
    WHERE m.empresa_id=p.empresa_id
      AND m.slug IN ('cred','assessoria')
      AND m.validated_at IS NOT NULL
  );
