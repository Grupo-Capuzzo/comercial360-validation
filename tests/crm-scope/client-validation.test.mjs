import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

test("client validation explains D4 fallback, keeps active contract and enforces access", async () => {
  const db = await PGlite.create();
  const client = "50000000-0000-4000-8000-000000000001";
  const user = "10000000-0000-4000-8000-000000000001";
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated;
      CREATE SCHEMA auth; CREATE SCHEMA api_comercial; CREATE SCHEMA crm_scope_private;
      CREATE SCHEMA comercial_360; CREATE SCHEMA integracao_d4; CREATE SCHEMA qualidade_dados;
      GRANT USAGE ON SCHEMA api_comercial TO anon, authenticated;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$
        SELECT nullif(current_setting('request.jwt.claim.sub', true),'')::uuid
      $$;
      CREATE FUNCTION crm_scope_private.context(scope text) RETURNS jsonb LANGUAGE plpgsql AS $$
      BEGIN
        IF scope <> 'cred' OR auth.uid() IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='crm_scope_forbidden'; END IF;
        RETURN '{}'::jsonb;
      END; $$;
      CREATE FUNCTION crm_scope_private.client_access(client uuid, scope text) RETURNS boolean LANGUAGE sql AS $$
        SELECT client = '${client}'::uuid AND scope = 'cred'
      $$;
      CREATE FUNCTION api_comercial.crm_escopo_cliente_detalhe(scope text, client uuid) RETURNS jsonb LANGUAGE sql AS $$
        SELECT jsonb_build_object('status_cliente','em_validacao','products',jsonb_build_array(jsonb_build_object('status','ativo','produto_codigo','CONSORCIO')))
      $$;
      CREATE TABLE comercial_360.clientes(cliente_id_global uuid, cpf_cnpj_normalizado text);
      CREATE TABLE integracao_d4.registros_raw(registro_raw_id uuid, cliente_id_global uuid, cpf_normalizado text, fonte_codigo text, payload jsonb, ultima_coleta_em timestamptz);
      CREATE TABLE qualidade_dados.pendencias(cliente_id_global uuid, entidade text, campo text, motivo text);
      CREATE VIEW qualidade_dados.v_pendencias_qualidade AS SELECT * FROM qualidade_dados.pendencias;
      INSERT INTO comercial_360.clientes VALUES('${client}','11111111111');
      INSERT INTO integracao_d4.registros_raw VALUES('${client}','${client}','11111111111','D4_STATUS_CLIENTES','{"status_calculado":"sem contrato calculável"}','2026-12-10T14:00:00Z');
      INSERT INTO qualidade_dados.pendencias VALUES('${client}','contrato','produto','outside_scope_issue');
    `);
    await db.exec(await readFile(new URL("../../supabase/migrations/20261210142958_crm_client_validation_context.sql", import.meta.url), "utf8"));
    await assert.rejects(() => db.query("select api_comercial.crm_escopo_cliente_status('cred',$1)", [client]), error => error.code === "42501");
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [user]);
    await db.exec("SET ROLE authenticated");
    const { rows } = await db.query("select api_comercial.crm_escopo_cliente_status('cred',$1) result", [client]);
    assert.equal(rows[0].result.products[0].status, "ativo");
    assert.equal(rows[0].result.status_cliente, "em_validacao");
    assert.match(rows[0].result.validation.explanation, /sem contrato calculável/);
    assert.equal(rows[0].result.validation.source, "D4_STATUS_CLIENTES");
    assert.deepEqual(rows[0].result.validation.pending_items, []);
    await assert.rejects(() => db.query("select api_comercial.crm_escopo_cliente_status('ethernexus',$1)", [client]), error => error.code === "42501");
    await assert.rejects(() => db.query("select api_comercial.crm_escopo_cliente_status('cred',$1)", [user]), error => error.code === "42501");
    await db.exec("RESET ROLE; SET ROLE anon");
    await assert.rejects(() => db.query("select api_comercial.crm_escopo_cliente_status('cred',$1)", [client]), error => error.code === "42501");
  } finally { await db.close(); }
});
