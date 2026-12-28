import test from "node:test";
import assert from "node:assert/strict";
import { sameDailySlot, sameQueueScope } from "../src/lib/ponto/offline-scope.mjs";

const day = value => value.slice(0, 10);
const mark = (overrides = {}) => ({
  userId: "user-1",
  companyId: "company-1",
  kind: "entrada",
  commandId: "command-1",
  occurredAt: "2026-12-28T16:00:00.000Z",
  ...overrides,
});

test("test marks never collide with the real daily queue", () => {
  assert.equal(sameQueueScope(mark({ mode: "real" }), mark({ mode: "teste", testSessionId: "session-1" })), false);
  assert.equal(sameDailySlot(mark({ mode: "real" }), mark({ mode: "teste", testSessionId: "session-1", commandId: "command-2" }), day), false);
});

test("test sessions have separate daily sequences", () => {
  const first = mark({ mode: "teste", testSessionId: "session-1" });
  const otherSession = mark({ mode: "teste", testSessionId: "session-2", commandId: "command-2" });
  const sameSession = mark({ mode: "teste", testSessionId: "session-1", commandId: "command-3" });
  assert.equal(sameDailySlot(first, otherSession, day), false);
  assert.equal(sameDailySlot(first, sameSession, day), true);
});

test("legacy queued marks remain in the real scope", () => {
  assert.equal(sameQueueScope(mark(), mark({ mode: "real", commandId: "command-2" })), true);
  assert.equal(sameQueueScope(mark(), mark({ mode: "teste", testSessionId: "session-1", commandId: "command-2" })), false);
});
