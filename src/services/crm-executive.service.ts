import { scopedRows } from "./crm-scope.client";
import type { CrmScope } from "@/lib/crm/scope";
import type { CrmExecutiveDashboardData } from "@/types/crm-executive";
import type { CrmNotificationSummary } from "@/types/crm-executive";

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

export async function loadCrmNotificationSummary(
  scope: CrmScope,
): Promise<{ ok: true; data: CrmNotificationSummary } | { ok: false; error: string }> {
  const result = await scopedRows<CrmNotificationSummary>(scope, "notifications");
  if (result.error || !result.data[0]) return { ok: false, error: result.error?.message ?? "crm_notifications_unavailable" };
  return { ok: true, data: result.data[0] };
}
