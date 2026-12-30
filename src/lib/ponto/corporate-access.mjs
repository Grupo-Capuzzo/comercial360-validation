const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function resolveCorporatePointIdentity(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { state: "indisponivel", companyId: null };
  }

  const state = value.estado;
  if (state === "sem_vinculo") return { state, companyId: null };
  if (state === "vinculo_ambiguo") return { state, companyId: null };
  if (state === "vinculado" && typeof value.empresa_id === "string" && UUID.test(value.empresa_id)) {
    return { state, companyId: value.empresa_id };
  }
  return { state: "indisponivel", companyId: null };
}
