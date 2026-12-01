-- Enable the three CRM testers only for Capuzzo Cred and Capuzzo Assessoria.
-- Isabella's Supabase Auth invitation remains the email-confirmation gate.
DO $validate_targets$
DECLARE
  target_email text;
  target_id uuid;
BEGIN
  IF (SELECT count(*) FROM crm_scope_private.company_map
      WHERE slug IN ('cred','assessoria') AND validated_at IS NOT NULL) <> 2 THEN
    RAISE EXCEPTION 'Expected both authorized Capuzzo CRM company mappings';
  END IF;

  FOREACH target_email IN ARRAY ARRAY[
    'controladoria@grupocapuzzo.com',
    'projetos@grupocapuzzo.com',
    'isabella@grupocapuzzo.com'
  ] LOOP
    SELECT a.id INTO target_id
    FROM auth.users a
    WHERE lower(a.email)=lower(target_email);
    IF target_id IS NULL THEN
      RAISE EXCEPTION 'CRM tester is missing from Supabase Auth: %', target_email;
    END IF;
    IF target_email <> 'isabella@grupocapuzzo.com' AND NOT EXISTS (
      SELECT 1
      FROM auth.users a
      JOIN erp.portal_usuarios p ON lower(p.email)=lower(a.email) AND p.ativo=1
      WHERE lower(a.email)=lower(target_email)
        AND a.email_confirmed_at IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'CRM tester is not an active, confirmed portal account: %', target_email;
    END IF;
  END LOOP;
END $validate_targets$;

-- Isabella has an Auth invitation but no ERP portal profile yet. Keep the
-- legacy password field empty, matching the portal's normal invited-user flow.
DO $ensure_isabella_portal$
DECLARE auth_email text;
BEGIN
  SELECT lower(a.email) INTO auth_email
  FROM auth.users a
  WHERE lower(a.email)='isabella@grupocapuzzo.com';
  IF auth_email IS NULL THEN
    RAISE EXCEPTION 'Isabella invitation is missing from Supabase Auth';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM erp.portal_usuarios p WHERE lower(p.email)=auth_email
  ) THEN
    INSERT INTO erp.portal_usuarios(nome,email,senha_hash,perfil,ativo,criado_em,ultimo_login)
    VALUES('Isabella',auth_email,'','usuario',1,
      to_char(clock_timestamp(),'YYYY-MM-DD HH24:MI:SS'),'');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM erp.portal_usuarios p
    WHERE lower(p.email)=auth_email AND p.ativo=1
  ) THEN
    RAISE EXCEPTION 'Isabella portal account could not be activated';
  END IF;
END $ensure_isabella_portal$;

-- Pin Isabella's portal membership to the two approved branches only.
INSERT INTO erp.portal_usuario_empresas(usuario_id,empresa_slug)
SELECT p.id,m.slug
FROM erp.portal_usuarios p
JOIN crm_scope_private.company_map m
  ON m.slug IN ('cred','assessoria') AND m.validated_at IS NOT NULL
WHERE lower(p.email)='isabella@grupocapuzzo.com' AND p.ativo=1
ON CONFLICT (usuario_id,empresa_slug) DO NOTHING;

-- Per-company CRM entries appear in the portal for regular users.
INSERT INTO erp.portal_usuario_modulos(usuario_id,empresa_slug,modulo_id)
SELECT p.id,m.slug,'comercial'
FROM erp.portal_usuarios p
JOIN crm_scope_private.company_map m
  ON m.slug IN ('cred','assessoria') AND m.validated_at IS NOT NULL
WHERE lower(p.email) IN (
  'projetos@grupocapuzzo.com',
  'isabella@grupocapuzzo.com'
) AND p.ativo=1
ON CONFLICT (usuario_id,empresa_slug,modulo_id) DO NOTHING;

-- Projects previously received a group-level CRM shortcut. Remove it so the
-- tester enters the CRM through each authorized company instead.
DELETE FROM erp.portal_usuario_modulos m
USING erp.portal_usuarios p
WHERE p.id=m.usuario_id
  AND lower(p.email)='projetos@grupocapuzzo.com'
  AND m.empresa_slug='_grupo'
  AND m.modulo_id='crm';

-- Grant CRM read/write and personal/value visibility to the three named
-- testers. Deletion stays disabled; support retains its separate delete grant.
INSERT INTO portal_acesso.permissoes(
  usuario_id,empresa_id,modulo,pode_ler,pode_gravar,pode_excluir
)
SELECT a.id,m.empresa_id,'comercial',true,true,false
FROM auth.users a
CROSS JOIN crm_scope_private.company_map m
WHERE lower(a.email) IN (
  'controladoria@grupocapuzzo.com',
  'projetos@grupocapuzzo.com',
  'isabella@grupocapuzzo.com'
)
  AND m.slug IN ('cred','assessoria')
  AND m.validated_at IS NOT NULL
ON CONFLICT (usuario_id,empresa_id,modulo) DO UPDATE
SET pode_ler=true,pode_gravar=true,pode_excluir=false;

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
SELECT a.id,a.email,coalesce(p.nome,'Isabella'),'vendedor',true,true,true,false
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
    pode_ver_qualidade=false,
    atualizado_em=now();

