import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migration = await readFile(new URL("../supabase/migrations/20261230165517_ponto_acesso_corporativo.sql", import.meta.url), "utf8");

test("corporate identity RPC resolves only caller-owned active links under RLS", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE anon NOLOGIN;
      CREATE ROLE authenticated NOLOGIN;
      CREATE SCHEMA auth;
      CREATE SCHEMA ponto;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      CREATE TABLE ponto.vinculos (usuario_id uuid NOT NULL, empresa_id uuid NOT NULL, ativo boolean NOT NULL);
      ALTER TABLE ponto.vinculos ENABLE ROW LEVEL SECURITY;
      CREATE POLICY own_active_link ON ponto.vinculos
        FOR SELECT TO authenticated
        USING (usuario_id = (SELECT auth.uid()) AND ativo IS TRUE);
      GRANT USAGE ON SCHEMA auth, ponto TO authenticated;
      GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated;
      GRANT SELECT ON ponto.vinculos TO authenticated;
      INSERT INTO ponto.vinculos VALUES
        ('11111111-1111-4111-8111-111111111111', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true),
        ('11111111-1111-4111-8111-111111111111', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', false),
        ('22222222-2222-4222-8222-222222222222', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', true),
        ('22222222-2222-4222-8222-222222222222', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', true);
    `);
    await db.exec(migration);

    await db.exec("SET ROLE authenticated");
    await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", ["11111111-1111-4111-8111-111111111111"]);
    assert.deepEqual((await db.query("SELECT ponto.identidade_corporativa() AS identity")).rows[0].identity, {
      estado: "vinculado", empresa_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    });

    await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", ["22222222-2222-4222-8222-222222222222"]);
    assert.deepEqual((await db.query("SELECT ponto.identidade_corporativa() AS identity")).rows[0].identity, {
      estado: "vinculo_ambiguo", empresa_id: null,
    });

    await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", ["33333333-3333-4333-8333-333333333333"]);
    assert.deepEqual((await db.query("SELECT ponto.identidade_corporativa() AS identity")).rows[0].identity, {
      estado: "sem_vinculo", empresa_id: null,
    });
  } finally {
    await db.close();
  }
});
