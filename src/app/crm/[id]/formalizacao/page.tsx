import { PortalCrmShell } from "@/components/crm/portal-crm-shell";
import { CommercialJourneyPanel } from "@/components/commercial/journey-panel";

export default async function JourneyPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return (
    <PortalCrmShell>
      <CommercialJourneyPanel opportunity={id} />
    </PortalCrmShell>
  );
}
