import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migration = await readFile(new URL("../supabase/migrations/20261228155333_ponto_jornada_diaria_offline.sql", import.meta.url), "utf8");
const storageMigration = await readFile(new URL("../supabase/migrations/20261228183923_ponto_storage_upload_authorization.sql", import.meta.url), "utf8");
const testModeMigration = await readFile(new URL("../supabase/migrations/20261228214025_ponto_modo_teste_isolado.sql", import.meta.url), "utf8");
const syncMigration = await readFile(new URL("../supabase/migrations/20261229175059_ponto_sync_retentativa_evidencias.sql", import.meta.url), "utf8");
const usuario = "68c4c5c8-d378-4969-b4e5-551ef7e1124c";
const empresa = "eedb1f91-0f95-4072-a80c-ff216f97e8de";

const schema = `
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE SCHEMA auth;
CREATE SCHEMA comercial_360;
CREATE SCHEMA erp;
CREATE SCHEMA ponto;
CREATE SCHEMA storage;
CREATE TYPE ponto.tipo_marcacao AS ENUM ('entrada','pausa','retorno','saida');
CREATE TYPE ponto.estado_evidencia AS ENUM ('coletada','indisponivel','negada','nao_aplicavel');
CREATE TYPE ponto.tipo_ocorrencia AS ENUM ('foto_indisponivel','localizacao_indisponivel','localizacao_imprecisa','local_nao_autorizado');
CREATE TABLE auth.users (id uuid primary key, email text not null);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb,'{}'::jsonb) $$;
CREATE TABLE comercial_360.empresas (empresa_id uuid primary key);
CREATE TABLE erp.portal_usuarios (email text, nome text, ativo integer);
CREATE TABLE storage.objects (bucket_id text not null, name text not null, owner uuid);
CREATE FUNCTION storage.foldername(text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$ SELECT string_to_array($1,'/') $$;
CREATE FUNCTION storage.filename(text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT split_part($1,'/',array_length(string_to_array($1,'/'),1)) $$;
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
GRANT INSERT ON storage.objects TO authenticated;
GRANT USAGE ON SCHEMA ponto TO authenticated;
GRANT USAGE ON SCHEMA storage TO authenticated;
CREATE TABLE ponto.vinculos (usuario_id uuid not null, empresa_id uuid not null, ativo boolean not null default true);
CREATE TABLE ponto.marcacoes (
  marcacao_id uuid primary key default gen_random_uuid(), usuario_id uuid not null, empresa_id uuid not null,
  tipo ponto.tipo_marcacao not null, command_id uuid not null, command_payload jsonb not null,
  registrado_em timestamptz not null default clock_timestamp(), criado_em timestamptz not null default clock_timestamp(),
  piloto boolean not null default true, unique(usuario_id,empresa_id,command_id)
);
CREATE TABLE ponto.evidencias_marcacao (
  marcacao_id uuid primary key, estado_localizacao ponto.estado_evidencia not null, latitude numeric,
  longitude numeric, precisao_metros numeric, estado_foto ponto.estado_evidencia not null, foto_caminho text
);
CREATE TABLE ponto.ocorrencias (marcacao_id uuid not null, tipo ponto.tipo_ocorrencia not null);
CREATE TABLE ponto.auditoria (empresa_id uuid not null, ator_id uuid, evento text not null, recurso text not null, recurso_id uuid, dados jsonb not null);
CREATE TABLE ponto.escalas (
  escala_id uuid, usuario_id uuid, empresa_id uuid, vigente_de date, vigente_ate date,
  carga_diaria_minutos integer, dias_semana smallint[]
);
CREATE TABLE ponto.configuracoes_empresa (empresa_id uuid, precisao_maxima_metros numeric);
CREATE TABLE ponto.locais_autorizados (empresa_id uuid, ativo boolean, latitude numeric, longitude numeric, raio_metros numeric);
CREATE FUNCTION ponto.pode_acessar(uuid,boolean) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT $1 IS NOT NULL $$;
CREATE FUNCTION ponto.bloquear_alteracao() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'immutable'; END $$;
CREATE TRIGGER marcacoes_imutaveis BEFORE UPDATE OR DELETE ON ponto.marcacoes FOR EACH ROW EXECUTE FUNCTION ponto.bloquear_alteracao();
`;

