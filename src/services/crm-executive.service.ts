import { scopedRows } from "./crm-scope.client";
import type { CrmScope } from "@/lib/crm/scope";
import type { CrmExecutiveDashboardData } from "@/types/crm-executive";

export type CrmExecutiveLoadResult =
  | { ok: true; data: CrmExecutiveDashboardData }
  | { ok: false; error: string };

export async function loadCrmExecutiveDashboard(
  scope: CrmScope,
): Promise<CrmExecutiveLoadResult> {
  const result = await scopedRows<CrmExecutiveDashboardData>(scope, "executive");
  if (result.error) return { ok: false, error: result.error.message };
  if (!result.data[0]) return { ok: false, error: "crm_dashboard_unavailable" };
  return { ok: true, data: result.data[0] };
}
