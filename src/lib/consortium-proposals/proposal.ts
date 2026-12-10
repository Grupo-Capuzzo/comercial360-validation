import type { GrupoDisponivel } from "./source-types";
import { avaliarSeguroVagas } from "./seguroVagas";
import { calcularComposicaoLance, calcParcelaPosContemplacao, valorReferenciaLance } from "./lanceProprio";

export type ProposalFilters = {
  segmento: string; modo: "credito" | "parcela"; credito: number; margem: number;
  parcelaMin: number; parcelaMax: number; prazoMin: number; prazoMax: number;
  flex: string; seguro: boolean; lanceProprio: number; lanceFipe: number; embutido: number;
};
export const initialFilters: ProposalFilters = {
  segmento: "IMOVEIS", modo: "credito", credito: 300000, margem: 10,
  parcelaMin: 0, parcelaMax: 0, prazoMin: 0, prazoMax: 0,
  flex: "TODAS", seguro: false, lanceProprio: 0, lanceFipe: 0, embutido: 0,
};
export type ProposalOpportunity = { id: string; nome: string; titulo: string };
export type SavedProposal = { id: string; versao: number; nome_cliente: string; criado_em: string; cartas: GrupoDisponivel[]; filtros: ProposalFilters; oportunidade_id: string };
export function availabilityInsurance(g: GrupoDisponivel) {
  return avaliarSeguroVagas({ grupo: g.grupo, vagasDisponiveis: g.qt_vagas, numeroConsorciados: g.qt_consorc, tipoSeguro: g.seguro });
}
export function monthlyPayment(g: GrupoDisponivel, insurance: boolean): number | null {
  const required = availabilityInsurance(g).status === "OBRIGATORIO";
  const raw = insurance || required ? g.vlr_parc_seg : g.vlr_parcela;
  return raw != null && Number.isFinite(Number(raw)) && Number(raw) > 0 ? Number(raw) : null;
}
export function issuanceError(rows: GrupoDisponivel[], filters: ProposalFilters): string | null {
  if (!rows.length || rows.length > 5) return "Selecione de uma a cinco cartas.";
  if (rows.length > 1 && filters.lanceFipe > 0) return "A emissão com Lance FIPE está disponível para carta individual nesta etapa. Para combinações com FIPE, use o gerador atual.";
  for (const g of rows) {
    if (!(Number(g.vlr_bem) > 0) || !(Number(g.prz_vda) > 0) || g.pct_adm == null) return `Dados de crédito, taxa ou prazo do grupo ${g.grupo} incompletos.`;
    if (filters.lanceFipe > 0 && (/^I/i.test(g.segmento) || !String(g.grupo).startsWith("3"))) return `O grupo ${g.grupo} não é elegível para o Lance FIPE informado. Remova o Lance FIPE ou selecione um grupo móvel iniciado por 3.`;
    const a = availabilityInsurance(g);
    if (a.status === "SEM_VAGAS") return `Grupo ${g.grupo} sem vagas disponíveis.`;
    if (a.status === "INDEFINIDO" && !filters.seguro) return `Disponibilidade do grupo ${g.grupo} não confirmada. Escolha uma carta com disponibilidade confirmada ou inclua seguro.`;
    if (monthlyPayment(g, filters.seguro) == null) return `Parcela oficial do grupo ${g.grupo} indisponível.`;
  }
  const byGroup = new Map<string, number>();
  for (const g of rows) byGroup.set(g.grupo, (byGroup.get(g.grupo) ?? 0) + 1);
  for (const g of rows) if (g.qt_vagas != null && Number(g.qt_vagas) < (byGroup.get(g.grupo) ?? 0)) return `Não há vagas suficientes no grupo ${g.grupo} para a seleção.`;
  for (const d of proposalDetails(rows, filters)) {
    if (d.lance.lanceProprioConsiderado > d.lance.valorReferenciaLance || d.lance.valorLanceParcelaPos > d.lance.valorReferenciaLance || d.lance.creditoLiquidoLiberado < 0) return `Lance superior ao saldo ou crédito disponível no grupo ${d.g.grupo}. Confira os valores.`;
  }
  return null;
}
/** Copied from lanceCombinacao.ts in the approved generator: cents distribution,
 * proportional to each bid reference, with the residual on the final card. */
