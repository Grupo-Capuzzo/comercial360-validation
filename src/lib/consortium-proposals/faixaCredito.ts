/**
 * Faixa de crédito da busca: exatamente a tolerância configurada, sem
 * ampliação silenciosa. pct = 0 → crédito exato.
 */
export function faixaCreditoBusca(refCredito: number, pct: number): { min: number; max: number } {
  const p = Math.max(0, Number(pct) || 0);
  return { min: refCredito * (1 - p / 100), max: refCredito * (1 + p / 100) };
}

export function creditoNaFaixa(vlrBem: number, refCredito: number, pct: number): boolean {
  const { min, max } = faixaCreditoBusca(refCredito, pct);
  const v = Number(vlrBem);
  return Number.isFinite(v) && v >= min - 0.5 && v <= max + 0.5;
}

/** Filtra cartas pelo(s) crédito(s) informado(s); sem crédito, mantém tudo. Nunca devolve cartas fora da faixa. */
export function filtrarPorCreditos<T extends { vlr_bem?: unknown }>(rows: T[], creditos: number[], pct: number): T[] {
  if (creditos.length === 0) return rows;
  return rows.filter((r) => creditos.some((c) => creditoNaFaixa(Number(r.vlr_bem ?? NaN), c, pct)));
}

