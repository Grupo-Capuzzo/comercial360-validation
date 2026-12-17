"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

type Kind = "entrada" | "pausa" | "retorno" | "saida";
type Mark = { id: string; tipo: string; registrado_em: string; protocolo: string; evidencia?: { localizacao: string; foto: string } };
type Day = { minutos_trabalhados: number; provisorio: boolean };
type Data = { estado: string; gestao: boolean; opcoes: Kind[]; marcacoes: Mark[]; historico: Mark[]; jornada?: Day };
type Evidence = { state: "coletada" | "indisponivel" | "negada"; latitude?: number; longitude?: number; accuracyMeters?: number };
type Photo = { state: "coletada" | "indisponivel" | "negada" | "nao_aplicavel"; storagePath?: string };
type Pending = { kind: Kind; commandId: string; location: Evidence; photo: Photo };

const labels: Record<Kind, string> = { entrada: "Marcar entrada", pausa: "Iniciar intervalo", retorno: "Retornar do intervalo", saida: "Marcar saída" };

function locate(): Promise<Evidence> {
  return new Promise(resolve => {
    if (!navigator.geolocation) return resolve({ state: "indisponivel" });
    navigator.geolocation.getCurrentPosition(
      point => resolve({ state: "coletada", latitude: point.coords.latitude, longitude: point.coords.longitude, accuracyMeters: point.coords.accuracy }),
      error => resolve({ state: error.code === error.PERMISSION_DENIED ? "negada" : "indisponivel" }),
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 0 },
    );
  });
}

async function takePhoto(companyId: string, commandId: string, required: boolean): Promise<Photo> {
  if (!required) return { state: "nao_aplicavel" };
  if (!navigator.mediaDevices?.getUserMedia) return { state: "indisponivel" };
  let stream: MediaStream | undefined;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } } });
    const video = document.createElement("video");
    video.srcObject = stream;
    await video.play();
    const scale = Math.min(1, 1280 / Math.max(video.videoWidth, 1));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.floor(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.floor(video.videoHeight * scale));
    canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", 0.82));
    if (!blob) return { state: "indisponivel" };
    const { data: { user } } = await getSupabaseBrowserClient().auth.getUser();
    if (!user) return { state: "indisponivel" };
    const path = `${user.id}/${companyId}/${commandId}.jpg`;
    const { error } = await getSupabaseBrowserClient().storage.from("ponto-evidencias").upload(path, blob, { contentType: "image/jpeg", upsert: false });
    return error ? { state: "indisponivel" } : { state: "coletada", storagePath: `ponto-evidencias/${path}` };
  } catch (error) {
    return { state: error instanceof DOMException && error.name === "NotAllowedError" ? "negada" : "indisponivel" };
  } finally { stream?.getTracks().forEach(track => track.stop()); }
}

