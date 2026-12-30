-- Resolve the authenticated employee's active Ponto employer without depending
-- on Portal company/module permissions. Existing RLS on ponto.vinculos remains
-- the source of truth and only exposes the caller's own active links here.
CREATE OR REPLACE FUNCTION ponto.identidade_corporativa()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH meus_vinculos AS (
    SELECT DISTINCT empresa_id
    FROM ponto.vinculos
    WHERE usuario_id = (SELECT auth.uid())
      AND ativo IS TRUE
  ), quantidade AS (
    SELECT count(*)::integer AS total FROM meus_vinculos
  )
  SELECT jsonb_build_object(
    'estado', CASE total
      WHEN 0 THEN 'sem_vinculo'
      WHEN 1 THEN 'vinculado'
      ELSE 'vinculo_ambiguo'
    END,
    'empresa_id', CASE WHEN total = 1
      THEN (SELECT empresa_id::text FROM meus_vinculos LIMIT 1)
      ELSE NULL
    END
  )
  FROM quantidade;
$$;

REVOKE ALL ON FUNCTION ponto.identidade_corporativa() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION ponto.identidade_corporativa() TO authenticated;
