import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import ts from "typescript";

const require = createRequire(import.meta.url);
function compile(source) {
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  new Function("require", "exports", js)(require, exports);
  return exports;
}
const contract = compile(await readFile(new URL("../src/lib/ponto/contract.ts", import.meta.url), "utf8"));
const valid = {
  companyId: "10000000-0000-4000-8000-000000000001",
  commandId: "20000000-0000-4000-8000-000000000001",
  kind: "entrada",
  location: { state: "coletada", latitude: -25.4284, longitude: -49.2733, accuracyMeters: 12 },
  photo: { state: "coletada", storagePath: "ponto-evidencias/40000000-0000-4000-8000-000000000001/10000000-0000-4000-8000-000000000001/20000000-0000-4000-8000-000000000001.jpg" },
};

test("contrato aceita entrada com evidências coletadas", () => {
  assert.deepEqual(contract.parseMarkCommand(valid), valid);
});
test("contrato exige estado de foto em entrada e saída", () => {
  assert.throws(() => contract.parseMarkCommand({ ...valid, photo: { state: "nao_aplicavel" } }), /photo_state_required/);
});
test("contrato proíbe foto em pausa e retorno", () => {
  assert.throws(() => contract.parseMarkCommand({ ...valid, kind: "pausa", photo: { state: "coletada" } }), /photo_not_expected/);
});
test("contrato aceita falha de GPS e câmera sem inventar coordenadas", () => {
  const command = contract.parseMarkCommand({ ...valid, location: { state: "negada" }, photo: { state: "negada" } });
  assert.equal(command.location.state, "negada");
  assert.equal(command.photo.state, "negada");
});
test("contrato exige localização em todas as marcações e caminho de foto coletada", () => {
  assert.throws(() => contract.parseMarkCommand({ ...valid, location: { state: "nao_aplicavel" } }), /location_state_required/);
  assert.throws(() => contract.parseMarkCommand({ ...valid, photo: { state: "coletada" } }), /invalid_photo_path/);
});
test("contrato recusa coordenada ou precisão inválida", () => {
  assert.throws(() => contract.parseMarkCommand({ ...valid, location: { ...valid.location, latitude: 91 } }), /invalid_latitude/);
  assert.throws(() => contract.parseMarkCommand({ ...valid, location: { ...valid.location, accuracyMeters: -1 } }), /invalid_accuracy/);
});
test("migration preserva imutabilidade, RLS e idempotência no limite do banco", async () => {
  const sql = await readFile(new URL("../tools/ponto/migrations/0001_ponto_piloto.review.sql", import.meta.url), "utf8");
  for (const expected of ["GRANT SELECT ON ponto.marcacoes, ponto.evidencias_marcacao, ponto.ocorrencias, ponto.auditoria TO authenticated", "UNIQUE (usuario_id, empresa_id, command_id)", "marcacoes_imutaveis BEFORE UPDATE OR DELETE", "ponto_command_conflict", "ponto.configuracoes_empresa", "localizacao_imprecisa", "p_foto_caminho text DEFAULT NULL"]) assert.match(sql, new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
});

