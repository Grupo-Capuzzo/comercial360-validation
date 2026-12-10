import { requireCrmScope } from "@/services/crm-scope.server";
import { PortalError } from "@/services/portal.service";
import { readJson } from "@/lib/commercial/http";
import { uuidPattern, validScope } from "@/lib/crm/scope";
import { validateFilters, issuanceError } from "@/lib/consortium-proposals/proposal";
import type { GrupoDisponivel } from "@/lib/consortium-proposals/source-types";

const headers = { "Cache-Control": "private, no-store", Vary: "Cookie" };
function fail(error: unknown) {
  if (error instanceof PortalError) return Response.json({ code: error.code }, { status: error.status, headers });
  const message = error instanceof Error ? error.message : "unavailable";
  const known = ["invalid_filters", "invalid_cards", "invalid_opportunity", "origin_denied", "body_too_large", "json_required", "invalid_body"];
  return Response.json({ code: known.includes(message) ? message : "proposal_unavailable" }, { status: known.includes(message) ? 400 : 503, headers });
}
function scopeFrom(request: Request) {
  const scope = new URL(request.url).searchParams.get("scope") ?? "cred";
  if (!validScope(scope)) throw new PortalError(403, "crm_scope_forbidden");
  return scope;
}
export async function GET(request: Request) {
  try {
    const scope = scopeFrom(request);
    const { db } = await requireCrmScope(scope);
    const url = new URL(request.url);
    const raw = url.searchParams.get("filters");
    if (!raw) {
      const result = await db.schema("api_comercial").rpc("consorcio_contexto", { p_escopo: scope });
      if (result.error) throw new PortalError(result.error.code === "42501" ? 403 : 503, "proposal_context_unavailable");
      return Response.json(result.data, { headers });
    }
    if (raw.length > 4000) throw new Error("invalid_filters");
    const filters = validateFilters(JSON.parse(raw));
    const result = await db.schema("api_comercial").rpc("consorcio_ofertas", { p_escopo: scope, p_filtros: filters });
    if (result.error) throw new PortalError(result.error.code === "42501" ? 403 : 503, "proposal_availability_unavailable");
    return Response.json(result.data, { headers });
  } catch (error) { return fail(error); }
}
export async function POST(request: Request) {
  try {
    const scope = scopeFrom(request);
    const body = await readJson(request, process.env.NODE_ENV === "production" ? "https://portal.grupocapuzzo.com.br" : undefined);
    const filters = validateFilters(body.filters);
    const ids = body.ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > 5 || ids.some(id => typeof id !== "string" || !/^\d{1,18}$/.test(id)) || new Set(ids).size !== ids.length) throw new Error("invalid_cards");
    if (typeof body.opportunity !== "string" || !uuidPattern.test(body.opportunity) || typeof body.requestId !== "string" || !uuidPattern.test(body.requestId)) throw new Error("invalid_opportunity");
    const { db, context } = await requireCrmScope(scope);
    if (!context.can_write) throw new PortalError(403, "crm_write_forbidden");
    const fresh = await db.schema("api_comercial").rpc("consorcio_ofertas", { p_escopo: scope, p_filtros: filters, p_ids: ids });
    if (fresh.error || fresh.data?.rows?.length !== ids.length) throw new PortalError(409, "availability_changed");
    const reason = issuanceError(fresh.data.rows as GrupoDisponivel[], filters);
    if (reason) return Response.json({ code: "issuance_blocked", message: reason }, { status: 409, headers });
    const result = await db.schema("api_comercial").rpc("consorcio_salvar", {
      p_escopo: scope, p_oportunidade: body.opportunity, p_requisicao: body.requestId, p_ids: ids, p_filtros: filters,
    });
    if (result.error) {
      const conflict = /availability_changed|idempotency_conflict|no_vacancies|insurance_unavailable/.test(result.error.message);
      throw new PortalError(result.error.code === "42501" ? 403 : conflict ? 409 : 503, conflict ? "availability_changed" : "proposal_save_unavailable");
    }
    return Response.json(result.data, { headers });
  } catch (error) { return fail(error); }
}
