import type { CrmGroupExecutiveData } from "@/types/crm-group-executive";

type Failure = { message: string; code?: string };
type Result = { data: CrmGroupExecutiveData | null; error: Failure | null };

export async function loadCrmGroupExecutive(
  start: string,
  end: string,
  branches: string[],
): Promise<Result> {
  const params = new URLSearchParams({ kind: "ceo_summary", start, end });
  branches.forEach((branch) => params.append("branch", branch));
  try {
    const response = await fetch(`/api/crm/geral?${params.toString()}`, { cache: "no-store" });
    const result = await response.json() as { rows?: CrmGroupExecutiveData[]; code?: string };
    if (!response.ok || !Array.isArray(result.rows) || !result.rows[0]) {
      return { data: null, error: { message: result.code ?? "crm_query_failed", code: result.code } };
    }
    return { data: result.rows[0], error: null };
  } catch {
    return { data: null, error: { message: "Não foi possível carregar o resumo do grupo." } };
  }
}
