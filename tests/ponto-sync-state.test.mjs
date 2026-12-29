import assert from "node:assert/strict";
import test from "node:test";
import { mergeHistoryMarks, photoForRegistration, photoStillPending, shouldSendWithOriginalTime, syncFailureMessage, syncStateLabel } from "../src/lib/ponto/sync-state.mjs";

const captured = {
  commandId: "11111111-1111-4111-8111-111111111111",
  kind: "entrada",
  photoState: "coletada",
  photo: new Blob(["jpeg"]),
  status: "foto_pendente",
  serverConfirmedAt: "2026-12-29T16:00:00.000Z",
  occurredAt: "2026-12-29T15:23:11.000Z",
  offline: false,
};

test("time mark can be acknowledged before the JPEG upload", () => {
  assert.deepEqual(photoForRegistration(captured), { state: "indisponivel" });
  assert.equal(photoStillPending(captured), true);
  assert.equal(syncStateLabel(false, [captured]), "Marcação recebida; foto aguardando envio");
  assert.match(syncFailureMessage("photo_upload_failed", captured), /marcação chegou ao servidor/);
  assert.equal(syncStateLabel(false, [{ ...captured, error: "Foto não enviada" }]), "Marcação recebida; foto aguardando envio");
});

test("a previously uploaded photo is attached on an idempotent mark retry", () => {
  const mark = { ...captured, uploadedPath: "user/company/teste/session/command.jpg" };
  assert.deepEqual(photoForRegistration(mark), {
    state: "coletada",
    storagePath: "ponto-evidencias/user/company/teste/session/command.jpg",
  });
  assert.equal(photoStillPending(mark), false);
});

test("history merges pending marks without duplicating a server acknowledgement", () => {
  const server = [{ id: "mark-1", command_id: captured.commandId, tipo: "entrada", registrado_em: captured.occurredAt, ocorrido_em: captured.occurredAt }];
  const olderPending = { ...captured, commandId: "22222222-2222-4222-8222-222222222222", kind: "saida", occurredAt: "2026-12-29T15:24:10.000Z", serverConfirmedAt: undefined };
  const result = mergeHistoryMarks(server, [captured, olderPending]);
  assert.equal(result.length, 2);
  assert.equal(result[0].id, "mark-1");
  assert.equal(result[0].pending, false);
  assert.equal(result[0].photoPending, true);
  assert.equal(result[1].pending, true);
  assert.equal(result[1].ocorrido_em, olderPending.occurredAt);
});

test("a server row resolves a cross-tab acknowledgement race and confirms an uploaded photo", () => {
  const server = [{
    id: "mark-1",
    command_id: captured.commandId,
    tipo: "entrada",
    registrado_em: captured.occurredAt,
    ocorrido_em: captured.occurredAt,
    evidencia: { foto: "coletada", foto_caminho: "ponto-evidencias/user/company/command.jpg" },
  }];
  const result = mergeHistoryMarks(server, [{ ...captured, serverConfirmedAt: undefined }]);
  assert.equal(result.length, 1);
  assert.equal(result[0].pending, false);
  assert.equal(result[0].photoPending, false);
});

test("API, authorization and Storage failures are not reported as offline", () => {
  assert.match(syncFailureMessage("ponto_forbidden", captured), /não autorizou/);
  assert.match(syncFailureMessage("server_error", captured), /servidor/);
  assert.match(syncFailureMessage("network_error", captured), /Sem resposta/);
});

test("a failed pending mark from a prior Brasilia day keeps its original event time on retry", () => {
  const mark = { ...captured, serverConfirmedAt: undefined, offline: false, error: "Falha anterior" };
  assert.equal(shouldSendWithOriginalTime(mark, new Date("2026-12-30T15:00:00.000Z")), true);
  assert.equal(mark.occurredAt, "2026-12-29T15:23:11.000Z");
});

test("same-day first attempts and server-confirmed photo retries keep their online semantics", () => {
  const sameDay = { ...captured, serverConfirmedAt: undefined, offline: false, error: undefined };
  assert.equal(shouldSendWithOriginalTime(sameDay, new Date("2026-12-29T16:00:00.000Z")), false);
  assert.equal(shouldSendWithOriginalTime(captured, new Date("2026-12-30T15:00:00.000Z")), false);
});

