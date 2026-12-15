import { requireCrmScope, crmDatabaseError } from "@/services/crm-scope.server";
import { PortalError } from "@/services/portal.service";
import { readKinds, actions, parsePage, validScope, type ReadKind } from "@/lib/crm/scope";
import { redactCrmTextPayload } from "@/lib/crm/redact-sensitive-text";
import { readJson } from "@/lib/commercial/http";

const headers = { "Cache-Control": "private, no-store", Vary: "Cookie" };
const requestErrors = new Set(["origin_not_configured", "origin_config_invalid", "origin_denied", "json_required", "body_required", "body_too_large", "invalid_body"]);
function failure(error: unknown) {
  if (error instanceof PortalError) return Response.json({ code: error.code }, { status: error.status, headers });
  const code = error instanceof Error && requestErrors.has(error.message) ? error.message : "crm_scope_unavailable";
  return Response.json({ code }, { status: requestErrors.has(code) ? 400 : 503, headers });
}
type Context = { params: Promise<{ escopo: string }> };
export async function GET(request: Request, { params }: Context) {
  try {
    const { escopo } = await params;
    if (!validScope(escopo)) throw new PortalError(403, "crm_scope_forbidden");
    const url = new URL(request.url);
    const kind = url.searchParams.get("kind") as ReadKind;
    if (!readKinds.includes(kind)) throw new PortalError(400, "invalid_kind");
    const page = parsePage(url.searchParams.get("page"));
    const { db, context } = await requireCrmScope(escopo, { includeContext: false });
    if (context && !context.mapped) throw new PortalError(409, "company_mapping_pending");
    if (kind === "executive") {
      const result = await db.schema("api_comercial").rpc("crm_escopo_dashboard", { p_escopo: escopo });
      if (result.error) crmDatabaseError(result.error);
      return Response.json({ rows: [result.data], next: null }, { headers });
    }
    if (kind === "ceo_summary") {
      if (escopo !== "geral") throw new PortalError(403, "crm_scope_forbidden");
      const start = url.searchParams.get("start");
      const end = url.searchParams.get("end");
      const branches = url.searchParams.getAll("branch");
      const datePattern = /^\d{4}-\d{2}-\d{2}$/;
      if ((start && !datePattern.test(start)) || (end && !datePattern.test(end))) {
        throw new PortalError(400, "invalid_dashboard_period");
      }
      const result = await db.schema("api_comercial").rpc("crm_resumo_executivo_grupo", {
        p_data_inicio: start || null,
        p_data_fim: end || null,
        p_filiais: branches.length ? branches : null,
      });
      if (result.error) crmDatabaseError(result.error);
      return Response.json({ rows: result.data ? [result.data] : [], next: null }, { headers });
    }
    if (kind === "threads") {
      const result = await db.schema("api_comercial").rpc("crm_escopo_interacoes", { p_escopo: escopo });
      if (result.error) crmDatabaseError(result.error);
      return Response.json({ rows: result.data ? [result.data] : [], next: null }, { headers });
    }
    if (kind === "registered_contracts") {
      const result = await db.schema("api_comercial").rpc("crm_escopo_contratos_registrados", { p_escopo: escopo });
      if (result.error) crmDatabaseError(result.error);
      return Response.json({ rows: [result.data], next: null }, { headers });
    }
    if (kind === "birthdays") {
      const result = await db.schema("api_comercial").rpc("crm_escopo_aniversarios", { p_escopo: escopo });
      if (result.error) crmDatabaseError(result.error);
      return Response.json({ rows: Array.isArray(result.data) ? result.data : [], next: null }, { headers });
    }
    if (kind === "notifications") {
      const result = await db.schema("api_comercial").rpc("crm_notificacoes_resumo", { p_escopo: escopo });
      if (result.error) crmDatabaseError(result.error);
      return Response.json({ rows: result.data ? [result.data] : [], next: null }, { headers });
    }
    const result = await db.schema("api_comercial").rpc("crm_escopo_consultar", { p_escopo: escopo, p_tipo: kind, p_pagina: page });
    if (result.error) crmDatabaseError(result.error);
    return Response.json(result.data, { headers });
  } catch (error) { return failure(error); }
}
export async function POST(request: Request, { params }: Context) {
  try {
    const { escopo } = await params;
    if (!validScope(escopo)) throw new PortalError(403, "crm_scope_forbidden");
    const publicOrigin = process.env.NODE_ENV === "production"
      ? "https://portal.grupocapuzzo.com.br"
      : process.env.COMMERCIAL_PUBLIC_ORIGIN;
    const body = await readJson(request, publicOrigin);
    if (!actions.some(action => action === body.action) || !body.payload || typeof body.payload !== "object" || Array.isArray(body.payload)) throw new PortalError(400, "invalid_action");
    const { db, context } = await requireCrmScope(escopo, { includeContext: false });
    if (context && (!context.mapped || !context.can_write)) {
      throw new PortalError(context.mapped ? 403 : 409, context.mapped ? "crm_write_forbidden" : "company_mapping_pending");
    }
    const payload = redactCrmTextPayload(body.payload as Record<string, unknown>);
    const result = body.action === "crm_criar_nota"
      ? await db.schema("api_comercial").rpc("crm_escopo_criar_nota", { p_escopo: escopo, p_dados: payload })
      : await db.schema("api_comercial").rpc("crm_escopo_operar", { p_escopo: escopo, p_acao: body.action, p_dados: payload });
    if (result.error) crmDatabaseError(result.error);
    return Response.json({ id: result.data }, { headers });
  } catch (error) { return failure(error); }
}
