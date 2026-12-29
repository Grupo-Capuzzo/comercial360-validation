"use client";

import Image from "next/image";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { offlineQueue, type OfflineMark } from "@/lib/ponto/offline-queue";
import { captureLocation, type LocationCapture } from "@/lib/ponto/location-capture.mjs";
import { mergeHistoryMarks, photoForRegistration, photoStillPending, shouldSendWithOriginalTime, syncFailureMessage, syncStateLabel } from "@/lib/ponto/sync-state.mjs";

type Kind = "entrada" | "pausa" | "retorno" | "saida";
type Mode = "real" | "teste";
type EvidenceState = "coletada" | "indisponivel" | "negada" | "nao_aplicavel";
type Evidence = { state: EvidenceState; latitude?: number; longitude?: number; accuracyMeters?: number };
type Mark = {
  id: string;
  command_id?: string;
  tipo: Kind;
  registrado_em: string;
  ocorrido_em?: string;
  sincronizado_em?: string | null;
  offline?: boolean;
  protocolo: string;
  pending?: boolean;
  conflict?: boolean;
  photoPending?: boolean;
};
type Data = {
  usuario_id?: string;
  data?: string;
  nome?: string;
  estado: string;
  gestao: boolean;
  modo_teste_autorizado?: boolean;
  equipe_teste_autorizada?: boolean;
  opcoes: Kind[];
  marcacoes: Mark[];
  historico: Mark[];
  pendencias?: { data: string; ultima_marcacao: Kind }[];
  jornada?: { minutos_trabalhados: number; provisorio: boolean };
};
type Draft = {
  kind: Kind;
  commandId: string;
  location: Evidence;
  locationText: string;
  locationPending: boolean;
  cameraReady: boolean;
  cameraText: string | null;
};

type HistoryData = { nome: string; usuario_id: string; marcacoes: Mark[]; mode: Mode; testSessionId?: string | null; rangeStart?: string; rangeEnd?: string };

const labels: Record<Kind, string> = {
  entrada: "Marcar entrada",
  pausa: "Iniciar intervalo",
  retorno: "Retornar do intervalo",
  saida: "Marcar saída",
};
const photoRequired = (kind: Kind) => kind === "entrada" || kind === "saida";

function stateFor(kind?: Kind) {
  if (kind === "entrada" || kind === "retorno") return "em_jornada";
  if (kind === "pausa") return "em_intervalo";
  if (kind === "saida") return "jornada_encerrada";
  return "fora_da_jornada";
}

function optionsAfter(kind?: Kind): Kind[] {
  if (!kind) return ["entrada"];
  if (kind === "entrada") return ["pausa", "saida"];
  if (kind === "pausa") return ["retorno"];
  if (kind === "retorno") return ["saida"];
  return [];
}

function cameraError(error: unknown) {
  if (error instanceof DOMException && error.name === "NotAllowedError") return "Permissão da câmera negada. A marcação poderá ser salva sem foto.";
  if (error instanceof DOMException && error.name === "NotFoundError") return "Nenhuma câmera foi encontrada. A marcação poderá ser salva sem foto.";
  if (error instanceof DOMException && error.name === "NotReadableError") return "A câmera está em uso por outro aplicativo. Feche-o e tente novamente.";
  return "Não foi possível iniciar a câmera. Tente restabelecê-la ou continue sem foto.";
}

function sortTime(mark: Mark) { return Date.parse(mark.ocorrido_em ?? mark.registrado_em); }

function formatClock(date: Date) {
  return new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(date);
}

function formatDate(date: Date) {
  return new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(date);
}

function formatMarkTime(mark?: Mark) {
  if (!mark) return "—";
  return new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" }).format(new Date(mark.ocorrido_em ?? mark.registrado_em));
}

function breakMinutes(marks: Mark[], now: number) {
  let started: number | null = null;
  let total = 0;
  for (const mark of [...marks].sort((a, b) => sortTime(a) - sortTime(b))) {
    const when = sortTime(mark);
    if (mark.tipo === "pausa") started = when;
    else if (mark.tipo === "retorno" && started !== null) {
      total += Math.max(0, Math.floor((when - started) / 60_000));
      started = null;
    }
  }
  if (started !== null) total += Math.max(0, Math.floor((now - started) / 60_000));
  return total;
}

function duration(minutes: number) {
  return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")}`;
}

function workedMinutes(marks: Mark[], now = Date.now()) {
  let started: number | null = null;
  let total = 0;
  for (const mark of [...marks].sort((a, b) => sortTime(a) - sortTime(b))) {
    const when = sortTime(mark);
    if (mark.tipo === "entrada" || mark.tipo === "retorno") started = when;
    else if ((mark.tipo === "pausa" || mark.tipo === "saida") && started !== null) {
      total += Math.max(0, Math.floor((when - started) / 60_000));
      started = null;
    }
  }
  if (started !== null) total += Math.max(0, Math.floor((now - started) / 60_000));
  return total;
}

function isConflictCode(code: string) {
  return ["daily_mark_exists", "invalid_mark_sequence", "ponto_command_conflict"].includes(code);
}

