import { crmDatabaseError, requireCrmScope } from "@/services/crm-scope.server";
import { PortalError } from "@/services/portal.service";
import { uuidPattern, validScope } from "@/lib/crm/scope";

const headers = { "Cache-Control": "private, no-store", Vary: "Cookie" };
type Context = { params: Promise<{ escopo: string; clienteId: string }> };

export async function GET(_request: Request, { params }: Context) {
  try {
    const { escopo, clienteId } = await params;
    if (!validScope(escopo) || !uuidPattern.test(clienteId)) {
      throw new PortalError(400, "invalid_client_request");
    }
    const { db } = await requireCrmScope(escopo, { includeContext: false });
    const result = await db.schema("api_comercial").rpc("crm_escopo_cliente_detalhe", {
      p_escopo: escopo,
      p_cliente_id: clienteId,
    });
    if (result.error) crmDatabaseError(result.error);
    return Response.json({ data: result.data }, { headers });
  } catch (error) {
    const status = error instanceof PortalError ? error.status : 400;
    const code = error instanceof PortalError ? error.code : "client_details_unavailable";
    return Response.json({ code }, { status, headers });
  }
}
