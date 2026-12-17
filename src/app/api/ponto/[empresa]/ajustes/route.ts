import { createSupabaseServerClient } from "@/lib/supabase/server";
import { readJson, noStore } from "@/lib/commercial/http";

type Rpc = { data: unknown; error: { code?: string; message?: string } | null };
type PontoClient = { schema(name: string): { rpc(name: string, args: Record<string, unknown>): Promise<Rpc> } };
const headers = { ...noStore, Vary: "Cookie" };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function POST(request: Request, { params }: { params: Promise<{ empresa: string }> }) {
  try {
    const { empresa } = await params;
    const body = await readJson(request, process.env.NODE_ENV === "production" ? "https://portal.grupocapuzzo.com.br" : undefined) as Record<string, unknown>;
    const db = await createSupabaseServerClient();
    const { data: auth } = await db.auth.getUser();
    if (!auth.user) return Response.json({ code: "session_required" }, { status: 401, headers });
    const client = db as unknown as PontoClient;
    const result = body.action === "decidir"
      ? typeof body.solicitacaoId === "string" && uuid.test(body.solicitacaoId) && typeof body.aprovar === "boolean"
        ? await client.schema("ponto").rpc("decidir_ajuste", { p_solicitacao: body.solicitacaoId, p_aprovar: body.aprovar, p_observacao: typeof body.observacao === "string" ? body.observacao : null })
        : null
      : typeof body.marcacaoId === "string" && uuid.test(body.marcacaoId) && typeof body.motivo === "string" && body.motivo.trim().length >= 3
        ? await client.schema("ponto").rpc("solicitar_ajuste", { p_empresa: empresa, p_marcacao: body.marcacaoId, p_motivo: body.motivo.trim() })
        : null;
    if (!result) return Response.json({ code: "invalid_adjustment" }, { status: 400, headers });
    if (result.error) return Response.json({ code: result.error.code === "42501" ? "ponto_forbidden" : "adjustment_failed" }, { status: result.error.code === "42501" ? 403 : 409, headers });
    return Response.json(result.data, { headers });
  } catch { return Response.json({ code: "adjustment_failed" }, { status: 503, headers }); }
}

