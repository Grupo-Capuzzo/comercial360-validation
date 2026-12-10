import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("../../src/lib/crm/client-status.ts", import.meta.url), "utf8");
const javascript = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const status = {};
new Function("exports", javascript)(status);

test("inactive clients are red and never counted as active", () => {
  assert.equal(status.isActiveStatus("inativo"), false);
  assert.equal(status.isActiveStatus("INATIVA"), false);
  assert.match(status.statusClasses("inativo"), /rose/);
  assert.match(status.statusClasses("ATIVO"), /emerald/);
  assert.equal(status.commercialStatus({ status_cliente: "inativo", produtos: [{ status: "inativo" }] }), "inativo");
});

test("active contract remains commercial active while the global cadastro awaits confirmation", () => {
  const client = { status_cliente: "em_validacao", total_produtos_ativos: 1, produtos: [{ produto_codigo: "CONSORCIO", status: "ativo" }] };
  assert.equal(status.commercialStatus(client), "ativo");
  assert.equal(status.needsRegistrationReview(client.status_cliente), true);
  assert.equal(status.statusLabel(client.status_cliente), "Cadastro a conferir");
  assert.equal(status.commercialStatus({ status_cliente: "em_validacao", products: [], servopa_contracts: [{ status: "ATIVO" }] }), "ativo");
});

test("a global active status does not invent activity in a branch without an active visible product", () => {
  assert.equal(status.commercialStatus({ status_cliente: "ativo", produtos: [{ status: "inativo" }] }), "inativo");
  assert.equal(status.commercialStatus({ status_cliente: "ativo", produtos: [{ status: "em_validacao" }] }), "em_validacao");
  assert.equal(status.commercialStatus({ status_cliente: "ativo", produtos: [] }), "em_validacao");
});
