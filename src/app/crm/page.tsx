import { AppShell } from "@/components/layout/app-shell";
import { CrmWorkspace } from "@/components/crm/crm-workspace";
import { requireCrmScope } from "@/services/crm-scope.server";
export default async function CRMPage({
  searchParams,
}: {
  searchParams: Promise<{ scope?: string | string[] }>;
}) {
  const params = await searchParams;
  const scope = typeof params.scope === "string" ? params.scope : "geral";
  const { context } = await requireCrmScope(scope);
  return <AppShell crm={context}><CrmWorkspace key={context.scope} context={context} /></AppShell>;
}
