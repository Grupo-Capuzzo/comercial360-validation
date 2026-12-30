/* eslint-disable @next/next/no-img-element */
"use client";

import Image from "next/image";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { offlineQueue, type OfflineMark } from "@/lib/ponto/offline-queue";
import { classifyLocation } from "@/lib/ponto/location-quality.mjs";

type Mode = "real" | "teste";
type Kind = "entrada" | "pausa" | "retorno" | "saida";
type TimeMark = { tipo: Kind; horario: string };
type Person = {
  usuario_id: string;
  nome: string;
  data: string;
  estado: string;
  sessao_id?: string;
  sessao_inicio?: string;
  marcacoes_no_dia: number;
  marcacoes: TimeMark[];
};
type Summary = { total_colaboradores: number; em_jornada: number; em_intervalo: number; jornadas_encerradas: number };
type Panel = { data: string; resumo: Summary; colaboradores: Person[] };
type DetailMark = {
  id: string;
  command_id?: string;
  tipo: Kind;
  registrado_em: string;
  ocorrido_em?: string;
  sincronizado_em?: string | null;
  offline?: boolean;
  protocolo: string;
  sessao_id?: string;
  evidencia?: {
    localizacao?: string;
    latitude?: number;
    longitude?: number;
    precisao_metros?: number;
    foto?: string;
    foto_caminho?: string;
  };
  ocorrencias?: string[];
  foto_pendente?: boolean;
};
type Detail = { nome: string; usuario_id?: string; marcacoes: DetailMark[] };

const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
const duration = (minutes: number) => `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")}`;
const kindLabels: Record<Kind, string> = { entrada: "Entrada", pausa: "In√≠cio do intervalo", retorno: "Retorno", saida: "Sa√≠da" };
const stateLabels: Record<string, string> = {
  em_jornada: "Em jornada",
  em_intervalo: "Em intervalo",
  jornada_encerrada: "Jornada encerrada",
  fora_da_jornada: "Fora da jornada",
};
const occurrenceText: Record<string, string> = {
  foto_indisponivel: "A c√¢mera n√£o forneceu uma foto para esta marca√ß√£o.",
  localizacao_indisponivel: "O dispositivo n√£o forneceu coordenadas.",
  localizacao_imprecisa: "A precis√£o ficou acima de 300 metros; a localiza√ß√£o n√£o comprova presen√ßa f√≠sica.",
  local_nao_autorizado: "A localiza√ß√£o ficou fora do local autorizado.",
};

function eventTime(mark: DetailMark | TimeMark) {
  return "horario" in mark ? mark.horario : mark.ocorrido_em ?? mark.registrado_em;
}

function totalsFor(marks: Array<DetailMark | TimeMark>, day: string) {
  let workStart: number | null = null;
  let breakStart: number | null = null;
  let worked = 0;
  let paused = 0;
  const ordered = [...marks].sort((a, b) => Date.parse(eventTime(a)) - Date.parse(eventTime(b)));
  for (const mark of ordered) {
    const at = Date.parse(eventTime(mark));
    if (mark.tipo === "entrada" || mark.tipo === "retorno") {
      if (mark.tipo === "retorno" && breakStart !== null) paused += Math.max(0, Math.floor((at - breakStart) / 60_000));
      breakStart = null;
      workStart = at;
    } else if (mark.tipo === "pausa" || mark.tipo === "saida") {
      if (workStart !== null) worked += Math.max(0, Math.floor((at - workStart) / 60_000));
      workStart = null;
      if (mark.tipo === "pausa") breakStart = at;
    }
  }
  if (day === today()) {
    if (workStart !== null) worked += Math.max(0, Math.floor((Date.now() - workStart) / 60_000));
    if (breakStart !== null) paused += Math.max(0, Math.floor((Date.now() - breakStart) / 60_000));
  }
  return { worked, paused };
}

function locationData(mark: DetailMark) {
  return {
    localizacao: mark.evidencia?.localizacao,
    latitude: mark.evidencia?.latitude,
    longitude: mark.evidencia?.longitude,
    precisao_metros: mark.evidencia?.precisao_metros,
  };
}

function photoText(state?: string) {
  if (state === "coletada") return "Foto registrada";
  if (state === "aguardando_envio") return "Foto aguardando sincroniza√ß√£o";
  if (state === "negada") return "Foto indispon√≠vel ‚Äî permiss√£o da c√¢mera negada";
  return "Foto indispon√≠vel nesta marca√ß√£o";
}

function statusClass(state: string) {
  if (state === "em_jornada") return "bg-sky-50 text-[var(--navy)]";
  if (state === "em_intervalo") return "bg-cyan-50 text-slate-800";
  if (state === "jornada_encerrada") return "bg-emerald-50 text-emerald-800";
  return "bg-slate-100 text-slate-600";
}

function sessionLabel(person: Person) {
  if (!person.sessao_inicio) return "Sess√£o atual";
  return `Sess√£o iniciada √†s ${new Date(person.sessao_inicio).toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" })}`;
}

