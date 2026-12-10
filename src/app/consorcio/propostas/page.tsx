import { AppShell } from "@/components/layout/app-shell";
import { ProposalGenerator } from "@/components/consortium-proposals/proposal-generator";
import { requireCrmScope } from "@/services/crm-scope.server";

export default async function ProposalPage({ searchParams }: { searchParams: Promise<{ scope?: string; oportunidade?: string }> }) {
  const params = await searchParams;
  const { context } = await requireCrmScope(params.scope ?? "cred");
  return <AppShell crm={context}><ProposalGenerator scope={context.scope} opportunityId={params.oportunidade ?? ""} canWrite={context.can_write} /></AppShell>;
}
