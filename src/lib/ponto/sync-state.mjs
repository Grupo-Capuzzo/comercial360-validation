export function photoForRegistration(mark) {
  if (mark.photoState !== "coletada") return { state: mark.photoState };
  if (!mark.photo) return { state: "indisponivel" };
  if (mark.uploadedPath) return { state: "coletada", storagePath: `ponto-evidencias/${mark.uploadedPath}` };
  // The work-time event is registered first. The local Blob remains queued
  // until the private Storage upload is acknowledged.
  return { state: "indisponivel" };
}

export function photoStillPending(mark) {
  return mark.photoState === "coletada" && Boolean(mark.photo) && !mark.uploadedPath;
}

export function shouldSendWithOriginalTime(mark, now = new Date()) {
  if (mark.serverConfirmedAt || mark.offline) return false;
  if (mark.error) return true;

  const dayInBrasilia = value => new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(value));

  const occurredAt = Date.parse(mark.occurredAt ?? "");
  if (!Number.isFinite(occurredAt)) return false;
  return dayInBrasilia(occurredAt) !== dayInBrasilia(now);
}

export function mergeHistoryMarks(serverMarks, localMarks) {
  const byCommand = new Map(localMarks.map(mark => [mark.commandId, mark]));
  const serverCommands = new Set();
  const merged = serverMarks.map(mark => {
    const local = mark.command_id ? byCommand.get(mark.command_id) : undefined;
    if (local) serverCommands.add(local.commandId);
    const serverHasPhoto = Boolean(mark.evidencia?.foto_caminho) || mark.evidencia?.foto === "coletada";
    return local ? {
      ...mark,
      // A row returned by the server is itself an acknowledgement. This also
      // covers the race where a second tab has not yet persisted that ack.
      pending: false,
      photoPending: photoStillPending(local) && !serverHasPhoto,
      conflict: local.status === "conflito",
    } : mark;
  });

  for (const local of localMarks) {
    if (serverCommands.has(local.commandId)) continue;
    merged.push({
      id: local.commandId,
      command_id: local.commandId,
      tipo: local.kind,
      registrado_em: local.occurredAt,
      ocorrido_em: local.occurredAt,
      sincronizado_em: local.serverConfirmedAt ?? null,
      offline: local.offline,
      protocolo: local.commandId,
      pending: !local.serverConfirmedAt,
      photoPending: photoStillPending(local),
      conflict: local.status === "conflito",
    });
  }
  return merged.sort((a, b) => Date.parse(a.ocorrido_em ?? a.registrado_em) - Date.parse(b.ocorrido_em ?? b.registrado_em));
}

export function syncStateLabel(syncing, pending) {
  if (syncing) return "Enviando marcações";
  if (pending.some(mark => Boolean(mark.error) && !mark.serverConfirmedAt)) return "Não foi possível enviar";
  if (pending.some(mark => mark.serverConfirmedAt && photoStillPending(mark))) return "Marcação recebida; foto aguardando envio";
  if (pending.some(mark => Boolean(mark.error))) return "Não foi possível enviar";
  if (pending.length) return "Aguardando envio";
  return "Marcações sincronizadas";
}

export function syncFailureMessage(code, mark) {
  if (code === "photo_upload_failed" || code === "photo_upload_forbidden" || code === "photo_upload_rejected") {
    return mark.serverConfirmedAt
      ? "A marcação chegou ao servidor; a foto continua salva neste dispositivo e tentará enviar novamente."
      : "Não foi possível enviar a foto. A marcação e a foto continuam salvas neste dispositivo.";
  }
  if (code === "session_required") return "Sua sessão do Portal precisa ser renovada para enviar esta marcação.";
  if (code === "ponto_forbidden") return "O servidor não autorizou esta marcação. Ela continua preservada neste dispositivo.";
  if (code === "network_error") return "Sem resposta do servidor. A marcação continua preservada e haverá nova tentativa.";
  if (code === "server_error") return "O servidor não conseguiu confirmar esta marcação. Ela continua preservada e haverá nova tentativa.";
  if (code === "invalid_mark") return "O servidor recusou os dados da marcação. O registro local foi preservado para revisão.";
  if (["daily_mark_exists", "invalid_mark_sequence", "ponto_command_conflict"].includes(code)) {
    return "Há um conflito com a sequência de marcações. O registro local foi preservado para revisão.";
  }
  return "Não foi possível concluir o envio. O registro permanece salvo neste dispositivo.";
}

