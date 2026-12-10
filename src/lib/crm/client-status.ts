type StatusProduct = { status?: string | null };
type ClientStatusSource = {
  status_cliente?: string | null;
  total_produtos_ativos?: number;
  produtos?: unknown;
  products?: StatusProduct[];
  servopa_contracts?: StatusProduct[];
};

export function normalizedStatus(value: string | null | undefined): string {
  return (value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase().replace(/[\s-]+/g, "_");
}

export function isActiveStatus(value: string | null | undefined): boolean {
  return ["ativo", "ativa", "active"].includes(normalizedStatus(value));
}

export function isInactiveStatus(value: string | null | undefined): boolean {
  return ["inativo", "inativa", "inactive", "cancelado", "cancelada", "encerrado", "encerrada", "estornado", "estornada"].includes(normalizedStatus(value));
}

export function statusLabel(value: string | null | undefined): string {
  const status = normalizedStatus(value);
  const labels: Record<string, string> = {
    ativo: "Ativo", ativa: "Ativa", active: "Ativo", inativo: "Inativo", inativa: "Inativa", inactive: "Inativo",
    em_validacao: "Cadastro a conferir", bloqueado: "Bloqueado", cancelado: "Cancelado", cancelada: "Cancelada",
    encerrado: "Encerrado", encerrada: "Encerrada", estornado: "Estornado", estornada: "Estornada",
  };
  return labels[status] ?? (value?.replace(/_/g, " ") || "Sem confirmação");
}

export function statusClasses(value: string | null | undefined): string {
  if (isInactiveStatus(value) || normalizedStatus(value) === "bloqueado") return "bg-rose-50 text-rose-700 ring-rose-600/20";
  if (isActiveStatus(value)) return "bg-emerald-50 text-emerald-700 ring-emerald-600/20";
  return "bg-amber-50 text-amber-800 ring-amber-600/20";
}

/** Commercial activity is based only on products visible in the current scope. */
export function commercialStatus(client: ClientStatusSource): string {
  const products = Array.isArray(client.produtos) ? client.produtos as StatusProduct[] : client.products ?? [];
  const statuses = [...products, ...(client.servopa_contracts ?? [])].map(product => product.status);
  if (Number(client.total_produtos_ativos ?? 0) > 0 || statuses.some(isActiveStatus)) return "ativo";
  if (statuses.length > 0 && statuses.every(isInactiveStatus)) return "inativo";
  // A global status cannot prove that a product is active in a branch scope.
  if (statuses.length === 0 && isInactiveStatus(client.status_cliente)) return "inativo";
  return "em_validacao";
}

export function needsRegistrationReview(value: string | null | undefined): boolean {
  return normalizedStatus(value) === "em_validacao";
}
