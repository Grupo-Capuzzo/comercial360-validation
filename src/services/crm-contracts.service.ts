import { scopedRows } from "./crm-scope.client";
import type { CrmScope } from "@/lib/crm/scope";
import type { RegisteredContractsReport } from "@/types/crm-executive";

export type RegisteredContractsResult =
  | { ok: true; data: RegisteredContractsReport }
  | { ok: false; error: string };

export async function loadRegisteredContracts(scope: CrmScope): Promise<RegisteredContractsResult> {
  const result = await scopedRows<RegisteredContractsReport>(scope, "registered_contracts");
  if (result.error) return { ok: false, error: result.error.message };
  if (!result.data[0]) return { ok: false, error: "crm_registered_contracts_unavailable" };
  return { ok: true, data: result.data[0] };
}
