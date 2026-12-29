import { createSupabaseServerClient } from "@/lib/supabase/server";
import { noStore } from "@/lib/commercial/http";

type Rpc = { data: unknown; error: { code?: string } | null };
type PontoClient = { schema(name: string): { rpc(name: string, args: Record<string, unknown>): Promise<Rpc> } };
const headers = { ...noStore, Vary: "Cookie" };

function date(value: string | null) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
  return value;
}

export async function GET(request: Request, { params }: { params: Promise<{ empresa: string }> }) {
  const { empresa } = await params;
  const query = new URL(request.url).searchParams;
  const db = await createSupabaseServerClient();
  const { data: auth } = await db.auth.getUser();
  if (!auth.user) return Response.json({ code: "session_required" }, { status: 401, headers });
  const client = db as unknown as PontoClient;
  const testMode = query.get("modo") === "teste";
  const inicio = date(query.get("inicio"));
  const fim = date(query.get("fim") ?? query.get("data") ?? query.get("inicio"));
  const sessionId = query.get("sessao");
  if (testMode && (!sessionId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(sessionId))) {
    return Response.json({ code: "invalid_test_session" }, { status: 400, headers });
  }
  const employee = query.get("colaborador");
  const result = testMode
    ? employee
      ? await client.schema("ponto").rpc("detalhe_teste_equipe", { p_empresa: empresa, p_usuario: auth.user.id, p_inicio: inicio, p_fim: fim, p_sessao_id: sessionId })
      : await client.schema("ponto").rpc("painel_teste", { p_empresa: empresa, p_inicio: inicio, p_fim: fim, p_sessao_id: sessionId })
    : employee
      ? await client.schema("ponto").rpc("detalhe_equipe", { p_empresa: empresa, p_usuario: employee, p_inicio: inicio, p_fim: fim })
      : await client.schema("ponto").rpc("painel_equipe_periodo", { p_empresa: empresa, p_inicio: inicio, p_fim: fim });
  if (result.error || result.data === null) return Response.json({ code: result.error?.code === "42501" || result.data === null ? "ponto_forbidden" : "ponto_unavailable" }, { status: result.error?.code === "42501" || result.data === null ? 403 : 503, headers });
  return Response.json({ ...(result.data as Record<string, unknown>), usuario_id: employee ?? auth.user.id }, { headers });
}


