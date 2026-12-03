export const ETAPAS: [string, string, string][] = [
  ["entrada", "Entrada", "#9a9a9a"],
  ["solicitar", "Solicitar orçamento", "#8d8d8d"],
  ["solicitado", "Orçamento solicitado", "#3b82f6"],
  ["aguardando", "Aguardando retorno", "#d4a017"],
  ["recebido", "Orçamento recebido", "#e07b39"],
  ["analise", "Em análise", "#a26bd6"],
  ["ajuste", "Ajuste / complementação", "#d9534f"],
  ["aprovado", "Aprovado", "#3e9b6a"],
  ["lancado", "Lançado no contas a pagar", "#2f7d4f"],
];

export const NOME_ETAPA: Record<string, string> = Object.fromEntries(ETAPAS.map(([k, n]) => [k, n]));
export const PRIORIDADES: [string, string, string][] = [
  ["baixa", "Baixa", "#7a8a99"],
  ["normal", "Normal", "#d4a017"],
  ["alta", "Alta", "#e07b39"],
  ["critica", "Crítica", "#d9534f"],
];
export const PRIO: Record<string, [string, string]> = Object.fromEntries(PRIORIDADES.map(([k, n, c]) => [k, [n, c]]));

export function statusKanbanValido(status: unknown): status is string {
  return ETAPAS.some(([k]) => k === status);
}

