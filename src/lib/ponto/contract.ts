export const markKinds = ["entrada", "pausa", "retorno", "saida"] as const;
export type MarkKind = typeof markKinds[number];

export const evidenceStates = ["coletada", "indisponivel", "negada", "nao_aplicavel"] as const;
export type EvidenceState = typeof evidenceStates[number];

export type MarkCommand = {
  companyId: string;
  commandId: string;
  occurredAt?: string;
  offline: boolean;
  kind: MarkKind;
  location: { state: EvidenceState; latitude?: number; longitude?: number; accuracyMeters?: number };
  photo: { state: EvidenceState; storagePath?: string };
};

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

function evidence(value: unknown, name: "location" | "photo") {
  if (!isRecord(value) || !evidenceStates.includes(value.state as EvidenceState)) throw new Error(`invalid_${name}_evidence`);
  return value;
}

function validPhotoPath(value: unknown) {
  return typeof value === "string" && /^ponto-evidencias\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/(?:[0-9a-f-]{36}\.jpg|teste\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.jpg)$/i.test(value);
}

export function parseMarkCommand(value: unknown): MarkCommand {
  if (!isRecord(value)) throw new Error("invalid_mark_command");
  if (typeof value.companyId !== "string" || !uuid.test(value.companyId)) throw new Error("invalid_company");
  if (typeof value.commandId !== "string" || !uuid.test(value.commandId)) throw new Error("invalid_command_id");
  if (value.occurredAt !== undefined && (typeof value.occurredAt !== "string" || Number.isNaN(Date.parse(value.occurredAt)))) throw new Error("invalid_occurrence_time");
  if (value.offline !== undefined && typeof value.offline !== "boolean") throw new Error("invalid_offline_state");
  if (value.offline === true && value.occurredAt === undefined) throw new Error("invalid_occurrence_time");
  if (!markKinds.includes(value.kind as MarkKind)) throw new Error("invalid_mark_kind");
  const location = evidence(value.location, "location");
  const photo = evidence(value.photo, "photo");
  const photoRequired = value.kind === "entrada" || value.kind === "saida";
  if (location.state === "nao_aplicavel") throw new Error("location_state_required");
  if (!photoRequired && photo.state !== "nao_aplicavel") throw new Error("photo_not_expected");
  if (photoRequired && photo.state === "nao_aplicavel") throw new Error("photo_state_required");
  if (photo.state === "coletada" && !validPhotoPath(photo.storagePath)) throw new Error("invalid_photo_path");
  if (photo.state !== "coletada" && photo.storagePath !== undefined) throw new Error("photo_path_not_expected");
  if (location.state === "coletada") {
    if (typeof location.latitude !== "number" || !Number.isFinite(location.latitude) || location.latitude < -90 || location.latitude > 90) throw new Error("invalid_latitude");
    if (typeof location.longitude !== "number" || !Number.isFinite(location.longitude) || location.longitude < -180 || location.longitude > 180) throw new Error("invalid_longitude");
    if (typeof location.accuracyMeters !== "number" || !Number.isFinite(location.accuracyMeters) || location.accuracyMeters < 0 || location.accuracyMeters > 100000) throw new Error("invalid_accuracy");
  }
  return {
    companyId: value.companyId, commandId: value.commandId, kind: value.kind as MarkKind,
    ...(value.occurredAt !== undefined ? { occurredAt: value.occurredAt as string } : {}),
    offline: value.offline === true,
    location: { state: location.state as EvidenceState, ...(location.state === "coletada" ? { latitude: location.latitude as number, longitude: location.longitude as number, accuracyMeters: location.accuracyMeters as number } : {}) },
    photo: { state: photo.state as EvidenceState, ...(photo.state === "coletada" ? { storagePath: photo.storagePath as string } : {}) },
  };
}