export function MeuPonto({
  empresa,
  mode,
  testSessionId: initialTestSessionId,
  onTestSessionChange,
  onModeChange,
  onGestao,
}: {
  empresa: string;
  mode: Mode;
  testSessionId: string | null;
  onTestSessionChange: (value: string | null) => void;
  onModeChange: (value: Mode) => void;
  onGestao?: (value: boolean) => void;
}) {
  const [data, setData] = useState<Data | null>(null);
  const [pending, setPending] = useState<OfflineMark[]>([]);
  const [sessionId, setSessionId] = useState<string | null>(initialTestSessionId);
  const [notice, setNotice] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [sending, setSending] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [clockNow, setClockNow] = useState(() => new Date());
  const [profileName, setProfileName] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyData, setHistoryData] = useState<HistoryData | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<Mark | null>(null);
  const [historyStart, setHistoryStart] = useState(() => {
    const date = new Date();
    date.setDate(1);
    return offlineQueue.day(date.toISOString());
  });
  const [historyEnd, setHistoryEnd] = useState(() => offlineQueue.day(new Date().toISOString()));
  const video = useRef<HTMLVideoElement | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const locationAttempt = useRef<({ commandId: string } & LocationCapture) | null>(null);
  const flushing = useRef(false);
  const loadSequence = useRef(0);
  const historySequence = useRef(0);
  const userIdRef = useRef<string | null>(null);
  const historyDataRef = useRef<HistoryData | null>(null);
  const historyRefreshRef = useRef<() => void>(() => undefined);
  const lastSyncError = useRef<string | null>(null);

  const refreshPending = useCallback(async (userId: string) => {
    const local = await offlineQueue.list();
    setPending(local.filter(mark => mark.userId === userId && mark.companyId === empresa));
  }, [empresa]);

  useEffect(() => { setSessionId(initialTestSessionId); }, [initialTestSessionId]);

  useEffect(() => {
    if (mode !== "teste" || initialTestSessionId) return;
    let active = true;
    void (async () => {
      try {
        const { data: authData } = await getSupabaseBrowserClient().auth.getSession();
        const userId = authData.session?.user.id;
        if (!userId) return;
        const id = await offlineQueue.getTestSession(userId, empresa);
        if (!active) return;
        setSessionId(id);
        onTestSessionChange(id);
      } catch {
        if (active) setNotice("Não foi possível abrir a sessão de teste neste dispositivo.");
      }
    })();
    return () => { active = false; };
  }, [empresa, initialTestSessionId, mode, onTestSessionChange]);

  useEffect(() => {
    const tick = () => setClockNow(new Date());
    tick();
    const timer = window.setInterval(tick, 1_000);
    return () => window.clearInterval(timer);
  }, []);

  const load = useCallback(async () => {
    const requestId = ++loadSequence.current;
    if (mode === "teste" && !sessionId) return;
    const sb = getSupabaseBrowserClient();
    let userId = userIdRef.current;
    try {
      const { data: sessionData } = await sb.auth.getSession();
      userId = sessionData.session?.user.id ?? userId;
    } catch { /* A sessão em cache pode continuar disponível durante uma falha de rede. */ }

    if (userId) {
      try { await refreshPending(userId); }
      catch { setNotice("O armazenamento local não está disponível neste navegador."); }
    }

    try {
      const query = mode === "teste" ? `?modo=teste&sessao=${encodeURIComponent(sessionId ?? "")}` : "";
      const response = await fetch(`/api/ponto/${empresa}${query}`, { cache: "no-store" });
      if (response.ok) {
        const next = await response.json() as Data;
        if (requestId !== loadSequence.current) return;
        userId = next.usuario_id ?? userId;
        if (userId) userIdRef.current = userId;
        if (next.nome) setProfileName(next.nome);
        setData(next);
        onGestao?.(next.gestao === true || (mode === "teste" && next.equipe_teste_autorizada === true));
        if (userId) {
          try { await offlineQueue.saveSnapshot(userId, empresa, next, mode, sessionId ?? undefined); } catch { /* O registro no servidor continua válido. */ }
        }
        return;
      }
      if (response.status === 401) {
        if (requestId === loadSequence.current) setNotice("Sua sessão do Portal precisa ser renovada para consultar o ponto.");
      } else {
        if (requestId === loadSequence.current) setNotice("Não foi possível consultar o ponto no servidor agora.");
      }
    } catch {
      if (requestId === loadSequence.current && !userId) setNotice("Entre no Portal enquanto houver conexão para habilitar o registro offline.");
    }

    if (userId) {
      try {
        const cached = await offlineQueue.loadSnapshot<Data>(userId, empresa, mode, sessionId ?? undefined);
        if (requestId !== loadSequence.current) return;
        if (cached) {
          setData(cached);
          if (cached.nome) setProfileName(cached.nome);
          onGestao?.(cached.gestao === true || (mode === "teste" && cached.equipe_teste_autorizada === true));
          return;
        }
      } catch { /* Sem cache, mantemos a mensagem de erro da consulta. */ }
      if (requestId === loadSequence.current && !navigator.onLine) setNotice("Sem resposta do servidor e sem uma consulta anterior salva neste dispositivo.");
    }
  }, [empresa, mode, onGestao, refreshPending, sessionId]);

  const stopCamera = useCallback(() => {
    stream.current?.getTracks().forEach(track => track.stop());
    stream.current = null;
  }, []);

  useEffect(() => {
    setData(null);
    void load();
    return () => {
      stopCamera();
      locationAttempt.current?.cancel();
    };
  }, [load, stopCamera]);

  function closeModal() {
    stopCamera();
    locationAttempt.current?.cancel();
    locationAttempt.current = null;
    setDraft(null);
  }

  async function requestLocation(commandId: string) {
    setDraft(current => current?.commandId === commandId
      ? { ...current, locationPending: true, locationText: "Obtendo localização…" }
      : current);
    locationAttempt.current?.cancel();
    const attempt = captureLocation(
      navigator.geolocation ?? null,
      candidate => setDraft(current => current?.commandId === commandId
        ? { ...current, location: candidate.location, locationPending: true, locationText: candidate.text }
        : current),
    );
    locationAttempt.current = { commandId, ...attempt };
    const result = await attempt.promise;
    setDraft(current => current?.commandId === commandId
      ? { ...current, location: result.location, locationPending: false, locationText: result.text }
      : current);
  }

  async function startCamera(commandId: string) {
    const kind = draft?.commandId === commandId ? draft.kind : undefined;
    if (!kind || !photoRequired(kind)) return;
    stopCamera();
    setDraft(current => current?.commandId === commandId
      ? { ...current, cameraReady: false, cameraText: "Iniciando câmera…" }
      : current);
    try {
      const next = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      stream.current = next;
      const element = video.current;
      if (!element) throw new Error("camera_preview_unavailable");
      element.srcObject = next;
      await element.play();
      setDraft(current => current?.commandId === commandId
        ? { ...current, cameraReady: true, cameraText: null }
        : current);
    } catch (error) {
      stopCamera();
      setDraft(current => current?.commandId === commandId
        ? { ...current, cameraReady: false, cameraText: cameraError(error) }
        : current);
    }
  }

  function open(kind: Kind) {
    setNotice(null);
    const commandId = crypto.randomUUID();
    setDraft({
      kind,
      commandId,
      location: { state: "indisponivel" },
      locationText: "Obtendo localização…",
      locationPending: true,
      cameraReady: false,
      cameraText: null,
    });
  }

  useEffect(() => {
    if (!draft) return;
    void requestLocation(draft.commandId);
    if (photoRequired(draft.kind)) void startCamera(draft.commandId);
    // A location and camera attempt happen once when each mark modal opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft?.commandId]);

  const loadHistory = useCallback(async () => {
    const requestId = ++historySequence.current;
    const requestedMode = mode;
    const requestedSession = sessionId;
    setHistoryBusy(true);
    setHistoryError(null);
    let userId = userIdRef.current;
    try {
      if (requestedMode === "teste" && !requestedSession) throw new Error("test_session_required");
      if (!userId) {
        const identity = await fetch(`/api/ponto/${empresa}?identidade=1`, { cache: "no-store" });
        if (!identity.ok) throw new Error(identity.status === 401 ? "session_required" : "identity_unavailable");
        const body = await identity.json() as { usuario_id?: string };
        userId = body.usuario_id ?? null;
        if (userId) userIdRef.current = userId;
      }
      if (!userId) throw new Error("session_required");

      const query = new URLSearchParams({ colaborador: userId, inicio: historyStart, fim: historyEnd });
      if (requestedMode === "teste") {
        query.set("modo", "teste");
        query.set("sessao", requestedSession ?? "");
      }
      const response = await fetch(`/api/ponto/${empresa}/equipe?${query.toString()}`, { cache: "no-store" });
      if (!response.ok) throw new Error(response.status === 401 ? "session_required" : response.status === 403 ? "ponto_forbidden" : "history_unavailable");
      const received = await response.json() as HistoryData;
      const local = await offlineQueue.list().catch(() => []);
      const pendingForScope = local.filter(mark =>
        mark.userId === received.usuario_id && mark.companyId === empresa
        && (mark.mode ?? "real") === requestedMode
        && (requestedMode !== "teste" || mark.testSessionId === requestedSession)
        && offlineQueue.day(mark.occurredAt) >= historyStart
        && offlineQueue.day(mark.occurredAt) <= historyEnd,
      );
      if (requestId !== historySequence.current) return;
      const nextHistory: HistoryData = {
        ...received,
        mode: requestedMode,
        testSessionId: requestedMode === "teste" ? requestedSession : null,
        rangeStart: historyStart,
        rangeEnd: historyEnd,
        marcacoes: mergeHistoryMarks(received.marcacoes ?? [], pendingForScope) as Mark[],
      };
      historyDataRef.current = nextHistory;
      setHistoryData(nextHistory);
    } catch (error) {
      if (requestId !== historySequence.current) return;
      const code = error instanceof Error ? error.message : "history_unavailable";
      const local = await offlineQueue.list().catch(() => []);
      const pendingForScope = local.filter(mark =>
        (!userId || mark.userId === userId) && mark.companyId === empresa
        && (mark.mode ?? "real") === requestedMode
        && (requestedMode !== "teste" || mark.testSessionId === requestedSession)
        && offlineQueue.day(mark.occurredAt) >= historyStart
        && offlineQueue.day(mark.occurredAt) <= historyEnd,
      );
      if (requestId === historySequence.current) {
        const previous = historyDataRef.current;
        const sameScope = previous?.mode === requestedMode && (requestedMode !== "teste" || previous.testSessionId === requestedSession);
        if (sameScope && previous?.rangeStart === historyStart && previous.rangeEnd === historyEnd) {
          const nextHistory = { ...previous, marcacoes: mergeHistoryMarks(previous.marcacoes, pendingForScope) as Mark[] };
          historyDataRef.current = nextHistory;
          setHistoryData(nextHistory);
        } else if (pendingForScope.length) {
          const nextHistory: HistoryData = {
            nome: profileName || "Colaborador",
            usuario_id: userId ?? "",
            mode: requestedMode,
            testSessionId: requestedMode === "teste" ? requestedSession : null,
            rangeStart: historyStart,
            rangeEnd: historyEnd,
            marcacoes: mergeHistoryMarks([], pendingForScope) as Mark[],
          };
          historyDataRef.current = nextHistory;
          setHistoryData(nextHistory);
        }
      }
      if (requestId === historySequence.current) {
        setHistoryError(code === "session_required"
          ? "Sua sessão do Portal precisa ser renovada para consultar o histórico."
          : "Não foi possível consultar os registros do servidor. As marcações locais continuam preservadas.");
      }
    } finally {
      if (requestId === historySequence.current) setHistoryBusy(false);
    }
  }, [empresa, historyEnd, historyStart, mode, profileName, sessionId]);

  useEffect(() => {
    historyRefreshRef.current = () => { if (historyOpen) void loadHistory(); };
  }, [historyOpen, loadHistory]);

  useEffect(() => {
    if (historyOpen) void loadHistory();
  }, [historyOpen, loadHistory]);

  async function capturePhoto(): Promise<Blob | null> {
    const element = video.current;
    if (!element || !element.videoWidth || !element.videoHeight || !draft?.cameraReady) return null;
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 1280 / element.videoWidth);
    canvas.width = Math.max(1, Math.floor(element.videoWidth * scale));
    canvas.height = Math.max(1, Math.floor(element.videoHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.drawImage(element, 0, 0, canvas.width, canvas.height);
    return new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", 0.84));
  }

  async function saveSnapshotMark(mark: OfflineMark) {
    await offlineQueue.add(mark);
    try { await refreshPending(mark.userId); } catch { /* A persistência já foi confirmada no IndexedDB. */ }
  }

  const uploadPhoto = useCallback(async (mark: OfflineMark) => {
    const sb = getSupabaseBrowserClient();
    const testFolder = mark.mode === "teste" ? `teste/${mark.testSessionId}/` : "";
    if (mark.mode === "teste" && !mark.testSessionId) throw new Error("test_session_required");
    const path = mark.uploadedPath ?? `${mark.userId}/${mark.companyId}/${testFolder}${mark.commandId}.jpg`;
    if (mark.uploadedPath) return path;
    if (!mark.photo) throw new Error("photo_blob_missing");

    const bucket = sb.storage.from("ponto-evidencias");
    const uploaded = await bucket.upload(path, mark.photo, { contentType: "image/jpeg", upsert: false });
    if (uploaded.error) {
      const status = (uploaded.error as { statusCode?: string | number }).statusCode;
      const alreadyExists = String(status) === "409" || /already exists|resource exists/i.test(uploaded.error.message);
      if (String(status) === "401" || String(status) === "403") throw new Error("photo_upload_forbidden");
      if (!alreadyExists) throw new Error("photo_upload_failed");
    }

    // A 409 may mean the previous upload committed but its response was lost.
    // Confirm that the private object can be read before releasing the local Blob.
    const confirmed = await bucket.createSignedUrl(path, 60);
    if (confirmed.error || !confirmed.data?.signedUrl) throw new Error("photo_upload_failed");

    mark.uploadedPath = path;
    mark.error = undefined;
    mark.status = "pendente";
    await offlineQueue.update(mark);
    return path;
  }, []);

  const sendMark = useCallback(async (mark: OfflineMark) => {
    const isTest = mark.mode === "teste";
    if (isTest && !mark.testSessionId) throw new Error("test_session_required");

    if (!mark.serverConfirmedAt) {
      if (shouldSendWithOriginalTime(mark)) {
        mark.offline = true;
        await offlineQueue.update(mark);
      }
      const photo = photoForRegistration(mark);
      let response: Response;
      try {
        response = await fetch(`/api/ponto/${empresa}${isTest ? "?modo=teste" : ""}`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "Idempotency-Key": mark.commandId },
          body: JSON.stringify({
            companyId: empresa,
            commandId: mark.commandId,
            ...(isTest ? { testSessionId: mark.testSessionId } : {}),
            kind: mark.kind,
            occurredAt: mark.occurredAt,
            offline: mark.offline,
            location: mark.location,
            photo,
          }),
        });
      } catch {
        throw new Error("network_error");
      }

      if (!response.ok) {
        const body = await response.json().catch(() => ({})) as { code?: string };
        if (response.status === 409 && isConflictCode(body.code ?? "mark_failed")) throw new Error(body.code);
        if (response.status === 401) throw new Error("session_required");
        if (response.status === 403) throw new Error("ponto_forbidden");
        if (response.status >= 500) throw new Error("server_error");
        throw new Error("invalid_mark");
      }

      const result = await response.json().catch(() => ({})) as { marcacao_id?: string; sincronizado_em?: string; registrado_em?: string };
      mark.serverMarkId = result.marcacao_id;
      mark.serverConfirmedAt = result.sincronizado_em ?? result.registrado_em ?? new Date().toISOString();
      mark.status = photoStillPending(mark) ? "foto_pendente" : "pendente";
      mark.error = undefined;
      await offlineQueue.update(mark);
    }

    if (photoStillPending(mark)) {
      await uploadPhoto(mark);
    }
    await offlineQueue.remove(mark.commandId);
  }, [empresa, uploadPhoto]);

  const flush = useCallback(async () => {
    if (flushing.current) return 0;
    flushing.current = true;
    lastSyncError.current = null;
    setSyncing(true);
    try {
      let beforeIdentity: OfflineMark[];
      try { beforeIdentity = await offlineQueue.list(); }
      catch {
        lastSyncError.current = "O armazenamento local não está disponível neste navegador. Nenhum registro foi removido.";
        setNotice(lastSyncError.current);
        return 0;
      }
      if (!beforeIdentity.some(mark => mark.companyId === empresa && mark.status !== "conflito")) return 0;
      const identity = await fetch(`/api/ponto/${empresa}?identidade=1`, { cache: "no-store" });
      if (identity.status === 401) {
        lastSyncError.current = "Sua sessão do Portal precisa ser renovada para enviar as marcações.";
        setNotice(lastSyncError.current);
        return 0;
      }
      if (!identity.ok) {
        lastSyncError.current = "Não foi possível confirmar a sessão no servidor. As marcações continuam preservadas.";
        setNotice(lastSyncError.current);
        return 0;
      }
      const identityData = await identity.json() as { usuario_id?: string };
      const userId = identityData.usuario_id;
      if (!userId) {
        lastSyncError.current = "Não foi possível confirmar a sessão no servidor. As marcações continuam preservadas.";
        setNotice(lastSyncError.current);
        return 0;
      }
      userIdRef.current = userId;

      const work = async () => {
        let done = 0;
        const scopeKey = (mark: OfflineMark) => (mark.mode ?? "real") === "teste"
          ? `teste:${mark.testSessionId ?? ""}`
          : "real";
        const isActiveScope = (mark: OfflineMark) => (mark.mode ?? "real") === mode
          && (mode !== "teste" || mark.testSessionId === sessionId);
        const local = await offlineQueue.list();
        const queue = local
          .filter(mark => mark.userId === userId && mark.companyId === empresa && mark.status !== "conflito")
          .sort((a, b) => Number(isActiveScope(b)) - Number(isActiveScope(a)) || Date.parse(a.occurredAt) - Date.parse(b.occurredAt));
        const blockedScopes = new Set<string>();
        for (const mark of queue) {
          const scope = scopeKey(mark);
          if (blockedScopes.has(scope)) continue;
          try {
            await sendMark(mark);
            done += 1;
          } catch (error) {
            const code = error instanceof Error ? error.message : "server_error";
            if (isConflictCode(code)) mark.status = "conflito";
            else if (mark.serverConfirmedAt && photoStillPending(mark)) mark.status = "foto_pendente";
            else mark.status = "pendente";
            mark.error = syncFailureMessage(code, mark);
            if (isActiveScope(mark)) {
              lastSyncError.current = mark.error;
              setNotice(mark.error);
            }
            await offlineQueue.update(mark);
            // A photo retry is independent; keep processing later time marks.
            if (mark.status !== "foto_pendente") blockedScopes.add(scope);
          }
        }
        await refreshPending(userId);
        if (done > 0) {
          await load();
          historyRefreshRef.current();
          const remaining = (await offlineQueue.list()).filter(mark => mark.userId === userId && mark.companyId === empresa);
          const currentRemaining = remaining.filter(mark => isActiveScope(mark));
          const otherTestRemaining = remaining.some(mark => mark.mode === "teste" && !isActiveScope(mark));
          if (!currentRemaining.length && mode === "real" && otherTestRemaining) setNotice("As marcações reais foram sincronizadas. As pendências de teste continuam separadas.");
          else if (!currentRemaining.length && mode === "teste" && otherTestRemaining) setNotice("Esta sessão de teste foi sincronizada. Há pendências preservadas em outras sessões.");
          else if (!currentRemaining.length) setNotice("Sincronização concluída.");
          else if (currentRemaining.every(mark => mark.status === "conflito")) setNotice("Há marcações em conflito preservadas para revisão.");
          else if (currentRemaining.some(photoStillPending)) {
            const allMarksConfirmed = currentRemaining.every(mark => Boolean(mark.serverConfirmedAt));
            setNotice(allMarksConfirmed
              ? "As marcações chegaram ao servidor. Há foto(s) aguardando envio."
              : "Há marcações ou fotos aguardando envio. Os itens ainda não confirmados continuam salvos neste dispositivo.");
          }
        }
        return done;
      };

      const lockManager = navigator.locks;
      if (lockManager) return await lockManager.request(`ponto-sync:${userId}:${empresa}`, work);
      return await work();
    } catch {
      lastSyncError.current = "Sem resposta do servidor. As marcações continuam preservadas neste dispositivo e haverá nova tentativa.";
      setNotice(lastSyncError.current);
      return 0;
    } finally {
      flushing.current = false;
      setSyncing(false);
    }
  }, [empresa, load, mode, refreshPending, sendMark, sessionId]);

  useEffect(() => {
    void flush();
    const onOnline = () => { void flush(); };
    const onVisible = () => { if (document.visibilityState === "visible") void flush(); };
    const retryTimer = window.setInterval(() => { void flush(); }, 30_000);
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(retryTimer);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [flush]);

  async function save() {
    if (!draft || sending) return;
    const eventTime = new Date().toISOString();
    setSending(true);
    try {
      const sb = getSupabaseBrowserClient();
      const { data: sessionData } = await sb.auth.getSession();
      const user = sessionData.session?.user;
      if (!user) throw new Error("session_required");
      if (mode === "teste" && !sessionId) throw new Error("test_session_required");

      let location = draft.location;
      if (draft.locationPending && locationAttempt.current?.commandId === draft.commandId) {
        location = (await locationAttempt.current.promise).location;
      }

      let image: Blob | null = null;
      let photoState: OfflineMark["photoState"] = "nao_aplicavel";
      if (photoRequired(draft.kind)) {
        image = await capturePhoto();
        photoState = image ? "coletada" : draft.cameraText?.toLocaleLowerCase("pt-BR").includes("permissão")
          ? "negada" : "indisponivel";
      }

      const savedLocation: OfflineMark["location"] = location.state === "coletada"
        ? { state: "coletada", latitude: location.latitude, longitude: location.longitude, accuracyMeters: location.accuracyMeters }
        : { state: location.state === "negada" ? "negada" : "indisponivel" };
      const mark: OfflineMark = {
        mode,
        ...(mode === "teste" ? { testSessionId: sessionId ?? undefined } : {}),
        commandId: draft.commandId,
        userId: user.id,
        companyId: empresa,
        kind: draft.kind,
        occurredAt: eventTime,
        offline: !navigator.onLine,
        location: savedLocation,
        photoState,
        photo: image,
        status: "pendente",
      };
      await saveSnapshotMark(mark);
      closeModal();

      if (!navigator.onLine) {
        setNotice("Ponto salvo no dispositivo. Aguardando conexão.");
        return;
      }
      setNotice("Ponto salvo no dispositivo. Sincronizando com o servidor…");
      lastSyncError.current = null;
      await flush();
      const local = await offlineQueue.list();
      const remaining = local.find(item => item.commandId === mark.commandId);
      if (!remaining) setNotice("Ponto registrado com sucesso.");
      else if (remaining.status === "conflito") {
        setNotice("Há um conflito com a sequência de marcações. O registro local foi preservado para revisão.");
      } else if (remaining.serverConfirmedAt && photoStillPending(remaining)) {
        setNotice("A marcação chegou ao servidor; a foto continua salva neste dispositivo e tentará enviar novamente.");
      } else if (remaining.error || lastSyncError.current) {
        setNotice(remaining.error ?? lastSyncError.current ?? "Não foi possível confirmar a marcação no servidor.");
      } else {
        setNotice(navigator.onLine
          ? "A marcação continua salva neste dispositivo. O servidor ainda não confirmou o registro."
          : "Ponto salvo no dispositivo. Aguardando conexão.");
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "offline_save_failed";
      if (message === "daily_mark_pending") setNotice("Já existe uma marcação deste tipo aguardando sincronização neste dispositivo.");
      else if (message === "session_required") setNotice("A sessão do Portal não está disponível. Entre novamente antes de marcar.");
      else if (message === "test_session_required") setNotice("A sessão de teste ainda não está pronta. Tente novamente em instantes.");
      else setNotice("Não foi possível salvar a marcação neste dispositivo. Verifique o armazenamento e tente novamente.");
    } finally {
      setSending(false);
    }
  }

  const today = offlineQueue.day(new Date().toISOString());
  const inCurrentMode = (mark: OfflineMark) => (mark.mode ?? "real") === mode
    && (mode !== "teste" || mark.testSessionId === sessionId);
  const modePending = pending.filter(inCurrentMode);
  const pendingToday = useMemo(() => modePending.filter(mark => offlineQueue.day(mark.occurredAt) === today), [modePending, today]);
  const otherTestPending = pending.filter(mark => mark.companyId === empresa && mark.mode === "teste" && mark.testSessionId !== sessionId);
  const retryablePending = modePending.some(mark => mark.status !== "conflito");
  const retryableOtherTests = otherTestPending.some(mark => mark.status !== "conflito");
  const conflictedPending = modePending.filter(mark => mark.status === "conflito").length;
  const localConflictToday = pendingToday.some(mark => mark.status === "conflito");
  const marksToday = useMemo(() => {
    const serverMarks = (data?.marcacoes ?? []).map(mark => ({ ...mark, ocorrido_em: mark.ocorrido_em ?? mark.registrado_em }));
    const serverIds = new Set(serverMarks.map(mark => mark.id));
    const localMarks: Mark[] = pendingToday.filter(mark => mark.serverMarkId
      ? !serverIds.has(mark.serverMarkId)
      : !serverMarks.some(server => server.tipo === mark.kind && offlineQueue.day(server.ocorrido_em ?? server.registrado_em) === today)).map(mark => ({
      id: mark.commandId,
      tipo: mark.kind,
      registrado_em: mark.occurredAt,
      ocorrido_em: mark.occurredAt,
      protocolo: mark.commandId,
      pending: !mark.serverConfirmedAt,
      conflict: mark.status === "conflito",
      photoPending: photoStillPending(mark),
    }));
    return [...serverMarks, ...localMarks].sort((a, b) => sortTime(a) - sortTime(b));
  }, [data?.marcacoes, pendingToday, today]);
  const lastToday = marksToday.at(-1)?.tipo;
  const currentState = stateFor(lastToday);
  const available = localConflictToday || (mode === "teste" && !sessionId) ? [] : optionsAfter(lastToday);
  const minutes = workedMinutes(marksToday, clockNow.getTime());
  const breaks = breakMinutes(marksToday, clockNow.getTime());
  const stateLabels: Record<string, string> = {
    aguardando_entrada: "Aguardando entrada",
    fora_da_jornada: "Aguardando entrada",
    em_jornada: "Em jornada",
    em_intervalo: "Em intervalo",
    jornada_encerrada: "Jornada encerrada",
  };
  const syncLabel = syncStateLabel(syncing, modePending);

  async function beginTestMode() {
    if (!data?.modo_teste_autorizado) return;
    onModeChange("teste");
    if (sessionId) return;
    try {
      const userId = userIdRef.current ?? data?.usuario_id;
      if (!userId) throw new Error("session_required");
      const id = await offlineQueue.getTestSession(userId, empresa);
      setSessionId(id);
      onTestSessionChange(id);
    } catch {
      setNotice("Não foi possível preparar o modo de teste neste dispositivo.");
    }
  }

  async function restartTest() {
    if (mode !== "teste") return;
    try {
      const userId = userIdRef.current ?? data?.usuario_id;
      if (!userId) throw new Error("session_required");
      const id = await offlineQueue.newTestSession(userId, empresa);
      setSessionId(id);
      onTestSessionChange(id);
      setData(null);
      setNotice("Nova sessão de teste iniciada. Registros anteriores foram preservados.");
    } catch {
      setNotice("Não foi possível reiniciar a sessão de teste neste dispositivo.");
    }
  }

  const historyGroups = useMemo(() => {
    const groups = new Map<string, Mark[]>();
    const sameScope = historyData?.mode === mode && (mode !== "teste" || historyData.testSessionId === sessionId);
    for (const mark of (sameScope ? historyData?.marcacoes ?? [] : [])) {
      const day = offlineQueue.day(mark.ocorrido_em ?? mark.registrado_em);
      groups.set(day, [...(groups.get(day) ?? []), mark]);
    }
    return [...groups.entries()].sort(([a], [b]) => b.localeCompare(a));
  }, [historyData, mode, sessionId]);

  const reportQuery = new URLSearchParams({ inicio: historyStart, fim: historyEnd });
  if (mode === "teste") {
    reportQuery.set("modo", "teste");
    reportQuery.set("sessao", sessionId ?? "");
  }
  const reportHref = `/api/ponto/${encodeURIComponent(empresa)}/relatorio?${reportQuery.toString()}`;
  const timelineLabels: Record<Kind, string> = { entrada: "Entrada", pausa: "Início do intervalo", retorno: "Retorno", saida: "Saída" };
  const marksByKind = new Map(marksToday.map(mark => [mark.tipo, mark]));

  return (
    <section className="mx-auto max-w-5xl space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 items-center gap-3">
          <Image src="/portal/logos/ethernexus.png" alt="Ether Nexus" width={52} height={52} className="h-12 w-12 rounded-xl object-contain" />
          <div className="min-w-0">
            <p className="text-xs font-bold tracking-[.16em] text-[var(--gold-dark)]">ETHER NEXUS · PILOTO</p>
            <h1 className="text-2xl font-bold text-[var(--navy)] sm:text-3xl">Meu ponto</h1>
            <p className="mt-1 text-sm text-slate-600">Olá, {profileName || data?.nome || "colaborador"}. {formatDate(clockNow)}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {mode === "teste" && <button type="button" onClick={() => void restartTest()} className="rounded-lg border border-[var(--gold-dark)] px-3 py-2 text-sm font-semibold text-[var(--navy)] hover:bg-white">Reiniciar teste</button>}
          {mode === "real" && data?.modo_teste_autorizado === true && <button type="button" onClick={() => void beginTestMode()} className="rounded-lg border border-[var(--gold-dark)] px-3 py-2 text-sm font-semibold text-[var(--navy)] hover:bg-white">Modo de teste</button>}
          <button type="button" onClick={() => setHistoryOpen(true)} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-[var(--navy)] hover:border-[var(--gold-dark)]">Histórico</button>
          <a href={reportHref} className="rounded-lg bg-[var(--gold-dark)] px-3 py-2 text-sm font-semibold text-white hover:brightness-95">Baixar relatório</a>
        </div>
      </header>

      <div className="grid gap-4 lg:grid-cols-[1.35fr_1fr]">
        <article className="rounded-2xl border bg-white p-5 sm:p-7">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[.12em] text-slate-500">Horário de Brasília</p>
              <p className="mt-1 text-3xl font-bold tabular-nums text-[var(--navy)] sm:text-4xl">{formatClock(clockNow)}</p>
            </div>
            <span className="rounded-full bg-sky-50 px-3 py-1.5 text-sm font-semibold text-[var(--navy)]">{stateLabels[currentState] ?? "Aguardando entrada"}</span>
          </div>
          <div className={`mt-6 grid gap-3 ${available.length > 1 ? "sm:grid-cols-2" : "sm:grid-cols-1"}`}>
            {available.map(kind => <button key={kind} type="button" onClick={() => open(kind)} disabled={sending} className="min-h-12 rounded-xl bg-[var(--navy)] px-5 py-3.5 text-left font-semibold text-white transition hover:bg-[var(--gold-dark)] disabled:opacity-60">
              {labels[kind]}
            </button>)}
          </div>
          {!available.length && currentState === "jornada_encerrada" && <p className="mt-4 text-sm font-medium text-[var(--navy)]">Jornada encerrada.</p>}
          {notice && <p role="status" className="mt-4 rounded-xl border border-sky-100 bg-sky-50 px-4 py-3 text-sm text-[var(--navy)]">{notice}</p>}
          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
            <div className="flex items-center gap-2 text-sm text-slate-700">
              <span aria-hidden="true" className={`h-2.5 w-2.5 rounded-full ${syncing ? "animate-pulse bg-[var(--gold-dark)]" : modePending.length ? "bg-sky-500" : "bg-emerald-500"}`} />
              <span className="font-semibold">{syncLabel}</span>
              {modePending.length > 0 && <span className="text-slate-500">· {modePending.length} pendente(s)</span>}
            </div>
            {(retryablePending || retryableOtherTests) && <button type="button" onClick={() => void flush()} className="rounded-lg border border-[var(--gold-dark)] px-3 py-2 text-xs font-semibold text-[var(--navy)] hover:bg-sky-50">{retryablePending ? "Tentar enviar novamente" : mode === "teste" ? "Enviar sessões anteriores" : "Enviar pendências de teste"}</button>}
          </div>
          {conflictedPending > 0 && <p className="mt-2 text-xs text-rose-700">{conflictedPending} marcação(ões) em conflito foram preservadas. Confira o histórico antes de tentar novamente.</p>}
          {otherTestPending.length > 0 && <p className="mt-2 text-xs text-slate-500">Há {otherTestPending.length} marcação(ões) de teste de outra sessão aguardando envio. Elas continuam separadas desta jornada.</p>}
        </article>

        <div className="grid grid-cols-2 gap-3">
          <article className="rounded-2xl border bg-white p-4 sm:p-5">
            <p className="text-xs font-semibold uppercase tracking-[.1em] text-slate-500">Horas trabalhadas</p>
            <p className="mt-2 text-2xl font-bold tabular-nums text-[var(--navy)]">{duration(minutes)}</p>
            <p className="mt-1 text-xs text-slate-500">{pendingToday.length ? "Inclui marcações salvas neste dispositivo." : "Calculado pelas marcações do dia."}</p>
          </article>
          <article className="rounded-2xl border bg-white p-4 sm:p-5">
            <p className="text-xs font-semibold uppercase tracking-[.1em] text-slate-500">Tempo de intervalo</p>
            <p className="mt-2 text-2xl font-bold tabular-nums text-[var(--navy)]">{duration(breaks)}</p>
            <p className="mt-1 text-xs text-slate-500">Calculado pelas marcações do dia.</p>
          </article>
        </div>
      </div>

      <article className="rounded-2xl border bg-white p-5 sm:p-6">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div><p className="text-xs font-semibold uppercase tracking-[.12em] text-[var(--gold-dark)]">{mode === "teste" ? "SESSÃO ISOLADA" : "REGISTROS DO DIA"}</p><h2 className="mt-1 text-xl font-bold text-[var(--navy)]">Marcações de hoje</h2></div>
          <span className="text-xs text-slate-500">Horários de Brasília</span>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
          {(["entrada", "pausa", "retorno", "saida"] as Kind[]).map(kind => {
            const mark = marksByKind.get(kind);
            return <div key={kind} className="rounded-xl border border-slate-200 bg-[var(--off-white)] p-3">
              <p className="text-xs font-semibold text-slate-500">{timelineLabels[kind]}</p>
              <p className="mt-1 text-lg font-bold tabular-nums text-[var(--navy)]">{formatMarkTime(mark)}</p>
              {mark?.pending && <p className="mt-1 text-[11px] text-[var(--gold-dark)]">Aguardando envio</p>}
              {mark?.photoPending && !mark.pending && <p className="mt-1 text-[11px] text-[var(--gold-dark)]">Foto aguardando envio</p>}
              {mark && !mark.pending && <p className="mt-1 text-[11px] text-emerald-700">Recebida pelo servidor</p>}
            </div>;
          })}
        </div>
      </article>

      {(data?.pendencias?.length ?? 0) > 0 && <details className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm">
        <summary className="cursor-pointer font-semibold text-[var(--navy)]">{data?.pendencias?.length} jornada(s) anterior(es) incompleta(s) — Ver detalhes</summary>
        <ul className="mt-3 space-y-2 pl-5 text-slate-600">
          {data?.pendencias?.map(item => <li key={item.data}>{new Date(`${item.data}T12:00:00-03:00`).toLocaleDateString("pt-BR")}: última marcação foi {timelineLabels[item.ultima_marcacao].toLocaleLowerCase("pt-BR")}.</li>)}
        </ul>
      </details>}

      {draft && <div role="dialog" aria-modal="true" aria-label="Confirmar marcação" className="fixed inset-0 z-50 grid place-items-center bg-slate-950/60 p-3 sm:p-5">
        <section className="max-h-[96vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-4 shadow-2xl sm:p-6">
          <div className="flex items-start justify-between gap-4">
            <div><p className="text-xs font-bold tracking-[.15em] text-[var(--gold-dark)]">{mode === "teste" ? "MODO DE TESTE" : "ETHER NEXUS · PILOTO"}</p><h2 className="mt-1 text-2xl font-bold text-[var(--navy)]">{labels[draft.kind]}</h2></div>
            <button type="button" onClick={closeModal} disabled={sending} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold">Cancelar</button>
          </div>
          <section className="mt-4 rounded-xl border border-slate-200 bg-[var(--off-white)] p-4">
            <div className="flex items-center justify-between gap-3">
              <h3 className="font-semibold text-[var(--navy)]">Localização</h3>
              <button type="button" onClick={() => void requestLocation(draft.commandId)} disabled={sending || draft.locationPending} className="rounded-lg border border-[var(--gold-dark)] bg-white px-3 py-2 text-xs font-semibold text-[var(--navy)]">Tentar novamente</button>
            </div>
            <p role="status" className="mt-2 text-sm text-slate-700">{draft.locationText}</p>
          </section>
          {photoRequired(draft.kind) && <section className="mt-3 rounded-xl border border-slate-200 bg-[var(--off-white)] p-4">
            <div className="flex items-center justify-between gap-3">
              <h3 className="font-semibold text-[var(--navy)]">Câmera</h3>
              {!draft.cameraReady && <button type="button" onClick={() => void startCamera(draft.commandId)} disabled={sending} className="rounded-lg border border-[var(--gold-dark)] bg-white px-3 py-2 text-xs font-semibold text-[var(--navy)]">Tentar restabelecer</button>}
            </div>
            <video ref={video} muted playsInline className="mt-3 aspect-video w-full rounded-xl bg-slate-950 object-cover" />
            {draft.cameraText && <p role="status" className="mt-3 rounded-lg border border-slate-200 bg-white p-3 text-sm text-slate-700">{draft.cameraText}</p>}
            {draft.cameraReady && <p className="mt-2 text-sm text-slate-600">A foto será capturada ao clicar em “Marcar ponto”.</p>}
          </section>}
          <div className="mt-5 flex justify-end gap-2">
            <button type="button" onClick={closeModal} disabled={sending} className="rounded-lg border border-slate-300 px-4 py-2.5 text-sm font-semibold">Cancelar</button>
            <button type="button" onClick={() => void save()} disabled={sending} className="rounded-lg bg-[var(--navy)] px-5 py-2.5 text-sm font-bold text-white hover:bg-[var(--gold-dark)] disabled:opacity-60">{sending ? "Salvando…" : "Marcar ponto"}</button>
          </div>
        </section>
      </div>}

      {historyOpen && <div role="dialog" aria-modal="true" aria-label="Histórico individual" className="fixed inset-0 z-50 flex justify-end bg-slate-950/45">
        <section className="h-full w-full max-w-2xl overflow-y-auto bg-white p-4 shadow-2xl sm:p-6">
          <div className="flex items-start justify-between gap-4">
            <div><p className="text-xs font-bold tracking-[.14em] text-[var(--gold-dark)]">{mode === "teste" ? "HISTÓRICO DE TESTE" : "HISTÓRICO INDIVIDUAL"}</p><h2 className="mt-1 text-2xl font-bold text-[var(--navy)]">Suas marcações</h2></div>
            <button type="button" onClick={() => setHistoryOpen(false)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold">Fechar</button>
          </div>
          <div className="mt-5 grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
            <label className="text-xs font-semibold text-slate-600">Data inicial<input type="date" value={historyStart} max={historyEnd} onChange={event => setHistoryStart(event.target.value)} className="mt-1 w-full border px-3 py-2 text-sm" /></label>
            <label className="text-xs font-semibold text-slate-600">Data final<input type="date" value={historyEnd} min={historyStart} onChange={event => setHistoryEnd(event.target.value)} className="mt-1 w-full border px-3 py-2 text-sm" /></label>
            <button type="button" onClick={() => void loadHistory()} disabled={historyBusy} className="rounded-lg bg-[var(--navy)] px-4 py-2.5 text-sm font-semibold text-white">{historyBusy ? "Consultando…" : "Consultar"}</button>
          </div>
          {historyError && <p role="alert" className="mt-4 rounded-lg bg-rose-50 p-3 text-sm text-rose-800">{historyError}</p>}
          {historyData && historyData.mode === mode && (mode !== "teste" || historyData.testSessionId === sessionId)
            && (historyData.rangeStart !== historyStart || historyData.rangeEnd !== historyEnd)
            && <p className="mt-4 text-xs text-slate-500">Última consulta exibida: {historyData.rangeStart} a {historyData.rangeEnd}.</p>}
          {historyData && historyData.mode === mode && (mode !== "teste" || historyData.testSessionId === sessionId) && historyGroups.map(([day, marks]) => <section key={day} className="mt-5 rounded-xl border border-slate-200 p-4">
            <h3 className="font-semibold text-[var(--navy)]">{new Date(`${day}T12:00:00-03:00`).toLocaleDateString("pt-BR", { dateStyle: "long" })}</h3>
            <ol className="mt-2 divide-y divide-slate-100">
              {[...marks].sort((a, b) => sortTime(a) - sortTime(b)).map(mark => <li key={mark.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
                <div><strong className="text-slate-800">{timelineLabels[mark.tipo]}</strong><p className="mt-0.5 text-xs text-slate-500">{formatMarkTime(mark)} · {mark.pending ? "Aguardando envio" : mark.offline ? "Recebida após sincronização" : "Recebida pelo servidor"}{mark.photoPending ? " · foto aguardando envio" : ""}</p></div>
                <button type="button" onClick={() => setReceipt(mark)} className="rounded-lg border border-[var(--gold-dark)] px-3 py-2 text-xs font-semibold text-[var(--navy)]">Comprovante</button>
              </li>)}
            </ol>
          </section>)}
          {!historyBusy && !historyError && historyData?.mode === mode && (mode !== "teste" || historyData.testSessionId === sessionId) && historyGroups.length === 0 && <p className="mt-5 rounded-xl bg-[var(--off-white)] p-4 text-sm text-slate-600">Nenhuma marcação neste período.</p>}
          {!historyData && !historyBusy && !historyError && <p className="mt-5 text-sm text-slate-500">Selecione o período e consulte o histórico.</p>}
          <a href={reportHref} className="mt-5 inline-flex rounded-lg border border-[var(--gold-dark)] px-4 py-2.5 text-sm font-semibold text-[var(--navy)]">Baixar relatório CSV</a>
        </section>
      </div>}

      {receipt && <div role="dialog" aria-modal="true" aria-label="Comprovante de marcação" className="fixed inset-0 z-[60] grid place-items-center bg-slate-950/55 p-4">
        <section className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl">
          <div className="flex items-start justify-between gap-3"><div><p className="text-xs font-bold tracking-[.14em] text-[var(--gold-dark)]">COMPROVANTE {mode === "teste" ? "· TESTE" : ""}</p><h2 className="mt-1 text-xl font-bold text-[var(--navy)]">{timelineLabels[receipt.tipo]}</h2></div><button type="button" onClick={() => setReceipt(null)} className="rounded-lg border px-3 py-2 text-sm">Fechar</button></div>
          <dl className="mt-4 space-y-3 text-sm"><div><dt className="text-slate-500">Horário do evento</dt><dd className="font-semibold">{new Date(receipt.ocorrido_em ?? receipt.registrado_em).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}</dd></div><div><dt className="text-slate-500">Protocolo</dt><dd className="break-all font-mono text-xs">{receipt.protocolo}</dd></div>{receipt.offline && <div><dt className="text-slate-500">Recebido pelo servidor</dt><dd className="font-semibold">{receipt.sincronizado_em ? new Date(receipt.sincronizado_em).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }) : "Horário não informado"}</dd></div>}</dl>
        </section>
      </div>}
    </section>
  );
}

