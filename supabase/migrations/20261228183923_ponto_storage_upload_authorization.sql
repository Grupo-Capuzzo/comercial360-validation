-- Keep the private evidence bucket and authorize uploads through the
-- authenticated user's own active company link without granting table reads.
BEGIN;

CREATE SCHEMA IF NOT EXISTS ponto_private;
REVOKE ALL ON SCHEMA ponto_private FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA ponto_private TO authenticated;

CREATE OR REPLACE FUNCTION ponto_private.pode_enviar_evidencia(p_empresa_id text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path=''
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM ponto.vinculos AS v
    WHERE v.usuario_id=(SELECT auth.uid())
      AND v.empresa_id::text=p_empresa_id
      AND v.ativo
  );
$function$;

REVOKE ALL ON FUNCTION ponto_private.pode_enviar_evidencia(text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION ponto_private.pode_enviar_evidencia(text)
  TO authenticated;

DROP POLICY IF EXISTS ponto_evidencia_upload ON storage.objects;
CREATE POLICY ponto_evidencia_upload ON storage.objects
FOR INSERT TO authenticated
WITH CHECK (
  bucket_id='ponto-evidencias'
  AND (storage.foldername(name))[1]=(SELECT auth.uid()::text)
  AND ponto_private.pode_enviar_evidencia((storage.foldername(name))[2])
);

COMMIT;

