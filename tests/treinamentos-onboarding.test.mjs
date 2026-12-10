import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { sanitizeManual } from "../tools/erp/importar_onboarding.mjs";
import { catalogoTreinamentos, MANUAIS } from "../src/erp/treinamentos/catalogo.ts";

test("leitor remove conteúdo executável e preserva fotos e índice do manual", () => {
  const original = `<html><head><script src="https://bad.test/a.js"></script><link rel="stylesheet" href="https://bad.test/a.css"></head><body onload="alert(1)"><form action="https://bad.test"><input name="dado"></form><iframe src="https://bad.test"></iframe><img src="data:image/png;base64,aW1hZ2U=" onerror="alert(2)"><a href="#rotina">Rotina</a><a href="javascript:alert(3)">Ação</a><a href="https://ajuda.omie.com.br/">Ajuda</a><section id="rotina"><h1>Conciliação diária</h1></section></body></html>`;
  const sanitized = sanitizeManual(original);
  assert.doesNotMatch(sanitized, /<script|<form|<iframe|onload=|onerror=|javascript:|bad\.test/i);
  assert.match(sanitized, /data:image\/png;base64,aW1hZ2U=/);
  assert.match(sanitized, /href="#rotina" target="_self"/);
  assert.match(sanitized, /href="https:\/\/ajuda\.omie\.com.br\/" target="_blank" rel="noopener noreferrer"/);
  assert.match(sanitized, /Conciliação diária/);
});

test("BPO só aparece no catálogo da Terceiriza e onboarding institucional é comum", () => {
  const cred = catalogoTreinamentos(["cred"]);
  const bpo = catalogoTreinamentos(["terceiriza"]);
  assert.ok(cred.some((t) => t.manual_id === "grupo"));
  assert.ok(!cred.some((t) => t.manual_id === "amyna-bp-engenharia"));
  assert.ok(bpo.some((t) => t.manual_id === "amyna-bp-engenharia"));
  assert.ok(bpo.some((t) => t.manual_id === "quattro-odontologia"));
  assert.ok(bpo.some((t) => t.manual_id === "061-mktg"));
  assert.ok(!MANUAIS.some((m) => m.empresa_slug === "grao"));
});

test("todos os manuais publicados preservam conteúdo sem scripts e sem Grão institucional", async () => {
  assert.equal(MANUAIS.length, 7);
  for (const manual of MANUAIS) {
    const html = await readFile(new URL(`../src/erp/templates/treinamentos/manuais/${manual.id}.html`, import.meta.url), "utf8");
    assert.ok(html.length > 1000);
    assert.doesNotMatch(html, /<script\b|\son(?:click|load|error)\s*=/i);
    if (manual.id === "grupo") assert.doesNotMatch(html, /Grão/);
  }
});
