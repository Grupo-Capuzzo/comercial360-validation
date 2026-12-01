-- Extend full CRM access to the three approved testers across all validated scopes.
DO $validate_scope$
BEGIN
  IF (SELECT count(*) FROM crm_scope_private.company_map
      WHERE validated_at IS NOT NULL) <> 7 THEN
    RAISE EXCEPTION 'Expected all seven validated CRM company scopes before granting full tester access';
  END IF;
END $validate_scope$;

INSERT INTO erp.portal_usuario_empresas(usuario_id,empresa_slug)
SELECT p.id,m.slug
FROM erp.portal_usuarios p
CROSS JOIN crm_scope_private.company_map m
WHERE lower(p.email)='isabella@grupocapuzzo.com'
  AND p.ativo=1 AND m.validated_at IS NOT NULL
ON CONFLICT (usuario_id,empresa_slug) DO NOTHING;

INSERT INTO erp.portal_usuario_modulos(usuario_id,empresa_slug,modulo_id)
SELECT p.id,m.slug,'comercial'
FROM erp.portal_usuarios p
CROSS JOIN crm_scope_private.company_map m
WHERE lower(p.email) IN (
  'projetos@grupocapuzzo.com',
  'isabella@grupocapuzzo.com'
) AND p.ativo=1 AND m.validated_at IS NOT NULL
ON CONFLICT (usuario_id,empresa_slug,modulo_id) DO NOTHING;

INSERT INTO erp.portal_usuario_modulos(usuario_id,empresa_slug,modulo_id)
SELECT p.id,'_grupo','crm'
FROM erp.portal_usuarios p
WHERE lower(p.email) IN (
  'projetos@grupocapuzzo.com',
  'isabella@grupocapuzzo.com'
) AND p.ativo=1
ON CONFLICT (usuario_id,empresa_slug,modulo_id) DO NOTHING;

INSERT INTO portal_acesso.permissoes(
  usuario_id,empresa_id,modulo,pode_ler,pode_gravar,pode_excluir
)
SELECT a.id,m.empresa_id,'comercial',true,true,true
FROM auth.users a
CROSS JOIN crm_scope_private.company_map m
WHERE lower(a.email) IN (
  'controladoria@grupocapuzzo.com',
  'projetos@grupocapuzzo.com',
  'isabella@grupocapuzzo.com'
) AND m.validated_at IS NOT NULL
ON CONFLICT (usuario_id,empresa_id,modulo) DO UPDATE
SET pode_ler=true,pode_gravar=true,pode_excluir=true;

INSERT INTO comercial_360.crm_usuarios(auth_user_id,perfil,ativo)
SELECT a.id,'operador',true
FROM auth.users a
WHERE lower(a.email) IN (
  'controladoria@grupocapuzzo.com',
  'projetos@grupocapuzzo.com',
  'isabella@grupocapuzzo.com'
)
ON CONFLICT (auth_user_id) DO UPDATE
SET perfil='operador',ativo=true,atualizado_em=now();

INSERT INTO seguranca_comercial.usuarios(
  auth_user_id,email,nome,perfil,ativo,
  pode_ver_dados_pessoais,pode_ver_valores,pode_ver_qualidade
)
SELECT a.id,a.email,coalesce(p.nome,'Isabella'),'vendedor',true,true,true,true
FROM auth.users a
LEFT JOIN erp.portal_usuarios p ON lower(p.email)=lower(a.email)
WHERE lower(a.email) IN (
  'controladoria@grupocapuzzo.com',
  'projetos@grupocapuzzo.com',
  'isabella@grupocapuzzo.com'
)
ON CONFLICT (auth_user_id) DO UPDATE
SET email=EXCLUDED.email,
    nome=coalesce(EXCLUDED.nome,seguranca_comercial.usuarios.nome),
    perfil='vendedor',
    ativo=true,
    pode_ver_dados_pessoais=true,
    pode_ver_valores=true,
    pode_ver_qualidade=true,
    atualizado_em=now();

