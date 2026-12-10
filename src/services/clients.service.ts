import { scopedRows } from "./crm-scope.client";
import type { Client360Row } from "@/types/database";
export type ClientsLoadResult = { ok: true; data: Client360Row[] } | { ok: false; error: { message: string; code?: string; hint?: string | null } };
export type ClientBirthdayAlert = { cliente_id_global: string; data_nascimento: string; dias_para_aniversario: number };
export type ClientDetail = {
  cliente_id_global: string;
  nome_completo: string | null;
  cpf_cnpj: string | null;
  endereco: string | null;
  pix: string | null;
  whatsapp: string | null;
  email: string | null;
  data_nascimento: string | null;
  status_cliente: string | null;
  fonte_dados: string;
  can_view_values: boolean;
  products: ClientProductLink[];
  current_positions: ClientInvestmentPosition[];
  investment_history: ClientInvestmentPosition[];
  contract_events: ClientContractEvent[];
  servopa_contracts: ServopaClientContract[];
  opportunities: ClientOpportunity[];
  leads: ClientLead[];
  portfolio_note: string;
  validation?: {
    explanation: string;
    source: string | null;
    source_status: string | null;
    collected_at: string | null;
    pending_items: { field: string | null; reason: string }[];
    next_step: string;
  };
};
export type ClientProductSource = {
  fonte: string;
  papel: string;
  sistema_origem: string;
  tabela_origem: string;
  referencia: string | null;
  status_origem: string | null;
  data_inicio: string | null;
  data_fim: string | null;
  data_vencimento: string | null;
  valor_origem: number | null;
};
export type ClientProductLink = {
  produto_id: string;
  produto_codigo: string;
  produto_nome: string;
  empresa_codigo: string;
  empresa_nome: string;
  status: string | null;
  data_inicio: string | null;
  data_fim: string | null;
  data_vencimento: string | null;
  valor_referencia: number | null;
  responsavel: string | null;
  conflito: boolean;
  fontes: ClientProductSource[];
};
export type ClientInvestmentPosition = {
  produto_codigo: string;
  produto_nome: string;
  empresa_codigo?: string;
  data_referencia: string | null;
  numero_cotas_ativas: number | null;
  valor_ativo: number | null;
  montante: number | null;
  rendimento: number | null;
  rentabilidade: number | null;
  aportes: number | null;
  saques: number | null;
  saldo_final: number | null;
  saldo_bloqueado?: number | null;
  status_origem: string | null;
  fonte: string | null;
  referencia?: string | null;
  atualizado_na_origem_em?: string | null;
  coletado_em?: string | null;
};
export type ClientContractEvent = {
  produto_codigo: string;
  produto_nome: string;
  empresa_nome: string;
  evento: string;
  data: string | null;
  status: string | null;
  valor: number | null;
  fonte: string;
  referencia: string | null;
};
export type ServopaClientContract = {
  contrato: string;
  grupo: number | null;
  cota: string | null;
  produto: string | null;
  segmento: string | null;
  status: string | null;
  data_venda: string | null;
  data_entrada: string | null;
  data_contemplacao: string | null;
  data_cancelamento: string | null;
  data_alienacao: string | null;
  credito: number | null;
  parcela: number | null;
  credito_contemplado: number | null;
  contemplado: string | null;
  alienado: string | null;
  seguro: string | null;
  flex: string | null;
  inadimplencia: { ativa: boolean | null; parcelas: number | null; valor_em_atraso: number | null; primeira_ocorrencia: string | null; ultima_ocorrencia: string | null } | null;
};
export type ClientOpportunity = {
  oportunidade_id: string;
  produto_nome: string | null;
  etapa_nome: string | null;
  etapa_tipo: string | null;
  valor_potencial: number | null;
  origem: string | null;
  proxima_acao: string | null;
  proxima_acao_em: string | null;
  previsao_fechamento: string | null;
  criado_em: string | null;
  fechada_em: string | null;
  motivo_perda: string | null;
};
export type ClientLead = {
  lead_id: string;
  produto_nome: string | null;
  status: string | null;
  origem: string | null;
  origem_tipo: string | null;
  data_entrada: string | null;
  objetivo: string | null;
  credito_desejado: string | null;
  parcela_desejada: string | null;
  interesse_simulacao: string | null;
};
export async function loadClients(scope = "geral"): Promise<ClientsLoadResult> {
  const result = await scopedRows<Client360Row>(scope, "clients");
  return result.error ? { ok: false, error: result.error } : { ok: true, data: result.data };
}
export async function loadClientBirthdays(scope = "geral") {
  const result = await scopedRows<ClientBirthdayAlert>(scope, "birthdays");
  return result.error ? [] : result.data;
}
export async function loadClientDetail(scope: string, clientId: string): Promise<{ data: ClientDetail | null; error: string | null }> {
  try {
    const response = await fetch(`/api/crm/${encodeURIComponent(scope)}/clientes/${encodeURIComponent(clientId)}`, { cache: "no-store" });
    const payload = await response.json() as { data?: ClientDetail | null; code?: string };
    if (!response.ok) return { data: null, error: payload.code ?? "client_details_unavailable" };
    return { data: payload.data ?? null, error: null };
  } catch {
    return { data: null, error: "Não foi possível carregar os dados deste cliente." };
  }
}
