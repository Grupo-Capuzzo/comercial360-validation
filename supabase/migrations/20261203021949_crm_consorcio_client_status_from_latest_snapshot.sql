-- Reconcile Capuzzo Cred customer-level status to the latest Servopa customer snapshot.
-- Contract-level cancellations remain recorded in comercial_360.cliente_produtos.status.
WITH latest_ref AS (
  SELECT max(dt_snapshot) AS dt_snapshot
  FROM public.bd_clientes
),
latest_servopa_client AS (
  SELECT DISTINCT ON (nullif(regexp_replace(coalesce(b.nm_cpfcnpj_consorciado, ''), '[^0-9]', '', 'g'), ''))
    nullif(regexp_replace(coalesce(b.nm_cpfcnpj_consorciado, ''), '[^0-9]', '', 'g'), '') AS documento,
    b.qt_cotas
  FROM public.bd_clientes b
  JOIN latest_ref r ON r.dt_snapshot = b.dt_snapshot
  WHERE nullif(regexp_replace(coalesce(b.nm_cpfcnpj_consorciado, ''), '[^0-9]', '', 'g'), '') IS NOT NULL
  ORDER BY nullif(regexp_replace(coalesce(b.nm_cpfcnpj_consorciado, ''), '[^0-9]', '', 'g'), ''), b.dt_snapshot DESC
),
cred_consortium_clients AS (
  SELECT DISTINCT c.cliente_id_global, c.cpf_cnpj_normalizado
  FROM comercial_360.clientes c
  JOIN comercial_360.cliente_produtos cp USING (cliente_id_global)
  JOIN comercial_360.produtos p USING (produto_id)
  JOIN comercial_360.empresas e USING (empresa_id)
  WHERE p.codigo = 'CONSORCIO'
    AND e.codigo = 'CAPUZZO_CRED'
),
targets AS (
  SELECT cc.cliente_id_global,
         CASE WHEN s.qt_cotas > 0 THEN 'ativo'
              WHEN s.qt_cotas = 0 THEN 'inativo'
              ELSE c.status_cliente
          END AS target_status
  FROM cred_consortium_clients cc
  JOIN comercial_360.clientes c USING (cliente_id_global)
  JOIN latest_servopa_client s ON s.documento = cc.cpf_cnpj_normalizado
)
UPDATE comercial_360.clientes c
SET status_cliente = t.target_status,
    atualizado_em = now()
FROM targets t
WHERE c.cliente_id_global = t.cliente_id_global
  AND c.status_cliente IS DISTINCT FROM t.target_status;
