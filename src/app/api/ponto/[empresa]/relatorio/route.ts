import { createSupabaseServerClient } from "@/lib/supabase/server";
import { noStore } from "@/lib/commercial/http";

type Rpc = { data: unknown; error: { code?: string } | null };
type PontoClient = { schema(name: string): { rpc(name: string, args: Record<string, unknown>): Promise<Rpc> } };
const headers = { ...noStore, Vary: "Cookie" };
const day = (value: string | null) => value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
const csv = (value: unknown) => `"${String(value ?? "").replaceAll('"','""')}"`;

export async function GET(request: Request, { params }: { params: Promise<{ empresa: string }> }) {
  const { empresa } = await params; const query = new URL(request.url).searchParams; const db = await createSupabaseServerClient(); const { data: auth } = await db.auth.getUser();
  if (!auth.user) return Response.json({ code: "session_required" }, { status: 401, headers });
  const target = query.get("colaborador") ?? auth.user.id;
  const result = await (db as unknown as PontoClient).schema("ponto").rpc("detalhe_equipe", { p_empresa: empresa, p_usuario: target, p_inicio: day(query.get("inicio")), p_fim: day(query.get("fim")) });
  if (result.error) return Response.json({ code: result.error.code === "42501" ? "ponto_forbidden" : "report_unavailable" }, { status: result.error.code === "42501" ? 403 : 503, headers });
  const data = result.data as { marcacoes?: Array<{ tipo: string; registrado_em: string; ocorrido_em?: string; sincronizado_em?: string | null; offline?: boolean; protocolo: string; evidencia?: { localizacao?: string; foto?: string }; ocorrencias?: string[] }> };
  const rows = ["tipo;horario_do_evento;recebido_pelo_servidor;offline;protocolo;localizacao;foto;ocorrencias", ...(data.marcacoes ?? []).map(mark => [mark.tipo,mark.ocorrido_em ?? mark.registrado_em,mark.sincronizado_em ?? mark.registrado_em,mark.offline ? "sim" : "não",mark.protocolo,mark.evidencia?.localizacao,mark.evidencia?.foto,(mark.ocorrencias ?? []).join(",")].map(csv).join(";"))].join("\n");
  return new Response(rows, { headers: { ...headers, "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="relatorio-ponto-${day(query.get("inicio"))}.csv"` } });
}