export function distribuirLance(total: number, referencias: number[]): number[] {
  if (!Number.isFinite(total) || total < 0) throw new Error("Lance disponível inválido.");
  if (!referencias.length || referencias.some((r) => !Number.isFinite(r) || r <= 0)) throw new Error("Não foi possível distribuir o lance: valor de referência ausente.");
  const soma = referencias.reduce((s, r) => s + r, 0);
  const totalCentavos = Math.round(total * 100);
  let restante = totalCentavos;
  return referencias.map((r, idx) => {
    const alocado = idx === referencias.length - 1 ? restante : Math.min(restante, Math.round(totalCentavos * r / soma));
    restante -= alocado;
    return alocado / 100;
  });
}
/** Calculations reuse the approved generator; current source parcels are exact. */
export function proposalDetails(rows: GrupoDisponivel[], f: ProposalFilters) {
  const allocations = rows.length ? distribuirLance(f.lanceProprio, rows.map(g => valorReferenciaLance(g.vlr_bem, g.pct_adm).referencia)) : [];
  return rows.map((g, i) => {
    const fipeEligible = !/^I/i.test(g.segmento) && String(g.grupo).startsWith("3");
    const lance = calcularComposicaoLance({
      credito: g.vlr_bem, pct_adm: g.pct_adm, pct_lance_emb: g.pct_lance_emb,
      possuiLanceProprio: f.lanceProprio > 0, valorLanceProprio: allocations[i],
      possuiLanceFipe: f.lanceFipe > 0 && fipeEligible && rows.length === 1, valorLanceFipe: f.lanceFipe,
      possuiLanceEmbutido: f.embutido > 0, percentualLanceEmbutido: f.embutido,
    });
    const payment = monthlyPayment(g, f.seguro);
    const hasBid = f.lanceProprio > 0 || f.lanceFipe > 0 || f.embutido > 0;
    const after = hasBid ? calcParcelaPosContemplacao({ referencia: lance.valorReferenciaLance, parcela_atual: payment, lance_total: lance.valorLanceParcelaPos, prazo_total: g.prz_vda }).valor : null;
    return { g, payment, lance, after };
  });
}
export function validateFilters(value: unknown): ProposalFilters {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid_filters");
  const f = value as Record<string, unknown>;
  if (!["IMOVEIS", "AUTOMOVEIS", "MOTOCICLETAS", "CAMINHOES"].includes(String(f.segmento)) || !["credito", "parcela"].includes(String(f.modo))) throw new Error("invalid_filters");
  for (const key of ["credito", "margem", "parcelaMin", "parcelaMax", "prazoMin", "prazoMax", "lanceProprio", "lanceFipe", "embutido"]) {
    if (typeof f[key] !== "number" || !Number.isFinite(f[key]) || Number(f[key]) < 0) throw new Error("invalid_filters");
  }
  if (Number(f.margem) > 50 || Number(f.embutido) > 30 || !Number.isInteger(f.prazoMin) || !Number.isInteger(f.prazoMax) || typeof f.seguro !== "boolean" || !["TODAS", "0", "10", "20", "30", "40", "50"].includes(String(f.flex))) throw new Error("invalid_filters");
  if (f.modo === "credito" && !(Number(f.credito) > 0) || f.modo === "parcela" && !(Number(f.parcelaMax) > 0)) throw new Error("invalid_filters");
  if (Number(f.parcelaMin) > Number(f.parcelaMax) && Number(f.parcelaMax) > 0 || Number(f.prazoMin) > Number(f.prazoMax) && Number(f.prazoMax) > 0) throw new Error("invalid_filters");
  return { ...initialFilters, ...f } as ProposalFilters;
}