export function MeuPonto({ empresa, onGestao }: { empresa: string; onGestao?: (value: boolean) => void }) {
  const [data, setData] = useState<Data | null>(null);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const pending = useRef<Pending | null>(null);
  const load = useCallback(async () => {
    const response = await fetch(`/api/ponto/${empresa}`, { cache: "no-store" });
    if (!response.ok) { setNotice("Não foi possível consultar seu ponto agora."); return; }
    const next = await response.json() as Data;
    setData(next); onGestao?.(next.gestao === true);
  }, [empresa, onGestao]);
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void load(); }, [load]);

  async function mark(kind: Kind) {
    if (loading) return;
    setLoading(true); setNotice(null);
    try {
      let command = pending.current;
      if (!command || command.kind !== kind) {
        const commandId = crypto.randomUUID();
        const [location, photo] = await Promise.all([locate(), takePhoto(empresa, commandId, kind === "entrada" || kind === "saida")]);
        command = { kind, commandId, location, photo }; pending.current = command;
      }
      const response = await fetch(`/api/ponto/${empresa}`, { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": command.commandId }, body: JSON.stringify({ companyId: empresa, commandId: command.commandId, kind: command.kind, location: command.location, photo: command.photo }) });
      if (!response.ok) { const error = await response.json().catch(() => null) as { code?: string } | null; throw new Error(error?.code); }
      const result = await response.json() as { marcacao_id: string; registrado_em: string };
      pending.current = null;
      setNotice(`Marcação confirmada. Protocolo ${result.marcacao_id} às ${new Date(result.registrado_em).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}.`);
      await load();
    } catch (error) {
      setNotice(error instanceof Error && error.message === "mark_failed" ? "A sequência da jornada mudou. Atualize a página antes de tentar novamente." : "Não foi possível registrar agora. Verifique a conexão e tente novamente; a tentativa será reenviada com o mesmo protocolo.");
    } finally { setLoading(false); }
  }

  const minutes = (value: number | undefined | null) => value === null || value === undefined ? "—" : `${Math.floor(Math.abs(value) / 60)}h${String(Math.abs(value) % 60).padStart(2, "0")}`;
  const options = data?.opcoes ?? [];
  return <section className="mx-auto max-w-5xl"><p className="text-xs font-bold tracking-[.18em] text-[var(--gold-dark)]">ETHER NEXUS · PILOTO</p><div className="flex flex-wrap items-end justify-between gap-3"><h1 className="mt-1 font-serif text-3xl text-[var(--navy)]">Meu ponto</h1><a href={`/api/ponto/${empresa}/relatorio`} className="rounded-lg border px-4 py-2 text-sm font-bold text-[var(--navy)]">Baixar relatório</a></div><div className="mt-6 grid gap-5 lg:grid-cols-[1.45fr_.85fr]"><article className="rounded-2xl border border-slate-200 bg-white p-7 shadow-sm"><p className="text-sm text-slate-500">Situação atual</p><h2 className="mt-1 font-serif text-2xl capitalize text-[var(--navy)]">{data?.estado?.replaceAll("_", " ") ?? "Carregando"}</h2><div className="mt-8 grid gap-3 sm:grid-cols-2">{options.map(kind => <button key={kind} disabled={loading} onClick={() => void mark(kind)} className="rounded-xl bg-[var(--navy)] px-5 py-4 font-bold text-white disabled:opacity-60">{loading ? "Registrando…" : labels[kind]}</button>)}</div>{notice && <p role="status" className="mt-3 rounded-lg bg-sky-50 p-3 text-sm text-sky-900">{notice}</p>}</article><aside className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"><p className="text-xs font-bold tracking-[.14em] text-slate-500">HORAS TRABALHADAS HOJE</p><p className="mt-3 text-3xl font-semibold text-[var(--navy)]">{minutes(data?.jornada?.minutos_trabalhados)}</p><p className="mt-2 text-sm text-slate-600">{data?.jornada?.provisorio ? "Total provisório enquanto a jornada estiver aberta." : "Total calculado pelas marcações do dia."}</p><p className="mt-3 text-xs text-slate-500">A foto é solicitada na entrada e saída. A localização é tentada em todas as marcações; indisponibilidades ficam registradas.</p></aside></div><article className="mt-5 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"><h2 className="font-serif text-xl text-[var(--navy)]">Marcações de hoje</h2><ol className="mt-4 divide-y">{(data?.marcacoes ?? []).map(mark => <li key={mark.id} className="flex flex-wrap justify-between gap-3 py-3 text-sm"><span className="font-semibold capitalize">{mark.tipo}</span><span>{new Date(mark.registrado_em).toLocaleString("pt-BR")}</span><span className="font-mono text-xs text-slate-500">{mark.protocolo}</span><span className="text-xs text-slate-500">GPS: {mark.evidencia?.localizacao ?? "—"} · Foto: {mark.evidencia?.foto ?? "—"}</span></li>)}{!data?.marcacoes?.length && <li className="py-4 text-sm text-slate-500">Nenhuma marcação hoje.</li>}</ol></article><article className="mt-5 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"><h2 className="font-serif text-xl text-[var(--navy)]">Histórico individual</h2><ol className="mt-4 divide-y">{(data?.historico ?? []).map(mark => <li key={mark.id} className="flex flex-wrap justify-between gap-4 py-3 text-sm"><span className="font-semibold capitalize">{mark.tipo}</span><span>{new Date(mark.registrado_em).toLocaleString("pt-BR")}</span><span className="font-mono text-xs text-slate-500">{mark.protocolo}</span></li>)}{!data?.historico?.length && <li className="py-4 text-sm text-slate-500">Nenhuma marcação registrada.</li>}</ol></article></section>;
}