export function EquipePonto({ empresa, mode, testSessionId }: { empresa: string; mode: Mode; testSessionId: string | null }) {
  const [data, setData] = useState<Panel | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [inicio, setInicio] = useState(today);
  const [fim, setFim] = useState(today);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [localPending, setLocalPending] = useState<OfflineMark[]>([]);
  const [loading, setLoading] = useState(false);
  const panelSequence = useRef(0);
  const detailSequence = useRef(0);

  const loadLocalPending = useCallback(async (userId: string) => {
    if (mode !== "teste") { setLocalPending([]); return; }
    try {
      const queue = await offlineQueue.list();
      setLocalPending(queue.filter(mark => mark.userId === userId && mark.companyId === empresa && mark.mode === "teste"));
    } catch {
      setNotice("As pend√™ncias locais de teste n√£o est√£o dispon√≠veis neste navegador.");
    }
  }, [empresa, mode]);

  const fetchDetail = useCallback(async (userId: string, showError = true) => {
    const requestId = ++detailSequence.current;
    const query = new URLSearchParams({ colaborador: userId, inicio, fim });
    if (mode === "teste") {
      query.set("modo", "teste");
      query.set("sessao", testSessionId ?? "");
    }
    const response = await fetch(`/api/ponto/${encodeURIComponent(empresa)}/equipe?${query.toString()}`, { cache: "no-store" });
    if (requestId !== detailSequence.current) return;
    if (!response.ok) {
      if (showError) setNotice("N√£o foi poss√≠vel consultar os detalhes desta pessoa.");
      return;
    }
    setDetail(await response.json() as Detail);
  }, [empresa, fim, inicio, mode, testSessionId]);

  const load = useCallback(async () => {
    const requestId = ++panelSequence.current;
    if (mode === "teste" && !testSessionId) {
      setData(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const query = new URLSearchParams({ inicio, fim });
      if (mode === "teste") {
        query.set("modo", "teste");
        query.set("sessao", testSessionId ?? "");
      }
      const response = await fetch(`/api/ponto/${encodeURIComponent(empresa)}/equipe?${query.toString()}`, { cache: "no-store" });
      if (!response.ok) throw new Error("team_unavailable");
      const next = await response.json() as Panel & { usuario_id?: string };
      if (requestId !== panelSequence.current) return;
      setData(next);
      if (next.usuario_id) await loadLocalPending(next.usuario_id);
      if (selected) await fetchDetail(selected, false);
    } catch {
      if (requestId === panelSequence.current) setNotice("A consulta da equipe n√£o est√° dispon√≠vel neste momento.");
    } finally {
      if (requestId === panelSequence.current) setLoading(false);
    }
  }, [empresa, fetchDetail, fim, inicio, loadLocalPending, mode, selected, testSessionId]);

  useEffect(() => {
    const initial = window.setTimeout(() => { void load(); }, 0);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 60_000);
    const onVisible = () => { if (document.visibilityState === "visible") void load(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load]);

  useEffect(() => () => {
    if (photoUrl?.startsWith("blob:")) URL.revokeObjectURL(photoUrl);
  }, [photoUrl]);

  const people = useMemo(() => (data?.colaboradores ?? []).filter(person =>
    person.nome.toLocaleLowerCase("pt-BR").includes(filter.toLocaleLowerCase("pt-BR")),
  ), [data?.colaboradores, filter]);

  async function open(userId: string) {
    setSelected(userId);
    setDetail(null);
    setPhotoUrl(null);
    await fetchDetail(userId);
  }

  async function viewPhoto(path: string | undefined) {
    if (!path) return;
    const object = path.replace(/^ponto-evidencias\//, "");
    const { data: signed, error } = await getSupabaseBrowserClient().storage.from("ponto-evidencias").createSignedUrl(object, 60);
    if (error || !signed?.signedUrl) {
      setNotice("A foto n√£o est√° dispon√≠vel para este acesso.");
      return;
    }
    setPhotoUrl(signed.signedUrl);
  }

  function viewLocalPhoto(mark: OfflineMark) {
    if (mark.uploadedPath) {
      void viewPhoto(`ponto-evidencias/${mark.uploadedPath}`);
      return;
    }
    if (mark.photo) setPhotoUrl(URL.createObjectURL(mark.photo));
  }

  const summary = data?.resumo ?? { total_colaboradores: 0, em_jornada: 0, em_intervalo: 0, jornadas_encerradas: 0 };
  const reportQuery = new URLSearchParams({ inicio, fim, equipe: "1" });
  if (mode === "teste") {
    reportQuery.set("modo", "teste");
    reportQuery.set("sessao", testSessionId ?? "");
  }
  const teamReportHref = `/api/ponto/${encodeURIComponent(empresa)}/relatorio?${reportQuery.toString()}`;

  return (
    <section className="mx-auto max-w-6xl space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <Image src="/portal/logos/grupo_word_dark.png" alt="Grupo Capuzzo" width={168} height={44} className="h-10 w-auto object-contain" />
          <div>
            <p className="text-xs font-bold tracking-[.16em] text-[var(--gold-dark)]">{mode === "teste" ? "PONTO CORPORATIVO ¬∑ VIS√ÉO DE TESTE" : "PONTO CORPORATIVO ¬∑ GEST√ÉO"}</p>
            <h1 className="mt-1 text-2xl font-bold text-[var(--navy)] sm:text-3xl">Equipe</h1>
            <p className="mt-1 text-sm text-slate-600">{mode === "teste" ? "Registros isolados do modo de teste." : "Situa√ß√£o e marca√ß√µes recebidas pelo servidor."}</p>
          </div>
        </div>
        <div className="flex gap-2"><a href={teamReportHref} className="rounded-lg border border-[var(--gold-dark)] bg-white px-4 py-2.5 text-sm font-semibold text-[var(--navy)]">Baixar CSV</a><button type="button" onClick={() => void load()} disabled={loading} className="rounded-lg bg-[var(--gold-dark)] px-4 py-2.5 text-sm font-semibold text-[#11100e] disabled:opacity-60">{loading ? "Atualizando‚Ä¶" : "Atualizar"}</button></div>
      </header>

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {[
          ["Total de colaboradores", summary.total_colaboradores],
          ["Em jornada", summary.em_jornada],
          ["Em intervalo", summary.em_intervalo],
          ["Jornadas encerradas", summary.jornadas_encerradas],
        ].map(([label, value]) => <article key={String(label)} className="rounded-2xl border bg-white p-4 sm:p-5">
          <p className="text-xs font-semibold text-slate-500">{label}</p><p className="mt-1 text-2xl font-bold tabular-nums text-[var(--navy)]">{value}</p>
        </article>)}
      </div>

      <div className="grid gap-3 rounded-2xl border border-slate-200 bg-white p-4 md:grid-cols-[minmax(12rem,1.5fr)_1fr_1fr_auto] md:items-end">
        <label className="text-xs font-semibold text-slate-600">Buscar colaborador<input value={filter} onChange={event => setFilter(event.target.value)} placeholder="Nome do colaborador" className="mt-1 w-full border px-3 py-2 text-sm" /></label>
        <label className="text-xs font-semibold text-slate-600">Data inicial<input type="date" value={inicio} max={fim} onChange={event => setInicio(event.target.value)} className="mt-1 w-full border px-3 py-2 text-sm" /></label>
        <label className="text-xs font-semibold text-slate-600">Data final<input type="date" value={fim} min={inicio} onChange={event => setFim(event.target.value)} className="mt-1 w-full border px-3 py-2 text-sm" /></label>
        <button type="button" onClick={() => void load()} disabled={loading} className="rounded-lg bg-[var(--navy)] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[var(--gold-dark)] disabled:opacity-60">Aplicar filtros</button>
      </div>

      {notice && <p role="status" className="rounded-xl border border-sky-100 bg-sky-50 px-4 py-3 text-sm text-[var(--navy)]">{notice}</p>}

      {mode === "teste" && localPending.length > 0 && <article className="rounded-2xl border border-sky-200 bg-sky-50 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="font-semibold text-[var(--navy)]">Pend√™ncias de teste neste dispositivo</h2><p className="mt-1 text-xs text-slate-600">As sess√µes anteriores permanecem separadas da sess√£o de teste atual.</p></div><span className="rounded-full bg-white px-3 py-1 text-xs font-semibold text-[var(--navy)]">{localPending.length} pendente(s)</span></div>
        <ul className="mt-3 divide-y divide-sky-100">
          {localPending.map(mark => {
            const location = classifyLocation({ latitude: mark.location.latitude, longitude: mark.location.longitude, precisao_metros: mark.location.accuracyMeters, localizacao: mark.location.state });
            const photoPending = mark.photoState === "coletada" && Boolean(mark.photo) && !mark.uploadedPath;
            const sessionText = mark.testSessionId === testSessionId ? "Sess√£o atual" : "Sess√£o anterior, preservada";
            return <li key={mark.commandId} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
              <div><strong>{kindLabels[mark.kind]}</strong><p className="mt-0.5 text-xs text-slate-600">{new Date(mark.occurredAt).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })} ¬∑ {location.label}{location.reason ? ` ‚Äî ${location.reason}` : ""}{location.mapUrl && <> ¬∑ <a href={location.mapUrl} target="_blank" rel="noreferrer" className="font-semibold text-[var(--gold-dark)]">Abrir no mapa</a></>}</p><p className="mt-0.5 text-xs text-slate-500">{sessionText} ¬∑ {mark.serverConfirmedAt ? photoPending ? "Marca√ß√£o recebida; foto aguardando envio" : "Marca√ß√£o recebida pelo servidor" : "Marca√ß√£o aguardando envio"}</p><p className="mt-0.5 text-xs text-slate-500">{mark.photoState === "coletada" ? photoPending ? "Foto aguardando sincroniza√ß√£o" : "Foto preservada para envio" : mark.photoState === "negada" ? "Foto indispon√≠vel ‚Äî permiss√£o da c√¢mera negada" : mark.photoState === "indisponivel" ? "Foto indispon√≠vel nesta marca√ß√£o" : "Sem foto para esta marca√ß√£o"}</p></div>
              {mark.photoState === "coletada" && <button type="button" onClick={() => viewLocalPhoto(mark)} className="rounded-lg border border-[var(--gold-dark)] bg-white px-3 py-2 text-xs font-semibold text-[var(--navy)]">Ver foto</button>}
            </li>;
          })}
        </ul>
      </article>}

      <article className="rounded-2xl border bg-white p-4 sm:p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2"><h2 className="text-lg font-bold text-[var(--navy)]">Marca√ß√µes por colaborador e data</h2><span className="text-xs text-slate-500">{people.length} registro(s)</span></div>
        <div className="hidden overflow-x-auto md:block">
          <table className="w-full min-w-[980px] text-left text-sm">
            <thead className="border-b border-slate-200"><tr><th className="pb-3 pr-3">Colaborador</th><th className="pb-3 pr-3">Situa√ß√£o</th><th className="pb-3 pr-3">Entrada</th><th className="pb-3 pr-3">Intervalo</th><th className="pb-3 pr-3">Retorno</th><th className="pb-3 pr-3">Sa√≠da</th><th className="pb-3 pr-3">Horas trabalhadas</th><th className="pb-3">Detalhes</th></tr></thead>
            <tbody>
              {people.map(person => {
                const values = totalsFor(person.marcacoes, person.data);
                const timeFor = (kind: Kind) => person.marcacoes.find(mark => mark.tipo === kind)?.horario;
                return <tr key={`${person.usuario_id}:${person.data}:${person.sessao_id ?? "real"}`} className="border-b border-slate-100 last:border-0">
                  <td className="py-3 pr-3 font-semibold text-slate-800">{person.nome}<span className="mt-0.5 block text-xs font-normal text-slate-500">{new Date(`${person.data}T12:00:00-03:00`).toLocaleDateString("pt-BR")}{mode === "teste" ? ` ¬∑ ${sessionLabel(person)}` : ""}</span></td>
                  <td className="py-3 pr-3"><span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ${statusClass(person.estado)}`}>{stateLabels[person.estado] ?? "Fora da jornada"}</span></td>
                  {["entrada", "pausa", "retorno", "saida"].map(kind => <td key={kind} className="py-3 pr-3 tabular-nums text-slate-700">{timeFor(kind as Kind) ? new Date(timeFor(kind as Kind) as string).toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" }) : "‚Äî"}</td>)}
                  <td className="py-3 pr-3 font-semibold tabular-nums text-[var(--navy)]">{duration(values.worked)}</td>
                  <td className="py-3"><button type="button" onClick={() => void open(person.usuario_id)} className="rounded-lg border border-[var(--gold-dark)] px-3 py-2 text-xs font-semibold text-[var(--navy)]">Detalhes</button></td>
                </tr>;
              })}
              {!people.length && <tr><td colSpan={8} className="py-8 text-center text-sm text-slate-500">Nenhum colaborador encontrado neste per√≠odo.</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="space-y-3 md:hidden">
          {people.map(person => {
            const values = totalsFor(person.marcacoes, person.data);
            return <article key={`${person.usuario_id}:${person.data}:${person.sessao_id ?? "real"}`} className="rounded-xl border border-slate-200 bg-[var(--off-white)] p-3 shadow-none">
              <div className="flex items-start justify-between gap-3"><div><h3 className="font-semibold text-[var(--navy)]">{person.nome}</h3><p className="text-xs text-slate-500">{new Date(`${person.data}T12:00:00-03:00`).toLocaleDateString("pt-BR")}{mode === "teste" ? ` ¬∑ ${sessionLabel(person)}` : ""}</p></div><span className={`rounded-full px-2 py-1 text-[11px] font-semibold ${statusClass(person.estado)}`}>{stateLabels[person.estado] ?? "Fora da jornada"}</span></div>
              <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-xs"><div><dw_4˜´hëÈÏ∂ªßq´^tµçïπ—ï»Å©’Õ—•ô‰µâï—›ïï∏ÅùÖ¿¥Ãà¯4(ÄÄÄÄÄÄÄÄÄÄÄÄÄÄÒ†ÃÅç±ÖÕÕ9ÖµîÙâôΩπ–µÕïµ•âΩ±êÅ—ï·–µmŸÖ»†¥µπÖŸ‰•tà˘1ΩçÖ±•ÈáüçºΩ†Ã¯4(ÄÄÄÄÄÄÄÄÄÄÄÄÄÄÒâ’——Ω∏Å—Â¡îÙââ’——Ω∏àÅΩπ±•ç¨ıÏ†§ÄÙ¯ÅŸΩ•êÅ…ï≈’ïÕ—1ΩçÖ—•Ω∏°ë…Öô–πçΩµµÖπë%ê•ÙÅë•ÕÖâ±ïêıÌÕïπë•πúÅÒÅë…Öô–π±ΩçÖ—•ΩπAïπë•πùÙÅç±ÖÕÕ9ÖµîÙâ…Ω’πëïêµ±úÅâΩ…ëï»ÅâΩ…ëï»µmŸÖ»†¥µùΩ±êµëÖ…¨•tÅâúµ›°•—îÅ¡‡¥ÃÅ¡‰¥»Å—ï·–µ·ÃÅôΩπ–µÕïµ•âΩ±êÅ—ï·–µmŸÖ»†¥µπÖŸ‰•tà˘Qïπ—Ö»ÅπΩŸÖµïπ—îΩâ’——Ω∏¯4(ÄÄÄÄÄÄÄÄÄÄÄÄΩë•ÿ¯4(ÄÄÄÄÄÄÄÄÄÄÄÄÒ¿Å…Ω±îÙâÕ—Ö—’ÃàÅç±ÖÕÕ9ÖµîÙâµ–¥»Å—ï·–µÕ¥Å—ï·–µÕ±Ö—î¥‹¿¿à˘Ìë…Öô–π±ΩçÖ—•ΩπQï·—ÙΩ¿¯4(ÄÄÄÄÄÄÄÄÄÄΩÕïç—•Ω∏¯4(ÄÄÄÄÄÄÄÄÄÅÌ¡°Ω—ΩIï≈’•…ïê°ë…Öô–π≠•πê§ÄòòÄÒÕïç—•Ω∏Åç±ÖÕÕ9ÖµîÙâµ–¥ÃÅ…Ω’πëïêµ·∞ÅâΩ…ëï»ÅâΩ…ëï»µÕ±Ö—î¥»¿¿ÅâúµmŸÖ»†¥µΩôòµ›°•—î•tÅ¿¥–à¯4(ÄÄÄÄÄÄÄÄÄÄÄÄÒë•ÿÅç±ÖÕÕ9ÖµîÙâô±ï‡Å•—ïµÃµçïπ—ï»Å©’Õ—•ô‰µâï—›ïï∏ÅùÖ¿¥Ãà¯4(ÄÄÄÄÄÄÄÄÄÄÄÄÄÄÒ†ÃÅç±ÖÕÕ9ÖµîÙâôΩπ–µÕïµ•âΩ±êÅ—ï·–µmŸÖ»†¥µπÖŸ‰•tà˘âµï…ÑΩ†Ã¯4(ÄÄÄÄÄÄÄÄÄÄÄÄÄÅÏÖë…Öô–πçÖµï…ÖIïÖë‰ÄòòÄÒâ’——Ω∏Å—Â¡îÙââ’——Ω∏àÅΩπ±•ç¨ıÏ†§ÄÙ¯ÅŸΩ•êÅÕ—Ö…—Öµï…Ñ°ë…Öô–πçΩµµÖπë%ê•ÙÅë•ÕÖâ±ïêıÌÕïπë•πùÙÅç±ÖÕÕ9ÖµîÙâ…Ω’πëïêµ±úÅâΩ…ëï»ÅâΩ…ëï»µmŸÖ»†¥µùΩ±êµëÖ…¨•tÅâúµ›°•—îÅ¡‡¥ÃÅ¡‰¥»Å—ï·–µ·ÃÅôΩπ–µÕïµ•âΩ±êÅ—ï·–µmŸÖ»†¥µπÖŸ‰•tà˘Qïπ—Ö»Å…ïÕ—Öâï±ïçï»Ωâ’——Ω∏˘Ù4(ÄÄÄÄÄÄÄÄÄÄÄÄΩë•ÿ¯4(ÄÄÄÄÄÄÄÄÄÄÄÄÒŸ•ëïºÅ…ïòıÌŸ•ëïΩÙÅµ’—ïêÅ¡±ÖÂÕ%π±•πîÅç±ÖÕÕ9ÖµîÙâµ–¥ÃÅÖÕ¡ïç–µŸ•ëïºÅ‹µô’±∞Å…Ω’πëïêµ·∞ÅâúµÕ±Ö—î¥‰‘¿ÅΩâ©ïç–µçΩŸï»àÄº¯4(ÄÄÄÄÄÄÄÄÄÄÄÅÌë…Öô–πçÖµï…ÖQï·–ÄòòÄÒ¿Å…Ω±îÙâÕ—Ö—’ÃàÅç±ÖÕÕ9ÖµîÙâµ–¥ÃÅ…Ω’πëïêµ±úÅâΩ…ëï»ÅâΩ…ëï»µÕ±Ö—î¥»¿¿Åâúµ›°•—îÅ¿¥ÃÅ—ï·–µÕ¥Å—ï·–µÕ±Ö—î¥‹¿¿à˘Ìë…Öô–πçÖµï…ÖQï·—ÙΩ¿˘Ù4(ÄÄÄÄÄÄÄÄÄÄÄÅÌë…Öô–πçÖµï…ÖIïÖë‰ÄòòÄÒ¿Åç±ÖÕÕ9ÖµîÙâµ–¥»Å—ï·–µÕ¥Å—ï·–µÕ±Ö—î¥ÿ¿¿à˘ÅôΩ—ºÅÕïÀÑÅçÖ¡—’…ÖëÑÅÖºÅç±•çÖ»Åï¥Éäq5Ö…çÖ»Å¡Ωπ—øät∏Ω¿˘Ù4(ÄÄÄÄÄÄÄÄÄÄΩÕïç—•Ω∏˘Ù4(ÄÄÄÄÄÄÄÄÄÄÒë•ÿÅç±ÖÕÕ9ÖµîÙâµ–¥‘Åô±ï‡Å©’Õ—•ô‰µïπêÅùÖ¿¥»à¯4(ÄÄÄÄÄÄÄÄÄÄÄÄÒâ’——Ω∏Å—Â¡îÙââ’——Ω∏àÅΩπ±•ç¨ıÌç±ΩÕï5ΩëÖ±ÙÅë•ÕÖâ±ïêıÌÕïπë•πùÙÅç±ÖÕÕ9ÖµîÙâ…Ω’πëïêµ±úÅâΩ…ëï»ÅâΩ…ëï»µÕ±Ö—î¥Ã¿¿Å¡‡¥–Å¡‰¥»∏‘Å—ï·–µÕ¥ÅôΩπ–µÕïµ•âΩ±êà˘Öπçï±Ö»Ωâ’——Ω∏¯4(ÄÄÄÄÄÄÄÄÄÄÄÄÒâ’——Ω∏Å—Â¡îÙââ’——Ω∏àÅΩπ±•ç¨ıÏ†§ÄÙ¯ÅŸΩ•êÅÕÖŸî†•ÙÅë•ÕÖâ±ïêıÌÕïπë•πùÙÅç±ÖÕÕ9ÖµîÙâ…Ω’πëïêµ±úÅâúµmŸÖ»†¥µùΩ±êµëÖ…¨•tÅ¡‡¥‘Å¡‰¥»∏‘Å—ï·–µÕ¥ÅôΩπ–µâΩ±êÅ—ï·–µlåƒƒƒ¿¡ïtÅ°ΩŸï»Èâ…•ù°—πïÕÃ¥‰‘Åë•ÕÖâ±ïêÈΩ¡Öç•—‰¥ÿ¿à˘ÌÕïπë•πúÄ¸ÄâMÖ±ŸÖπëøäòàÄËÄâ5Ö…çÖ»Å¡Ωπ—ºâÙΩâ’——Ω∏¯4(ÄÄÄÄÄÄÄÄÄÄΩë•ÿ¯4(ÄÄÄÄÄÄÄÄΩÕïç—•Ω∏¯4(ÄÄÄÄÄÄΩë•ÿ˘Ù4(4(ÄÄÄÄÄÅÌ°•Õ—Ω…Â=¡ï∏ÄòòÄÒë•ÿÅ…Ω±îÙâë•Ö±ΩúàÅÖ…•ÑµµΩëÖ∞Ùâ—…’îàÅÖ…•Ñµ±Öâï∞Ùâ!•Õ”Õ…•çºÅ•πë•Ÿ•ë’Ö∞àÅç±ÖÕÕ9ÖµîÙâô•·ïêÅ•πÕï–¥¿ÅË¥‘¿Åô±ï‡Å©’Õ—•ô‰µïπêÅâúµÕ±Ö—î¥‰‘¿º–‘à¯4(ÄÄÄÄÄÄÄÄÒÕïç—•Ω∏Åç±ÖÕÕ9ÖµîÙâ†µô’±∞Å‹µô’±∞ÅµÖ‡µ‹¥…·∞ÅΩŸï…ô±Ω‹µ‰µÖ’—ºÅâúµ›°•—îÅ¿¥–ÅÕ°ÖëΩ‹¥…·∞ÅÕ¥È¿¥ÿà¯4(ÄÄÄÄÄÄÄÄÄÄÒë•ÿÅç±ÖÕÕ9ÖµîÙâô±ï‡Å•—ïµÃµÕ—Ö…–Å©’Õ—•ô‰µâï—›ïï∏ÅùÖ¿¥–à¯4(ÄÄÄÄÄÄÄÄÄÄÄÄÒë•ÿ¯Ò¿Åç±ÖÕÕ9ÖµîÙâ—ï·–µ·ÃÅôΩπ–µâΩ±êÅ—…Öç≠•πúµl∏ƒ—ïµtÅ—ï·–µmŸÖ»†¥µùΩ±êµëÖ…¨•tà˘ÌµΩëîÄÙÙÙÄâ—ïÕ—îàÄ¸Äâ!%MSMI%<ÅÅQMQàÄËÄâ!%MSMI%<Å%9%Y%U0âÙΩ¿¯Ò†»Åç±ÖÕÕ9ÖµîÙâµ–¥ƒÅ—ï·–¥…·∞ÅôΩπ–µâΩ±êÅ—ï·–µmŸÖ»†¥µπÖŸ‰•tà˘M’ÖÃÅµÖ…çáü’ïÃΩ†»¯Ωë•ÿ¯4(ÄÄÄÄÄÄÄÄÄÄÄÄÒâ’——Ω∏Å—Â¡îÙââ’——Ω∏àÅΩπ±•ç¨ıÏ†§ÄÙ¯ÅÕï—!•Õ—Ω…Â=¡ï∏°ôÖ±Õî•ÙÅç±ÖÕÕ9ÖµîÙâ…Ω’πëïêµ±úÅâΩ…ëï»ÅâΩ…ëï»µÕ±Ö—î¥Ã¿¿Å¡‡¥ÃÅ¡‰¥»Å—ï·–µÕ¥ÅôΩπ–µÕïµ•âΩ±êà˘ïç°Ö»Ωâ’——Ω∏¯4(ÄÄÄÄÄÄÄÄÄÄΩë•ÿ¯4(ÄÄÄÄÄÄÄÄÄÄÒë•ÿÅç±ÖÕÕ9ÖµîÙâµ–¥‘Åù…•êÅùÖ¿¥ÃÅÕ¥Èù…•êµçΩ±Ãµl≈ô…|≈ô…}Ö’—ΩtÅÕ¥È•—ïµÃµïπêà¯4(ÄÄÄÄÄÄÄÄÄÄÄÄÒ±Öâï∞Åç±ÖÕÕ9ÖµîÙâ—ï·–µ·ÃÅôΩπ–µÕïµ•âΩ±êÅ—ï·–µÕ±Ö—î¥ÿ¿¿à˘Ö—ÑÅ•π•ç•Ö∞Ò•π¡’–Å—Â¡îÙâëÖ—îàÅŸÖ±’îıÌ°•Õ—Ω…ÂM—Ö…—ÙÅµÖ‡ıÌ°•Õ—Ω…ÂπëÙÅΩπ°ÖπùîıÌïŸïπ–ÄÙ¯ÅÕï—!•Õ—Ω…ÂM—Ö…–°ïŸïπ–π—Ö…ùï–πŸÖ±’î•ÙÅç±ÖÕÕ9ÖµîÙâµ–¥ƒÅ‹µô’±∞ÅâΩ…ëï»Å¡‡¥ÃÅ¡‰¥»Å—ï·–µÕ¥àÄº¯Ω±Öâï∞¯4(ÄÄÄÄÄÄÄÄÄÄÄÄÒ±Öâï∞Åç±ÖÕÕ9ÖµîÙâ—ï·–µ·ÃÅôΩπ–µÕïµ•âΩ±êÅ—ï·–µÕ±Ö—î¥ÿ¿¿à˘Ö—ÑÅô•πÖ∞Ò•π¡’–Å—Â¡îÙâëÖ—îàÅŸÖ±’îıÌ°•Õ—Ω…ÂπëÙÅµ•∏ıÌ°•Õ—Ω…ÂM—Ö…—ÙÅΩπ°ÖπùîıÌïŸïπ–ÄÙ¯ÅÕï—!•Õ—Ω…Âπê°ïŸïπ–π—Ö…ùï–πŸÖ±’î•ÙÅç±ÖÕÕ9ÖµîÙâµ–¥ƒÅ‹µô’±∞ÅâΩ…ëï»Å¡‡¥ÃÅ¡‰¥»Å—ï·–µÕ¥àÄº¯Ω±Öâï∞¯4(ÄÄÄÄÄÄÄÄÄÄÄÄÒâ’——Ω∏Å—Â¡îÙââ’——Ω∏àÅΩπ±•ç¨ıÏ†§ÄÙ¯ÅŸΩ•êÅ±ΩÖë!•Õ—Ω…‰†•ÙÅë•ÕÖâ±ïêıÌ°•Õ—Ω…Â	’ÕÂÙÅç±ÖÕÕ9ÖµîÙâ…Ω’πëïêµ±úÅâúµmŸÖ»†¥µùΩ±êµëÖ…¨•tÅ¡‡¥–Å¡‰¥»∏‘Å—ï·–µÕ¥ÅôΩπ–µÕïµ•âΩ±êÅ—ï·–µlåƒƒƒ¿¡ïtà˘Ì°•Õ—Ω…Â	’Õ‰Ä¸ÄâΩπÕ’±—ÖπëøäòàÄËÄâΩπÕ’±—Ö»âÙΩâ’——Ω∏¯4(ÄÄÄÄÄÄÄÄÄÄΩë•ÿ¯4(ÄÄÄÄÄÄÄÄÄÅÌ°•Õ—Ω…Â……Ω»ÄòòÄÒ¿Å…Ω±îÙâÖ±ï…–àÅç±ÖÕÕ9ÖµîÙâµ–¥–Å…Ω’πëïêµ±úÅâúµ…ΩÕî¥‘¿Å¿¥ÃÅ—ï·–µÕ¥Å—ï·–µ…ΩÕî¥‡¿¿à˘Ì°•Õ—Ω…Â……Ω…ÙΩ¿˘Ù4(ÄÄÄÄÄÄÄÄÄÅÌ°•Õ—Ω…ÂÖ—ÑÄòòÅ°•Õ—Ω…ÂÖ—ÑπµΩëîÄÙÙÙÅµΩëîÄòòÄ°µΩëîÄÑÙÙÄâ—ïÕ—îàÅÒÅ°•Õ—Ω…ÂÖ—Ñπ—ïÕ—MïÕÕ•Ωπ%êÄÙÙÙÅÕïÕÕ•Ωπ%ê§4(ÄÄÄÄÄÄÄÄÄÄÄÄòòÄ°°•Õ—Ω…ÂÖ—Ñπ…ÖπùïM—Ö…–ÄÑÙÙÅ°•Õ—Ω…ÂM—Ö…–ÅÒÅ°•Õ—Ω…ÂÖ—Ñπ…ÖπùïπêÄÑÙÙÅ°•Õ—Ω…Âπê§4(ÄÄÄÄÄÄÄÄÄÄÄÄòòÄÒ¿Åç±ÖÕÕ9ÖµîÙâµ–¥–Å—ï·–µ·ÃÅ—ï·–µÕ±Ö—î¥‘¿¿à˚i±—•µÑÅçΩπÕ’±—ÑÅï·•â•ëÑËÅÌ°•Õ—Ω…ÂÖ—Ñπ…ÖπùïM—Ö…—ÙÅÑÅÌ°•Õ—Ω…ÂÖ—Ñπ…ÖπùïπëÙ∏Ω¿˘Ù4(ÄÄÄÄÄÄÄÄÄÅÌ°•Õ—Ω…ÂÖ—ÑÄòòÅ°•Õ—Ω…ÂÖ—ÑπµΩëîÄÙÙÙÅµΩëîÄòòÄ°µΩëîÄÑÙÙÄâ—ïÕ—îàÅÒÅ°•Õ—Ω…ÂÖ—Ñπ—ïÕ—MïÕÕ•Ωπ%êÄÙÙÙÅÕïÕÕ•Ωπ%ê§ÄòòÅ°•Õ—Ω…Â…Ω’¡ÃπµÖ¿†°mëÖ‰∞ÅµÖ…≠Õt§ÄÙ¯ÄÒÕïç—•Ω∏Å≠ï‰ıÌëÖÂÙÅç±ÖÕÕ9ÖµîÙâµ–¥‘Å…Ω’πëïêµ·∞ÅâΩ…ëï»ÅâΩ…ëï»µÕ±Ö—î¥»¿¿Å¿¥–à¯4(ÄÄÄÄÄÄÄÄÄÄÄÄÒ†ÃÅç±ÖÕÕ9ÖµîÙâôΩπ–µÕïµ•âΩ±êÅ—ï·–µmŸÖ»†¥µπÖŸ‰•tà˘Ìπï‹ÅÖ—î°ÄëÌëÖÂıPƒ»Ë¿¿Ë¿¿¥¿ÃË¿¡Ä§π—Ω1ΩçÖ±ïÖ—ïM—…•πú†â¡–µ	Hà∞ÅÏÅëÖ—ïM—Â±îËÄâ±ΩπúàÅÙ•ÙΩ†Ã¯4(ÄÄÄÄÄÄÄÄÄÄÄÄÒΩ∞Åç±ÖÕÕ9ÖµîÙâµ–¥»Åë•Ÿ•ëîµ‰Åë•Ÿ•ëîµÕ±Ö—î¥ƒ¿¿à¯4(ÄÄÄÄÄÄÄÄÄÄÄÄÄÅÌl∏∏πµÖ…≠ÕtπÕΩ…–†°Ñ∞Åà§ÄÙ¯ÅÕΩ…—Q•µî°Ñ§Ä¥ÅÕΩ…—Q•µî°à§§πµÖ¿°µÖ…¨ÄÙ¯ÄÒ±§Å≠ï‰ıÌµÖ…¨π•ëÙÅç±ÖÕÕ9ÖµîÙâô±ï‡Åô±ï‡µ›…Ö¿Å•—ïµÃµçïπ—ï»Å©’Õ—•ô‰µâï—›ïï∏ÅùÖ¿¥ÃÅ¡‰¥ÃÅ—ï·–µÕ¥à¯4(ÄÄÄÄÄÄÄÄÄÄÄÄÄÄÄÄÒë•ÿ¯ÒÕ—…ΩπúÅç±ÖÕÕ9ÖµîÙâ—ï·–µÕ±Ö—î¥‡¿¿à˘Ì—•µï±•πï1Öâï±ÕmµÖ…¨π—•¡ΩuÙΩÕ—…Ωπú¯Ò¿Åç±ÖÕÕ9ÖµîÙâµ–¥¿∏‘Å—ï·–µ·ÃÅ—ï·–µÕ±Ö—î¥‘¿¿à˘ÌôΩ…µÖ—5Ö…≠Q•µî°µÖ…¨•ÙÉ
‹ÅÌµÖ…¨π¡ïπë•πúÄ¸Äâù’Ö…ëÖπëºÅïπŸ•ºàÄËÅµÖ…¨πΩôô±•πîÄ¸ÄâIïçïâ•ëÑÅÖ√ÕÃÅÕ•πç…Ωπ•ÈáüçºàÄËÄâIïçïâ•ëÑÅ¡ï±ºÅÕï…Ÿ•ëΩ»âıÌµÖ…¨π¡°Ω—ΩAïπë•πúÄ¸ÄàÉ
‹ÅôΩ—ºÅÖù’Ö…ëÖπëºÅïπŸ•ºàÄËÄàâÙΩ¿¯Ωë•ÿ¯4(ÄÄÄÄÄÄÄÄÄÄÄÄÄÄÄÄÒâ’——Ω∏Å—Â¡îÙââ’——Ω∏àÅΩπ±•ç¨ıÏ†§ÄÙ¯ÅÕï—Iïçï•¡–°µÖ…¨•ÙÅç±ÖÕÕ9ÖµîÙâ…Ω’πëïêµ±úÅâΩ…ëï»ÅâΩ…ëï»µmŸÖ»†¥µùΩ±êµëÖ…¨•tÅ¡‡¥ÃÅ¡‰¥»Å—ï·–µ·ÃÅôΩπ–µÕïµ•âΩ±êÅ—ï·–µmŸÖ»†¥µπÖŸ‰•tà˘Ωµ¡…ΩŸÖπ—îΩâ’——Ω∏¯4(ÄÄÄÄÄÄÄÄÄÄÄÄÄÄΩ±§¯•Ù4(ÄÄÄÄÄÄÄÄÄÄÄÄΩΩ∞¯4(ÄÄÄÄÄÄÄÄÄÄΩÕïç—•Ω∏¯•Ù4(ÄÄÄÄÄÄÄÄÄÅÏÖ°•Õ—Ω…Â	’Õ‰ÄòòÄÖ°•Õ—Ω…Â……Ω»ÄòòÅ°•Õ—Ω…ÂÖ—Ñ¸πµΩëîÄÙÙÙÅµΩëîÄòòÄ°µΩëîÄÑÙÙÄâ—ïÕ—îàÅÒÅ°•Õ—Ω…ÂÖ—Ñπ—ïÕ—MïÕÕ•Ωπ%êÄÙÙÙÅÕïÕÕ•Ωπ%ê§ÄòòÅ°•Õ—Ω…Â…Ω’¡Ãπ±ïπù—†ÄÙÙÙÄ¿ÄòòÄÒ¿Åç±ÖÕÕ9ÖµîÙâµ–¥‘Å…Ω’πëïêµ·∞ÅâúµmŸÖ»†¥µΩôòµ›°•—î•tÅ¿¥–Å—ï·–µÕ¥Å—ï·–µÕ±Ö—î¥ÿ¿¿à˘9ïπ°’µÑÅµÖ…çáüçºÅπïÕ—îÅ¡ïÀµΩëº∏Ω¿˘Ù4(ÄÄÄÄÄÄÄÄÄÅÏÖ°•Õ—Ω…ÂÖ—ÑÄòòÄÖ°•Õ—Ω…Â	’Õ‰ÄòòÄÖ°•Õ—Ω…Â……Ω»ÄòòÄÒ¿Åç±ÖÕÕ9ÖµîÙâµ–¥‘Å—ï·–µÕ¥Å—ï·–µÕ±Ö—î¥‘¿¿à˘Mï±ïç•ΩπîÅºÅ¡ïÀµΩëºÅîÅçΩπÕ’±—îÅºÅ°•Õ”Õ…•çº∏Ω¿˘Ù4(ÄÄÄÄÄÄÄÄÄÄÒÑÅ°…ïòıÌ…ï¡Ω…—!…ïôÙÅç±ÖÕÕ9ÖµîÙâµ–¥‘Å•π±•πîµô±ï‡Å…Ω’πëïêµ±úÅâΩ…ëï»ÅâΩ…ëï»µmŸÖ»†¥µùΩ±êµëÖ…¨•tÅ¡‡¥–Å¡‰¥»∏‘Å—ï·–µÕ¥ÅôΩπ–µÕïµ•âΩ±êÅ—ï·–µmŸÖ»†¥µπÖŸ‰•tà˘	Ö•·Ö»Å…ï±Ö”Õ…•ºÅMXΩÑ¯4(ÄÄÄÄÄÄÄÄΩÕïç—•Ω∏¯4(ÄÄÄÄÄÄΩë•ÿ˘Ù4(4(ÄÄÄÄÄÅÌ…ïçï•¡–ÄòòÄÒë•ÿÅ…Ω±îÙâë•Ö±ΩúàÅÖ…•ÑµµΩëÖ∞Ùâ—…’îàÅÖ…•Ñµ±Öâï∞ÙâΩµ¡…ΩŸÖπ—îÅëîÅµÖ…çáüçºàÅç±ÖÕÕ9ÖµîÙâô•·ïêÅ•πÕï–¥¿ÅËµlÿ¡tÅù…•êÅ¡±Öçîµ•—ïµÃµçïπ—ï»ÅâúµÕ±Ö—î¥‰‘¿º‘‘Å¿¥–à¯4(ÄÄÄÄÄÄÄÄÒÕïç—•Ω∏Åç±ÖÕÕ9ÖµîÙâ‹µô’±∞ÅµÖ‡µ‹µµêÅ…Ω’πëïê¥…·∞ÅâΩ…ëï»ÅâΩ…ëï»µÕ±Ö—î¥»¿¿Åâúµ›°•—îÅ¿¥‘ÅÕ°ÖëΩ‹¥…·∞à¯4(ÄÄÄÄÄÄÄÄÄÄÒë•ÿÅç±ÖÕÕ9ÖµîÙâô±ï‡Å•—ïµÃµÕ—Ö…–Å©’Õ—•ô‰µâï—›ïï∏ÅùÖ¿¥Ãà¯Òë•ÿ¯Ò¿Åç±ÖÕÕ9ÖµîÙâ—ï·–µ·ÃÅôΩπ–µâΩ±êÅ—…Öç≠•πúµl∏ƒ—ïµtÅ—ï·–µmŸÖ»†¥µùΩ±êµëÖ…¨•tà˘=5AI=Y9QÅÌµΩëîÄÙÙÙÄâ—ïÕ—îàÄ¸Äã
‹ÅQMQàÄËÄàâÙΩ¿¯Ò†»Åç±ÖÕÕ9ÖµîÙâµ–¥ƒÅ—ï·–µ·∞ÅôΩπ–µâΩ±êÅ—ï·–µmŸÖ»†¥µπÖŸ‰•tà˘Ì—•µï±•πï1Öâï±Õm…ïçï•¡–π—•¡ΩuÙΩ†»¯Ωë•ÿ¯Òâ’——Ω∏Å—Â¡îÙââ’——Ω∏àÅΩπ±•ç¨ıÏ†§ÄÙ¯ÅÕï—Iïçï•¡–°π’±∞•ÙÅç±ÖÕÕ9ÖµîÙâ…Ω’πëïêµ±úÅâΩ…ëï»Å¡‡¥ÃÅ¡‰¥»Å—ï·–µÕ¥à˘ïç°Ö»Ωâ’——Ω∏¯Ωë•ÿ¯4(ÄÄÄÄÄÄÄÄÄÄÒë∞Åç±ÖÕÕ9ÖµîÙâµ–¥–ÅÕ¡Öçîµ‰¥ÃÅ—ï·–µÕ¥à¯Òë•ÿ¯Òë–Åç±ÖÕÕ9ÖµîÙâ—ï·–µÕ±Ö—î¥‘¿¿à˘!ΩÀÖ…•ºÅëºÅïŸïπ—ºΩë–¯ÒëêÅç±ÖÕÕ9ÖµîÙâôΩπ–µÕïµ•âΩ±êà˘Ìπï‹ÅÖ—î°…ïçï•¡–πΩçΩ……•ëΩ}ï¥Ä¸¸Å…ïçï•¡–π…ïù•Õ—…ÖëΩ}ï¥§π—Ω1ΩçÖ±ïM—…•πú†â¡–µ	Hà∞ÅÏÅ—•µïiΩπîËÄâµï…•çÑΩMÖΩ}AÖ’±ºàÅÙ•ÙΩëê¯Ωë•ÿ¯Òë•ÿ¯Òë–Åç±ÖÕÕ9ÖµîÙâ—ï·–µÕ±Ö—î¥‘¿¿à˘A…Ω—ΩçΩ±ºΩë–¯ÒëêÅç±ÖÕÕ9ÖµîÙââ…ïÖ¨µÖ±∞ÅôΩπ–µµΩπºÅ—ï·–µ·Ãà˘Ì…ïçï•¡–π¡…Ω—ΩçΩ±ΩÙΩëê¯Ωë•ÿ˘Ì…ïçï•¡–πΩôô±•πîÄòòÄÒë•ÿ¯Òë–Åç±ÖÕÕ9ÖµîÙâ—ï·–µÕ±Ö—î¥‘¿¿à˘Iïçïâ•ëºÅ¡ï±ºÅÕï…Ÿ•ëΩ»Ωë–¯ÒëêÅç±ÖÕÕ9ÖµîÙâôΩπ–µÕïµ•âΩ±êà˘Ì…ïçï•¡–πÕ•πç…Ωπ•ÈÖëΩ}ï¥Ä¸Åπï‹ÅÖ—î°…ïçï•¡–πÕ•πç…Ωπ•ÈÖëΩ}ï¥§π—Ω1ΩçÖ±ïM—…•πú†â¡–µ	Hà∞ÅÏÅ—•µïiΩπîËÄâµï…•çÑΩMÖΩ}AÖ’±ºàÅÙ§ÄËÄâ!ΩÀÖ…•ºÅªçºÅ•πôΩ…µÖëºâÙΩëê¯Ωë•ÿ˘ÙΩë∞¯4(ÄÄÄÄÄÄÄÄΩÕïç—•Ω∏¯4(ÄÄÄÄÄÄΩë•ÿ˘Ù4(ÄÄÄÄΩÕïç—•Ω∏¯4(ÄÄ§Ï4)Ù4(4(