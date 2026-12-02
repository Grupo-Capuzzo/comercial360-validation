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
