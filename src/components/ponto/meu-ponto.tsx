"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { offlineQueue, type OfflineMark } from "@/lib/ponto/offline-queue";

type Kind = "entrada" | "pausa" | "retorno" | "saida";
type EvidenceState = "coletada" | "indisponivel" | "negada" | "nao_aplicavel";
type Evidence = { state: EvidenceState; latitude?: number; longitude?: number; accuracyMeters?: number };
type Mark = {
  id: string;
  tipo: Kind;
  registrado_em: string;
  ocorrido_em?: string;
  sincronizado_em?: string | null;
  offline?: boolean;
  protocolo: string;
  pending?: boolean;
  conflict?: boolean;
};
type Data = {
  data?: string;
  estado: string;
  gestao: boolean;
  opcoes: Kind[];
  marcacoes: Mark[];
  historico: Mark[];
  pendencias?: { data: string; ultima_marcacao: Kind }[];
  jornada?: { minutos_trabalhados: number; provisorio: boolean };
};
type LocationResult = { location: Evidence; text: string };
type Draft = {
  kind: Kind;
  commandId: string;
  location: Evidence;
  locationText: string;
  locationPending: boolean;
  cameraReady: boolean;
  cameraText: string | null;
};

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

function locationTextFor(error: GeolocationPositionError) {
  if (error.code === error.PERMISSION_DENIED) return { state: "negada" as const, text: "Permissão de localização negada. Você pode continuar e a ocorrência ficará registrada." };
  if (error.code === error.TIMEOUT) return { state: "indisponivel" as const, text: "A localização demorou demais. Tente novamente ou continue sem ela." };
  return { state: "indisponivel" as const, text: "A localização não está disponível. Tente novamente ou continue sem ela." };
}

function getLocation(): Promise<LocationResult> {
  return new Promise(resolve => {
    if (!navigator.geolocation) {
      resolve({ location: { state: "indisponivel" }, text: "Este navegador não oferece localização. Você pode continuar sem ela." });
      return;
    }
    navigator.geolocation.getCurrentPosition(
      position => resolve({
        location: {
          state: "coletada",
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
          accuracyMeters: position.coords.accuracy,
        },
        text: `Localização capturada com precisão aproximada de ${Math.round(position.coords.accuracy)} m.`,
      }),
      error => {
        const result = locationTextFor(error);
        resolve({ location: { state: result.state }, text: result.text });
      },
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: 0 },
    );
  });
}

function cameraError(error: unknown) {
  if (error instanceof DOMException && error.name === "NotAllowedError") return "Permissão da câmera negada. A marcação poderá ser salva sem foto.";
  if (error instanceof DOMException && error.name === "NotFoundError") return "Nenhuma câmera foi encontrada. A marcação poderá ser salva sem foto.";
  if (error instanceof DOMException && error.name === "NotReadableError") return "A câmera está em uso por outro aplicativo. Feche-o e tente novamente.";
  return "Não foi possível iniciar a câmera. Tente restabelecê-la ou continue sem foto.";
}

function sortTime(mark: Mark) { return Date.parse(mark.ocorrido_em ?? mark.registrado_em); }

function workedMinutes(marks: Mark[]) {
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
  if (started !== null) total += Math.max(0, Math.floor((Date.now() - started) / 60_000));
  return total;
}

function isConflictCode(code: string) {
  return ["daily_mark_exists", "invalid_mark_sequence", "ponto_command_conflict"].includes(code);
}

