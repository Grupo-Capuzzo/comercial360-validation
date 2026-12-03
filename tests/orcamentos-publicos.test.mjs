import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { dataBr, isoDate, jsonArray, temAndarObrigatorio } from "../src/erp/modulos/orcamentos/solicitacao-format.ts";
import { ETAPAS, statusKanbanValido } from "../src/erp/modulos/orcamentos/etapas.ts";

test("um andar qualquer atende à regra da Ether Nexus", () => {
  assert.equal(temAndarObrigatorio("ethernexus", ["1º andar"]), true);
  assert.equal(temAndarObrigatorio("ethernexus", []), false);
  assert.equal(temAndarObrigatorio("grao", []), true);
});

test("JSON de materiais e andares permanece como lista legível", () => {
  assert.deepEqual(jsonArray(["Elétrico", "Hidráulico"]), ["Elétrico", "Hidráulico"]);
  assert.deepEqual(jsonArray('["Subsolo","1º andar"]'), ["Subsolo", "1º andar"]);
  assert.deepEqual(jsonArray("Outro material legado"), ["Outro material legado"]);
});

test("data do banco é apresentada sem deslocar o dia", () => {
  assert.equal(isoDate("2026-12-04T00:00:00.000Z"), "2026-12-04");
  assert.equal(dataBr("2026-12-04"), "04/12/2026");
});

test("quadro e acompanhamento preservam o mesmo conjunto de etapas", () => {
  assert.equal(statusKanbanValido("entrada"), true);
  assert.equal(statusKanbanValido("aprovado"), true);
  assert.equal(statusKanbanValido("etapa-inexistente"), false);
  assert.ok(ETAPAS.some(([status]) => status === "recebido"));
});

test("formulário não exige a caixa Subsolo individualmente", async () => {
  const html = await readFile(new URL("../src/erp/templates/orcamentos/publico/solicitar.html", import.meta.url), "utf8");
  const line = html.split(/\r?\n/).find((item) => item.includes('name="andar___i__"'));
  assert.ok(line);
  assert.doesNotMatch(line, /\brequired\b/);
  assert.match(html, /floors-wrap input'\)\.forEach\(x => x\.required = false\)/);
});

test("link privado mantém o token no endereço para reabrir e atualizar", async () => {
  const html = await readFile(new URL("../src/erp/templates/orcamentos/publico/acompanhar.html", import.meta.url), "utf8");
  assert.match(html, /location\.hash\.slice\(1\)/);
  assert.doesNotMatch(html, /history\.replaceState/);
});

test("acompanhamento lê o consentimento para permitir desativar avisos do WhatsApp", async () => {
  const source = await readFile(new URL("../src/erp/modulos/orcamentos/publicos.ts", import.meta.url), "utf8");
  assert.match(source, /SELECT id, whatsapp_opt_in, whatsapp_opt_out_em FROM orc_pub_lotes WHERE token_hash/);
});

test("migração aditiva preenche e valida etapa do Kanban", async () => {
  const sql = await readFile(new URL("../supabase/migrations/20261203140000_erp_orcamentos_kanban.sql", import.meta.url), "utf8");
  const db = new PGlite();
  try {
    await db.exec("CREATE SCHEMA erp");
    await db.exec("CREATE TABLE erp.orc_pub_solicitacoes (id BIGINT PRIMARY KEY, etapa_publica TEXT NOT NULL, resposta_publicada_em TEXT, status_interno TEXT NOT NULL, empresa_slug TEXT, prazo_desejado DATE, urgencia TEXT)");
    await db.exec("INSERT INTO erp.orc_pub_solicitacoes (id, etapa_publica, status_interno) VALUES (1, 'recebido', 'triagem'), (2, 'cotando', 'cotando'), (3, 'disponivel', 'preparando_resposta')");
    await db.exec(sql);
    const rows = await db.query("SELECT id, kanban_status FROM erp.orc_pub_solicitacoes ORDER BY id");
    assert.deepEqual(rows.rows.map((row) => row.kanban_status), ["entrada", "aguardando", "aprovado"]);
    await assert.rejects(db.exec("UPDATE erp.orc_pub_solicitacoes SET kanban_status = 'invalida' WHERE id = 1"));
  } finally {
    await db.close();
  }
});
