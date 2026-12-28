import { createSupabaseServerClient } from "@/lib/supabase/server";
import { parseMarkCommand } from "@/lib/ponto/contract";
import { readJson, noStore } from "@/lib/commercial/http";

type Rpc = { data: unknown; error: { code?: string; message?: string; details?: string } | null };
type PontoClient = { schema(name: string): { rpc(name: string, args: Record<string, unknown>): Promise<Rpc> } };
const headers = { ...noStore, Vary: "Cookie" };

function fail(error: unknown) {
  const message = error instanceof Error ? error.message : "ponto_unavailable";
  const known = ["invalid_mark_command","invalid_company","invalid_command_id","invalid_mark_kind","invalid_location_evidence","invalid_photo_evidence","location_state_required","photo_not_expected","photo_state_required","invalid_photo_path","photo_path_not_expected","invalid_latitude","invalid_longitude","invalid_accuracy","invalid_occurrence_time","invalid_offline_state","origin_denied","json_required","body_too_large","invalid_body"];
  return Response.json({ code: known.includes(message) ? message : "ponto_unavailable" }, { status: known.includes(message) ? 400 : 503, headers });
}

export async function GET(_request: Request, { params }: { params: Promise<{ empresa: string }> }) {
  try {
    const { empresa } = await params;
    const db = await createSupabaseServerClient();
    const { data: auth } = await db.auth.getUser();
    if (!auth.user) return Response.json({ code: "session_required" }, { status: 401, headers });
    const result = await (db as unknown as PontoClient).schema("ponto").rpc("meu_ponto", { p_empresa: empresa });
    if (result.error) return Response.json({ code: result.error.code === "42501" ? "ponto_forbidden" : "ponto_unavailable" }, { status: result.error.code === "42501" ? 403 : 503, headers });
    return Response.json(result.data, { headers });
  } catch (error) { return fail(error); }
}

export async function POST(request: Request, { params }: { params: Promise<{ empresa: string }> }) {
  try {
    const { empresa } = await params;
    const command = parseMarkCommand(await readJson(request, process.env.NODE_ENV === "production" ? "https://portal.grupocapuzzo.com.br" : undefined));
    if (command.companyId !== empresa) throw new Error("invalid_company");
    const idempotencyKey = request.headers.get("Idempotency-Key");
    if (idempotencyKey && idempotencyKey !== command.commandId) throw new Error("invalid_command_id");
    const db = await createSupabaseServerClient();
    const { data: auth } = await db.auth.getUser();
    if (!auth.user) return Response.json({ code: "session_required" }, { status: 401, headers });
    const result = await (db as unknown as PontoClient).schema("ponto").rpc("registrar_marcacao_offline", {
      p_empresa: command.companyId, p_tipo: command.kind, p_command_id: command.commandId,
      p_estado_localizacao: command.location.state, p_latitude: command.location.latitude ?? null, p_longitude: command.location.longitude ?? null, p_precisao_metros: command.location.accuracyMeters ?? null,
      p_estado_foto: command.photo.state, p_foto_caminho: command.photo.storagePath ?? null,
      p_ocorrido_em: command.occurredAt ?? null,
      p_offline: command.offline,
    });
    if (result.error) {
      const message = `${result.error.message ?? ""} ${result.error.details ?? ""}`;
      const code = result.error.code === "42501" ? "ponto_forbidden"
        : message.includes("daily_mark_exists") || result.error.code === "23505" ? "daily_mark_exists"
          : message.includes("invalid_mark_sequence") || result.error.code === "23514" ? "invalid_mark_sequence"
            : message.includes("ponto_command_conflict") || result.error.code === "40001" ? "ponto_command_conflict"
              : "mark_failed";
      const status = code === "ponto_forbidden" ? 403 : code === "mark_failed" ? 503 : 409;
      return Response.json({ code }, { status, headers });
    }
    return Response.json(result.data, { headers });
  } catch (error) { return fail(error); }
}