export function MeuPonto({ empresa, onGestao }: { empresa: string; onGestao?: (value: boolean) => void }) {
  const [data, setData] = useState<Data | null>(null);
  const [pending, setPending] = useState<OfflineMark[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [sending, setSending] = useState(false);
  const video = useRef<HTMLVideoElement | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const locationAttempt = useRef<{ commandId: string; promise: Promise<LocationResult> } | null>(null);
  const flushing = useRef(false);

  const refreshPending = useCallback(async (userId: string) => {
    const local = await offlineQueue.list();
    setPending(local.filter(mark => mark.userId === userId && mark.companyId === empresa));
  }, [empresa]);

  const load = useCallback(async () => {
    const sb = getSupabaseBrowserClient();
    let userId: string | null = null;
    try {
      const { data: sessionData } = await sb.auth.getSession();
      userId = sessionData.session?.user.id ?? null;
    } catch { /* A sessão em cache pode continuar disponível durante uma falha de rede. */ }

    if (userId) {
      try { await refreshPending(userId); }
      catch { setNotice("O armazenamento local não está disponível neste navegador."); }
    }

    try {
      const response = await fetch(`/api/ponto/${empresa}`, { cache: "no-store" });
      if (response.ok) {
        const next = await response.json() as Data;
        setData(next);
        onGestao?.(next.gestao === true);
        if (userId) {
          try { await offlineQueue.saveSnapshot(userId, empresa, next); } catch { /* O registro no servidor continua válido. */ }
        }
        return;
      }
      if (response.status === 401) {
        setNotice("Sua sessão precisa ser renovada quando a conexão retornar.");
      } else {
        setNotice("Não foi possível consultar o ponto no servidor agora.");
      }
    } catch {
      if (!userId) setNotice("Entre no Portal enquanto houver conexão para habilitar o registro offline.");
    }

    if (userId) {
      try {
        const cached = await offlineQueue.loadSnapshot<Data>(userId, empresa);
        if (cached) {
          setData(cached);
          onGestao?.(cached.gestao === true);
          return;
        }
      } catch { /* Sem cache, mantemos a mensagem de erro da consulta. */ }
      if (!navigator.onLine) setNotice("Sem conexão e sem uma consulta anterior salva neste dispositivo.");
    }
  }, [empresa, onGestao, refreshPending]);

  const stopCamera = useCallback(() => {
    stream.current?.getTracks().forEach(track => track.stop());
    stream.current = null;
  }, []);

  useEffect(() => {
    void load();
    return () => stopCamera();
  }, [load, stopCamera]);

  function closeModal() {
    stopCamera();
    locationAttempt.current = null;
    setDraft(null);
  }

  async function requestLocation(commandId: string) {
    setDraft(current => current?.commandId === commandId
      ? { ...current, locationPending: true, locationText: "Obtendo localização…" }
      : current);
    const promise = getLocation();
    locationAttempt.current = { commandId, promise };
    const result = await promise;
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
    const path = mark.uploadedPath ?? `${mark.userId}/${mark.companyId}/${mark.commandId}.jpg`;
    if (mark.uploadedPath) return path;
    if (!mark.photo) throw new Error("photo_blob_missing");

    const bucket = sb.storage.from("ponto-evidencias");
    const uploaded = await bucket.upload(path, mark.photo, { contentType: "image/jpeg", upsert: false });
    if (uploaded.error) {
      const status = (uploaded.error as { statusCode?: string | number }).statusCode;
      const alreadyExists = String(status) === "409" || /already exists|resource exists/i.test(uploaded.error.message);
      if (!alreadyExists) throw new Error("photo_upload_failed");
      const folder = `${mark.userId}/${mark.companyId}`;
      const listed = await bucket.list(folder, { search: `${mark.commandId}.jpg`, limit: 10 });
      if (listed.error || !listed.data?.some(file => file.name === `${mark.commandId}.jpg`)) {
        throw new Error("photo_upload_failed");
      }
    }

    mark.uploadedPath = path;
    await offlineQueue.update(mark);
    return path;
  }, []);

  const sendMark = useCallback(async (mark: OfflineMark) => {
    let photoPath: string | undefined;
    if (mark.photo && mark.photoState === "coletada") photoPath = await uploadPhoto(mark);

    let response: Response;
    try {
      response = await fetch(`/api/ponto/${empresa}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": mark.commandId },
        body: JSON.stringify({
          companyId: empresa,
          commandId: mark.commandId,
          kind: mark.kind,
          occurredAt: mark.occurredAt,
          offline: mark.offline,
          location: mark.location,
          photo: {
            state: mark.photoState,
            ...(photoPath ? { storagePath: `ponto-evidencias/${photoPath}` } : {}),
          },
        }),
      });
    } catch {
      throw new Error("network_pending");
    }

    if (!response.ok) {
      const body = await response.json().catch(() => ({})) as { code?: string };
      if (response.status === 409 && isConflictCode(body.code ?? "mark_failed")) throw new Error(body.code);
      if (response.status === 401 || response.status === 403) throw new Error("session_pending");
      throw new Error("network_pending");
    }
    await response.json().catch(() => null);
    await offlineQueue.remove(mark.commandId);
  }, [empresa, uploadPhoto]);

  const flush = useCallback(async () => {
    if (!navigator.onLine || flushing.current) return 0;
    flushing.current = true;
    const sb = getSupabaseBrowserClient();
    let userId: string | null = null;
    try {
      const { data: authData } = await sb.auth.getUser();
      userId = authData.user?.id ?? null;
    } catch { userId = null; }
    if (!userId) { flushing.current = false; return 0; }

    const work = async () => {
      let done = 0;
      const local = await offlineQueue.list();
      const queue = local
        .filter(mark => mark.userId === userId && mark.companyId === empresa && mark.status === "pendente")
        .sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt));
      for (const mark of queue) {
        if (!navigator.onLine) break;
        try {
          await sendMark(mark);
          done += 1;
        } catch (error) {
          const code = error instanceof Error ? error.message : "network_pending";
          if (isConflictCode(code)) {
            mark.status = "conflito";
            mark.error = "Conflito com marcação diária ou sequência. O registro foi preservado para análise.";
          } else {
            mark.status = "pendente";
            mark.error = code === "photo_upload_failed"
              ? "Foto capturada aguardando envio ao servidor."
              : code === "session_pending"
                ? "A sessão precisa ser renovada para sincronizar esta marcação."
                : "Aguardando conexão com o servidor.";
            if (code !== "session_pending") mark.offline = true;
          }
          await offlineQueue.update(mark);
          if (code === "photo_upload_failed") setNotice("A foto não foi enviada. O registro e a foto continuam salvos neste dispositivo; haverá nova tentativa automaticamente.");
          else if (code === "session_pending") setNotice("Sua sessão precisa ser renovada para sincronizar. O registro continua salvo neste dispositivo.");
          else if (isConflictCode(code)) setNotice("Pendência de sincronização: o registro foi preservado e precisa ser revisto.");
          else setNotice("O servidor não respondeu. O registro continua salvo neste dispositivo; haverá nova tentativa automaticamente.");
          break;
        }
      }
      await refreshPending(userId as string);
      if (done > 0) {
        await load();
        setNotice("Sincronização concluída.");
      }
      return done;
    };

    try {
      const lockManager = navigator.locks;
      if (lockManager) return await lockManager.request(`ponto-sync:${userId}:${empresa}`, work);
      return await work();
    } catch {
      setNotice("Pendência de sincronização. Os dados continuam salvos neste dispositivo.");
      return 0;
    } finally {
      flushing.current = false;
    }
  }, [empresa, load, refreshPending, sendMark]);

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
      const count = await flush();
      const local = await offlineQueue.list();
      const remains = local.some(item => item.commandId === mark.commandId);
      if (!remains) setNotice(count > 0 ? "Ponto registrado com sucesso." : "Ponto registrado com sucesso.");
      else if (local.find(item => item.commandId === mark.commandId)?.status === "conflito") {
        setNotice("Pendência de sincronização: o registro foi preservado e precisa ser revisto.");
      } else {
        setNotice("Ponto salvo no dispositivo. Aguardando conexão.");
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "offline_save_failed";
      if (message === "daily_mark_pending") setNotice("Já existe uma marcação deste tipo aguardando sincronização neste dispositivo.");
      else if (message === "session_required") setNotice("A sessão do Portal não está disponível. Conecte-se e entre novamente antes de marcar.");
      else setNotice("Não foi possível salvar a marcação neste dispositivo. Verifique o armazenamento e tente novamente.");
    } finally {
      setSending(false);
    }
  }

  const today = offlineQueue.day(new Date().toISOString());
  const pendingToday = useMemo(() => pending.filter(mark => offlineQueue.day(mark.occurredAt) === today), [pending, today]);
  const retryablePending = pending.some(mark => mark.status === "pendente");
  const conflictedPending = pending.filter(mark => mark.status === "conflito").length;
  const localConflictToday = pendingToday.some(mark => mark.status === "conflito");
  const marksToday = useMemo(() => {
    const serverMarks = (data?.marcacoes ?? []).map(mark => ({ ...mark, ocorrido_em: mark.ocorrido_em ?? mark.registrado_em }));
    const localMarks: Mark[] = pendingToday.map(mark => ({
      id: mark.commandId,
      tipo: mark.kind,
      registrado_em: mark.occurredAt,
      ocorrido_em: mark.occurredAt,
      protocolo: mark.commandId,
      pending: true,
      conflict: mark.status === "conflito",
    }));
    return [...serverMarks, ...localMarks].sort((a, b) => sortTime(a) - sortTime(b));
  }, [data?.marcacoes, pendingToday]);
  const lastToday = marksToday.at(-1)?.tipo;
  const currentState = localConflictToday ? "pendencia_sincronizacao" : stateFor(lastToday);
  const available = localConflictToday ? [] : optionsAfter(lastToday);
  const minutes = pendingToday.length ? workedMinutes(marksToday) : data?.jornada?.minutos_trabalhados;
  const duration = minutes === undefined ? "—" : `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")}`;

  return (
    <section className="mx-auto max-w-5xl">
      <p className="text-xs font-bold tracking-[.18em] text-[var(--gold-dark)]">ETHER NEXUS · PILOTO</p>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="mt-1 font-serif text-3xl text-[var(--navy)]">Meu ponto</h1>
        <a href={`/api/ponto/${empresa}/relatorio`} className="rounded-lg border px-4 py-2 text-sm font-bold text-[var(--navy)]">Baixar relatório</a>
      </div>

      <div className="mt-6 grid gap-5 lg:grid-cols-[1.45fr_.85fr]">
        <article className="rounded-2xl border border-slate-200 bg-white p-7 shadow-sm">
          <p className="text-sm text-slate-500">Situação atual</p>
          <h2 className="mt-1 font-serif text-2xl capitalize text-[var(--navy)]">
            {currentState.replaceAll("_", " ")}
          </h2>
          <div className="mt-8 grid gap-3 sm:grid-cols-2">
            {available.map(kind => (
              <button key={kind} onClick={() => open(kind)} disabled={sending}
                className="rounded-xl bg-[var(--navy)] px-5 py-4 font-bold text-white disabled:opacity-60">
                {labels[kind]}
              </button>
            ))}
          </div>
          {!available.length && currentState === "jornada_encerrada" && <p className="mt-4 text-sm text-slate-600">Jornada encerrada.</p>}
          {notice && <p role="status" className="mt-3 rounded-lg bg-sky-50 p-3 text-sm text-sky-900">{notice}</p>}
          {pending.length > 0 && <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm text-amber-800">
            <p>
              {pending.length - conflictedPending > 0 && `${pending.length - conflictedPending} marcação(ões) aguardando sincronização.`}
              {conflictedPending > 0 && `${pending.length - conflictedPending > 0 ? " " : ""}${conflictedPending} marcação(ões) precisam de análise.`}
            </p>
            {retryablePending && <button type="button" onClick={() => void flush()} className="rounded-md border border-amber-300 px-3 py-1.5 text-xs font-semibold text-amber-950 hover:bg-amber-100">
              Tentar enviar novamente
            </button>}
          </div>}
        </article>
        <aside className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <p className="text-xs font-bold tracking-[.14em] text-slate-500">HORAS TRABALHADAS HOJE</p>
          <p className="mt-3 text-3xl font-semibold text-[var(--navy)]">{duration}</p>
          <p className="mt-2 text-sm text-slate-600">
            {pendingToday.length ? "Total provisório, incluindo marcações ainda salvas neste dispositivo." : data?.jornada?.provisorio ? "Total provisório enquanto a jornada estiver aberta." : "Total calculado pelas marcações do dia."}
          </p>
        </aside>
      </div>

      {(data?.pendencias?.length ?? 0) > 0 && (
        <article className="mt-5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
          <strong>Jornadas anteriores incompletas:</strong>
          <ul className="mt-2 list-inside list-disc">
            {data?.pendencias?.map(item => <li key={item.data}>{new Date(`${item.data}T12:00:00-03:00`).toLocaleDateString("pt-BR")}: última marcação foi {labels[item.ultima_marcacao].toLocaleLowerCase("pt-BR")}.</li>)}
          </ul>
          <p className="mt-2">Essas pendências não impedem a entrada de hoje. Nenhuma saída foi criada automaticamente.</p>
        </article>
      )}

      <article className="mt-5 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="font-serif text-xl text-[var(--navy)]">Marcações de hoje</h2>
        <ol className="mt-4 divide-y">
          {marksToday.map(mark => <li key={mark.id} className="flex flex-wrap justify-between gap-3 py-3 text-sm">
            <strong className="capitalize">{mark.tipo}</strong>
            <span>{new Date(mark.ocorrido_em ?? mark.registrado_em).toLocaleString("pt-BR")}</span>
            <span className="font-mono text-xs text-slate-500">{mark.pending ? "Aguardando sincronização" : mark.protocolo}</span>
          </li>)}
          {!marksToday.length && <li className="py-4 text-sm text-slate-500">Nenhuma marcação hoje.</li>}
        </ol>
      </article>

      <article className="mt-5 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="font-serif text-xl text-[var(--navy)]">Histórico individual</h2>
        <ol className="mt-4 divide-y">
          {(data?.historico ?? []).map(mark => <li key={mark.id} className="flex flex-wrap justify-between gap-4 py-3 text-sm">
            <strong className="capitalize">{mark.tipo}</strong>
            <span>{new Date(mark.ocorrido_em ?? mark.registrado_em).toLocaleString("pt-BR")}</span>
            <span className="font-mono text-xs text-slate-500">{mark.protocolo}</span>
          </li>)}
          {!data?.historico?.length && <li className="py-4 text-sm text-slate-500">Nenhuma marcação registrada.</li>}
        </ol>
      </article>

      {draft && <div role="dialog" aria-modal="true" aria-label="Confirmar marcação" className="fixed inset-0 z-50 grid place-items-center bg-slate-950/60 p-4">
        <section className="max-h-[95vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-white p-6 shadow-2xl">
          <div className="flex items-start justify-between gap-4">
            <div><p className="text-xs font-bold tracking-[.15em] text-[var(--gold-dark)]">MARCAÇÃO · PILOTO</p><h2 className="mt-1 font-serif text-2xl text-[var(--navy)]">{labels[draft.kind]}</h2></div>
            <button onClick={closeModal} disabled={sending} className="rounded border px-3 py-1 text-sm">Cancelar</button>
          </div>
          <section className="mt-5 rounded-xl border p-4">
            <div className="flex items-center justify-between gap-3">
              <h3 className="font-semibold text-[var(--navy)]">Localização</h3>
              <button onClick={() => void requestLocation(draft.commandId)} disabled={sending || draft.locationPending} className="rounded border px-3 py-1 text-sm font-semibold">Tentar novamente</button>
            </div>
            <p role="status" className="mt-2 text-sm text-slate-700">{draft.locationText}</p>
          </section>
          {photoRequired(draft.kind) && <section className="mt-4 rounded-xl border p-4">
            <div className="flex items-center justify-between gap-3">
              <h3 className="font-semibold text-[var(--navy)]">Câmera</h3>
              <button onClick={() => void startCamera(draft.commandId)} disabled={sending} className="rounded border px-3 py-1 text-sm font-semibold">Restabelecer câmera</button>
            </div>
            <video ref={video} muted playsInline className="mt-3 aspect-video w-full rounded-lg bg-slate-950 object-cover" />
            {draft.cameraText && <p role="status" className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{draft.cameraText}</p>}
            {draft.cameraReady && <p className="mt-2 text-sm text-slate-600">A foto será capturada quando você clicar em “Marcar ponto”.</p>}
          </section>}
          <div className="mt-6 flex justify-end gap-3">
            <button onClick={closeModal} disabled={sending} className="rounded-lg border px-4 py-2 text-sm font-semibold">Cancelar</button>
            <button onClick={() => void save()} disabled={sending} className="rounded-lg bg-[var(--navy)] px-4 py-2 text-sm font-bold text-white disabled:opacity-60">{sending ? "Salvando…" : "Marcar ponto"}</button>
          </div>
        </section>
      </div>}
    </section>
  );
}
