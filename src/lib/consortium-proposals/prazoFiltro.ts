/**
 * Prazo mínimo/máximo do cliente só seleciona ofertas: compara exclusivamente
 * o prazo disponível para contratação (prz_vda) de cada oferta. O prazo
 * original do grupo (prz_grp) nunca substitui o prazo disponível.
 */
export function prazoAtendeFiltro(
  g: { prz_vda?: number | null; prz_grp?: number | null },
  min?: number | null,
  max?: number | null,
): boolean {
  if (min == null && max == null) return true;
  const vda = Number(g.prz_vda ?? 0);
  if (!(vda > 0)) return false;
  return (min == null || vda >= min) && (max == null || vda <= max);
}

/** Consulta remota usa os mesmos limites sobre prz_vda. */
export function prazoConsultaRemota(min?: number | null, max?: number | null) {
  return { prz_vda_min: min ?? undefined, prz_vda_max: max ?? undefined };
}