function dayInBrazil(date) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  const item = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${item.year}-${item.month}-${item.day}`;
}

async function register(db, {
  type, commandId, occurredAt, offline = true, photo = "indisponivel", photoPath = null,
  location = "indisponivel", latitude = null, longitude = null, accuracy = null,
}) {
  const result = await db.query(`
    SELECT (ponto.registrar_marcacao_offline(
      $1::uuid,$2::ponto.tipo_marcacao,$3::uuid,$4::ponto.estado_evidencia,
      $5::numeric,$6::numeric,$7::numeric,$8::ponto.estado_evidencia,$9::text,$10::timestamptz,$11::boolean
    )).*
  `, [empresa, type, commandId, location, latitude, longitude, accuracy, photo, photoPath, occurredAt, offline]);
  return result.rows[0];
}

test("migration preserves legacy marks and enforces daily states using Brasilia-day event time", async () => {
  const db = new PGlite();
  try {
    await db.exec(schema);
    await db.exec(`
      INSERT INTO auth.users(id,email) VALUES ('${usuario}','projetos@grupocapuzzo.com');
      INSERT INTO comercial_360.empresas(empresa_id) VALUES ('${empresa}');
      INSERT INTO ponto.vinculos(usuario_id,empresa_id) VALUES ('${usuario}','${empresa}');
      INSERT INTO ponto.marcacoes(usuario_id,empresa_id,tipo,command_id,command_payload,registrado_em)
      VALUES
        ('${usuario}','${empresa}','entrada','c50f9f6e-5a6a-40ac-98be-b2f562327f80','{}','2026-12-18T16:19:03Z'),
        ('${usuario}','${empresa}','entrada','7dea9ac1-debe-4ba5-8f8a-3395daf6ec10','{}','2026-12-18T16:17:49Z'),
        ('${usuario}','${empresa}','entrada','11111111-1111-4111-8111-111111111111','{}',
          ((date_trunc('day',now() AT TIME ZONE 'America/Sao_Paulo') - interval '1 day') AT TIME ZONE 'America/Sao_Paulo'));
    `);
    await db.exec(migration);
    await db.exec(storageMigration);
    await db.exec(testModeMigration);
    await db.exec(syncMigration);
    await db.query(`SELECT set_config('request.jwt.claim.sub',$1,false)`, [usuario]);

    const preserved = await db.query(`
      SELECT count(*)::int AS total,
        count(*) FILTER (WHERE (registrado_em AT TIME ZONE 'America/Sao_Paulo')::date='2026-12-18')::int AS historical_duplicates,
        count(*) FILTER (WHERE ocorrido_em IS NULL AND sincronizado_em IS NULL AND offline=false)::int AS unchanged_legacy
      FROM ponto.marcacoes WHERE usuario_id=$1::uuid AND empresa_id=$2::uuid
    `, [usuario, empresa]);
    assert.equal(preserved.rows[0].total, 3);
    assert.equal(preserved.rows[0].historical_duplicates, 2);
    assert.equal(preserved.rows[0].unchanged_legacy, 3);

    const before = (await db.query("SELECT ponto.meu_ponto($1::uuid) AS data", [empresa])).rows[0].data;
    assert.equal(before.estado, "fora_da_jornada");
    assert.deepEqual(before.opcoes, ["entrada"]);
    assert.ok(before.pendencias.some(item => item.ultima_marcacao === "entrada"));

    const now = Date.now();
    const times = [now - 240_000, now - 180_000, now - 120_000, now - 60_000].map(value => new Date(value).toISOString());
    const entryId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const entryPhoto = `ponto-evidencias/${usuario}/${empresa}/${entryId}.jpg`;
    await db.query("INSERT INTO storage.objects(bucket_id,name,owner) VALUES ('ponto-evidencias',$1,$2::uuid)", [entryPhoto.slice("ponto-evidencias/".length), usuario]);

    const entry = await register(db, { type: "entrada", commandId: entryId, occurredAt: times[0], photo: "coletada", photoPath: entryPhoto, location: "coletada", latitude: -23.5, longitude: -46.6, accuracy: 12 });
    const entryRetry = await register(db, { type: "entrada", commandId: entryId, occurredAt: times[0], photo: "coletada", photoPath: entryPhoto, location: "coletada", latitude: -23.5, longitude: -46.6, accuracy: 12 });
    assert.equal(entry.marcacao_id, entryRetry.marcacao_id, "same command is idempotent");
    let today = (await db.query("SELECT ponto.meu_ponto($1::uuid) AS data", [empresa])).rows[0].data;
    assert.equal(today.estado, "em_jornada");
    assert.deepEqual(today.opcoes, ["pausa", "saida"]);
    assert.ok(Math.abs(Date.parse(today.marcacoes[0].ocorrido_em) - Date.parse(entry.ocorrido_em)) < 1000);

    await assert.rejects(register(db, { type: "entrada", commandId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", occurredAt: times[0] }), error => error.code === "23505");
    await register(db, { type: "pausa", commandId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", occurredAt: times[1], photo: "nao_aplicavel" });
    today = (await db.query("SELECT ponto.meu_ponto($1::uuid) AS data", [empresa])).rows[0].data;
    assert.equal(today.estado, "em_intervalo");
    assert.deepEqual(today.opcoes, ["retorno"]);

    await register(db, { type: "retorno", commandId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", occurredAt: times[2], photo: "nao_aplicavel" });
    today = (await db.query("SELECT ponto.meu_ponto($1::uuid) AS data", [empresa])).rows[0].data;
    assert.equal(today.estado, "em_jornada");
    assert.deepEqual(today.opcoes, ["saida"]);

    const exitId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    const exitPhoto = `ponto-evidencias/${usuario}/${empresa}/${exitId}.jpg`;
    await db.query("INSERT INTO storage.objects(bucket_id,name,owner) VALUES ('ponto-evidencias',$1,$2::uuid)", [exitPhoto.slice("ponto-evidencias/".length), usuario]);
    const exit = await register(db, { type: "saida", commandId: exitId, occurredAt: times[3], photo: "coletada", photoPath: exitPhoto });
    today = (await db.query("SELECT ponto.meu_ponto($1::uuid) AS data", [empresa])).rows[0].data;
    assert.equal(today.estado, "jornada_encerrada");
    assert.deepEqual(today.opcoes, []);
    await assert.rejects(register(db, { type: "saida", commandId: "ffffffff-ffff-4fff-8fff-ffffffffffff", occurredAt: times[3] }), error => error.code === "23505");

    const details = (await db.query("SELECT ponto.detalhe_equipe($1::uuid,$2::uuid,(now() AT TIME ZONE 'America/Sao_Paulo')::date,(now() AT TIME ZONE 'America/Sao_Paulo')::date) AS data", [empresa, usuario])).rows[0].data;
    assert.equal(details.marcacoes.find(item => item.id === entry.marcacao_id).evidencia.foto_caminho, entryPhoto);
    assert.equal(details.marcacoes.find(item => item.id === exit.marcacao_id)?.evidencia?.foto, "coletada");

    const oldDay = new Date(now - 48 * 60 * 60_000);
    const oldEventDay = dayInBrazil(oldDay);
    const originalEvent = new Date(`${oldEventDay}T09:30:00-03:00`).toISOString();
    const late = await register(db, { type: "entrada", commandId: "12121212-1212-4212-8212-121212121212", occurredAt: originalEvent, offline: true });
    assert.equal(late.offline, true);
    assert.equal(new Date(late.ocorrido_em).toISOString(), originalEvent);
    assert.ok(Date.parse(late.sincronizado_em) >= Date.parse(late.ocorrido_em));
    await assert.rejects(register(db, { type: "entrada", commandId: "13131313-1313-4313-8313-131313131313", occurredAt: originalEvent, offline: true }), error => error.code === "23505");

    const concurrentDay = dayInBrazil(new Date(now - 4 * 24 * 60 * 60_000));
    const concurrentEvent = new Date(`${concurrentDay}T08:00:00-03:00`).toISOString();
    const concurrentResults = await Promise.allSettled([
      register(db, { type: "entrada", commandId: "14141414-1414-4414-8414-141414141414", occurredAt: concurrentEvent, offline: true }),
      register(db, { type: "entrada", commandId: "15151515-1515-4515-8515-151515151515", occurredAt: concurrentEvent, offline: true }),
    ]);
    assert.equal(concurrentResults.filter(result => result.status === "fulfilled").length, 1);
    assert.equal(concurrentResults.filter(result => result.status === "rejected" && result.reason.code === "23505").length, 1);
    const concurrentCount = await db.query(`
      SELECT count(*)::int AS qtd FROM ponto.marcacoes
      WHERE usuario_id=$1::uuid AND empresa_id=$2::uuid
        AND tipo='entrada' AND (ocorrido_em AT TIME ZONE 'America/Sao_Paulo')::date=$3::date
    `, [usuario, empresa, concurrentEvent]);
    assert.equal(concurrentCount.rows[0].qtd, 1);

    const count = await db.query("SELECT count(*)::int AS qtd FROM ponto.marcacoes WHERE usuario_id=$1::uuid AND empresa_id=$2::uuid", [usuario, empresa]);
    assert.equal(count.rows[0].qtd, 9, "legacy rows, current-day flow, late offline event and one concurrent winner remain distinct");

    await db.exec("SET ROLE authenticated");
    await db.query("SELECT set_config('request.jwt.claim.sub',$1,true)", [usuario]);
    const access = await db.query(`
      SELECT ponto_private.pode_enviar_evidencia($1) AS own_company,
        ponto_private.pode_enviar_evidencia('00000000-0000-0000-0000-000000000000') AS other_company,
        has_table_privilege('authenticated','ponto.vinculos','SELECT') AS can_read_links
    `, [empresa]);
    assert.equal(access.rows[0].own_company, true);
    assert.equal(access.rows[0].other_company, false);
    assert.equal(access.rows[0].can_read_links, false);
    await db.query(`
      INSERT INTO storage.objects(bucket_id,name,owner)
      VALUES ('ponto-evidencias',$1,$2::uuid)
    `, [`${usuario}/${empresa}/policy-probe.jpg`, usuario]);
    await assert.rejects(
      db.query(`INSERT INTO storage.objects(bucket_id,name,owner)
        VALUES ('ponto-evidencias',$1,$2::uuid)`,
      [`${usuario}/00000000-0000-0000-0000-000000000000/blocked.jpg`, usuario]),
      error => error.code === "42501",
    );
    await db.exec("RESET ROLE");

    await db.query("SELECT set_config('request.jwt.claims',$1,false)", [JSON.stringify({ sub: usuario, email: "projetos@grupocapuzzo.com" })]);
    const testSession = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
    const otherTestSession = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb";
    const testCommand = "cccccccc-3333-4333-8333-cccccccccccc";
    const testEvent = new Date(Date.now() - 120_000).toISOString();
    const testResult = await db.query(`
      SELECT (ponto.registrar_marcacao_teste(
        $1::uuid,$2::uuid,'entrada'::ponto.tipo_marcacao,$3::uuid,
        'indisponivel'::ponto.estado_evidencia,NULL,NULL,NULL,
        'indisponivel'::ponto.estado_evidencia,NULL,$4::timestamptz,false
      )).*`, [empresa, testSession, testCommand, testEvent]);
    const testRetry = await db.query(`
      SELECT (ponto.registrar_marcacao_teste(
        $1::uuid,$2::uuid,'entrada'::ponto.tipo_marcacao,$3::uuid,
        'indisponivel'::ponto.estado_evidencia,NULL,NULL,NULL,
        'indisponivel'::ponto.estado_evidencia,NULL,$4::timestamptz,false
      )).*`, [empresa, testSession, testCommand, testEvent]);
    assert.equal(testRetry.rows[0].marcacao_id, testResult.rows[0].marcacao_id, "test command retry stays idempotent");
    assert.equal(new Date(testResult.rows[0].ocorrido_em).toISOString(), testEvent, "test mode retains the original event time after a delayed send");

    const testPhotoName = `${usuario}/${empresa}/teste/${testSession}/${testCommand}.jpg`;
    await db.query("INSERT INTO storage.objects(bucket_id,name,owner) VALUES ('ponto-evidencias',$1,$2::uuid)", [testPhotoName, usuario]);
    await db.query(`
      SELECT (ponto.registrar_marcacao_teste(
        $1::uuid,$2::uuid,'entrada'::ponto.tipo_marcacao,$3::uuid,
        'indisponivel'::ponto.estado_evidencia,NULL,NULL,NULL,
        'indisponivel'::ponto.estado_evidencia,NULL,$4::timestamptz,false
      )).*`, [empresa, otherTestSession, "dddddddd-4444-4444-8444-dddddddddddd", testEvent]);
    const testDetail = (await db.query(`
      SELECT ponto.detalhe_teste_equipe($1::uuid,$2::uuid,$3::date,$3::date,$4::uuid) AS data
    `, [empresa, usuario, dayInBrazil(new Date(testEvent)), testSession])).rows[0].data;
    const recoveredPhotoMark = testDetail.marcacoes.find(item => item.command_id === testCommand);
    assert.equal(testDetail.marcacoes.length, 1, "test detail is limited to the selected isolated session");
    assert.equal(recoveredPhotoMark.evidencia.foto, "coletada", "a later Storage upload is resolved from its command ID");
    assert.equal(recoveredPhotoMark.evidencia.foto_caminho, `ponto-evidencias/${testPhotoName}`);

    const realDetail = (await db.query(`
      SELECT ponto.detalhe_equipe($1::uuid,$2::uuid,$3::date,$3::date) AS data
    `, [empresa, usuario, dayInBrazil(new Date(times[0]))])).rows[0].data;
    assert.ok(realDetail.marcacoes.every(item => typeof item.command_id === "string"), "real details expose the stable command association without changing original rows");
  } finally {
    await db.close();
  }
});

