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
  const testMode = query.get("modo") === "teste";
  const teamMode = query.get("equipe") === "1";
  if (teamMode) {
    const inicio = day(query.get("inicio"));
    const fim = day(query.get("fim"));
    const sessionId = query.get("sessao");
    if (testMode && (!sessionId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(sessionId))) {
      return Response.json({ code: "invalid_test_session" }, { status: 400, headers });
    }
    const panel = await (db as unknown as PontoClient).schema("ponto").rpc(
      testMode ? "painel_teste" : "painel_equipe_periodo",
      testMode
        ? { p_empresa: empresa, p_inicio: inicio, p_fim: fim, p_sessao_id: sessionId }
        : { p_empresa: empresa, p_inicio: inicio, p_fim: fim },
    );
    if (panel.error || panel.data === null) return Response.json({ code: panel.error?.code === "42501" || panel.data === null ? "ponto_forbidden" : "report_unavailable" }, { status: panel.error?.code === "42501" || panel.data === null ? 403 : 503, headers });
    const data = panel.data as { colaboradores?: Array<{ nome?: string; data?: string; estado?: string; marcacoes?: Array<{ tipo: string; horario: string }> }> };
    const rows = ["modo;colaborador;data;situacao;entrada;intervalo;retorno;saida;horas_trabalhadas"];
    const states: Record<string, string> = { em_jornada: "Em jornada", em_intervalo: "Em intervalo", jornada_encerrada: "Jornada encerrada", fora_da_jornada: "Fora da jornada" };
    for (const person of data.colaboradores ?? []) {
      const times = new Map((person.marcacoes ?? []).map(mark => [mark.tipo, mark.horario]));
      let start: number | null = null;
      let worked = 0;
      for (const mark of [...(person.marcacoes ?? [])].sort((a,b) => Date.parse(a.horario) - Date.parse(b.horario))) {
        const at = Date.parse(mark.horario);
        if (mark.tipo === "entrada" || mark.tipo === "retorno") start = at;
        else if ((mark.tipo === "pausa" || mark.tipo === "saida") && start !== null) { worked += Math.max(0, Math.floor((at - start) / 60_000)); start = null; }
      }
      if (start !== null && person.data === day(null)) worked += Math.max(0, Math.floor((Date.now() - start) / 60_000));
      rows.push([testMode ? "TESTE" : "REAL", person.nome ?? "Colaborador", person.data ?? "", states[person.estado ?? ""] ?? "Fora da jornada", ...["entrada","pausa","retorno","saida"].map(kind => times.has(kind) ? new Date(times.get(kind) as string).toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" }) : "—"), `${Math.floor(worked / 60)}h${String(worked % 60).padStart(2,"0")}`].map(csv).join(";"));
    }
    return new Response(rows.join("\n"), { headers: { ...headers, "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="relatorio-equipe-ponto-${testMode ? "teste-" : ""}${inicio}-${fim}.csv"` } });
  }
  const sessionId = query.get("sessao");
  if (testMode && (!sessionId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(sessionId))) {
    return Response.json({ code: "invalid_test_session" }, { status: 400, headers });
  }
  const result = await (db as unknown as PontoClient).schema("ponto").rpc(
    testMode ? "detalhe_teste_equipe" : "detalhe_equipe",
    testMode
      ? { p_empresa: empresa, p_usuario: auth.user.id, p_inicio: day(query.get("inicio")), p_fim: day(query.get("fim")), p_sessao_id: sessionId }
      : { p_empresa: empresa, p_usuario: target, p_inicio: day(query.get("inicio")), p_fim: day(query.get("fim")) },
  );
  if (result.error) return Response.json({ code: result.error.code === "42501" ? "ponto_forbidden" : "report_unavailable" }, { status: result.error.code === "42501" ? 403 : 503, headers });
  const data = result.data as { marcacoes?: Array<{ tipo: string; registrado_em: string; ocorrido_em?: string; sincronizado_em?: string | null; offline?: boolean; protocolo: string; sessao_id?: string; evidencia?: { localizacao?: string; foto?: string }; ocorrencias?: string[] }> };
  const rows = ["modo;tipo;horario_do_evento;recebido_pelo_servidor;offline;protocolo;localizacao;foto;ocorrencias", ...(data.marcacoes ?? []).map(mark => [testMode ? "TESTE" : "REAL",mark.tipo,mark.ocorrido_em ?? mark.registrado_em,mark.sincronizado_em ?? mark.registrado_em,mark.offline ? "sim" : "não",mark.protocolo,mark.evidencia?.localizacao,mark.evidencia?.foto,(mark.ocorrencias ?? []).join(",")].map(csv).join(";"))].join("\n");
  return new Response(rows, { headers: { ...headers, "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="relatorio-ponto-${testMode ? "teste-" : ""}${day(query.get("inicio"))}.csv"` } });
}

