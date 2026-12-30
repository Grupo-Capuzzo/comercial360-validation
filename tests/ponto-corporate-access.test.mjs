import assert from "node:assert/strict";
import test from "node:test";
import { resolveCorporatePointIdentity } from "../src/lib/ponto/corporate-access.mjs";

const company = "eedb1f91-0f95-4072-a80c-ff216f97e8de";

test("uses only the authenticated identity's single active Ponto vínculo", () => {
  assert.deepEqual(resolveCorporatePointIdentity({ estado: "vinculado", empresa_id: company }), {
    state: "vinculado", companyId: company,
  });
});

test("lets users without a vínculo reach a clear regularization state", () => {
  assert.deepEqual(resolveCorporatePointIdentity({ estado: "sem_vinculo", empresa_id: null }), {
    state: "sem_vinculo", companyId: null,
  });
});

test("does not guess which company to use when active vínculos are ambiguous", () => {
  assert.deepEqual(resolveCorporatePointIdentity({ estado: "vinculo_ambiguo", empresa_id: null }), {
    state: "vinculo_ambiguo", companyId: null,
  });
});

test("fails closed on malformed or unexpected database responses", () => {
  assert.deepEqual(resolveCorporatePointIdentity(null), { state: "indisponivel", companyId: null });
  assert.deepEqual(resolveCorporatePointIdentity({ estado: "vinculado", empresa_id: "not-a-uuid" }), {
    state: "indisponivel", companyId: null,
  });
});
