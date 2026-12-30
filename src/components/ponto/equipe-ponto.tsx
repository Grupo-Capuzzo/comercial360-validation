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
const kindLabels: Record<Kind, string> = { entrada: "Entrada", pausa: "Início do intervalo", retorno: "Retorno", saida: "Saída" };
const stateLabels: Record<string, string> = {
  em_jornada: "Em jornada",
  em_intervalo: "Em intervalo",
  jornada_encerrada: "Jornada encerrada",
  fora_da_jornada: "Fora da jornada",
};
const occurrenceText: Record<string, string> = {
  foto_indisponivel: "A câmera não forneceu uma foto para esta marcação.",
  localizacao_indisponivel: "O dispositivo não forneceu coordenadas.",
  localizacao_imprecisa: "A precisão ficou acima de 300 metros; a localização não comprova presença física.",
  local_nao_autorizado: "A localização ficou fora do local autorizado.",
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
  if (state === "aguardando_envio") return "Foto aguardando sincronização";
  if (state === "negada") return "Foto indisponível — permissão da câmera negada";
  return "Foto indisponível nesta marcação";
}

function statusClass(state: string) {
  if (state === "em_jornada") return "bg-sky-50 text-[var(--navy)]";
  if (state === "em_intervalo") return "bg-cyan-50 text-slate-800";
  if (state === "jornada_encerrada") return "bg-emerald-50 text-emerald-800";
  return "bg-slate-100 text-slate-600";
}

function sessionLabel(person: Person) {
  if (!person.sessao_inicio) return "Sessão atual";
  return `Sessão iniciada às ${new Date(person.sessao_inicio).toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" })}`;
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
      setNotice("As pendências locais de teste não estão disponíveis neste navegador.");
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
      if (showError) setNotice("Não foi possível consultar os detalhes desta pessoa.");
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
      if (requestId === panelSequence.current) setNotice("A consulta da equipe não está disponível neste momento.");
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
      setNotice("A foto não está disponível para este acesso.");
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
            <p className="text-xs font-bold tracking-[.16em] text-[var(--gold-dark)]">{mode === "teste" ? "PONTO CORPORATIVO · VISÃO DE TESTE" : "PONTO CORPORATIVO · GESTÃO"}</p>
            <h1 className="mt-1 text-2xl font-bold text-[var(--navy)] sm:text-3xl">Equipe</h1>
            <p className="mt-1 text-sm text-slate-600">{mode === "teste" ? "Registros isolados do modo de teste." : "Situação e marcações recebidas pelo servidor."}</p>
          </div>
        </div>
        <div className="flex gap-2"><a href={teamReportHref} className="rounded-lg border border-[var(--gold-dark)] bg-white px-4 py-2.5 text-sm font-semibold text-[var(--navy)]">Baixar CSV</a><button type="button" onClick={() => void load()} disabled={loading} className="rounded-lg bg-[var(--gold-dark)] px-4 py-2.5 text-sm font-semibold text-[#11100e] disabled:opacity-60">{loading ? "Atualizando…" : "Atualizar"}</button></div>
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
        <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="font-semibold text-[var(--navy)]">Pendências de teste neste dispositivo</h2><p className="mt-1 text-xs text-slate-600">As sessões anteriores permanecem separadas da sessão de teste atual.</p></div><span className="rounded-full bg-white px-3 py-1 text-xs font-semibold text-[var(--navy)]">{localPending.length} pendente(s)</span></div>
        <ul className="mt-3 divide-y divide-sky-100">
          {localPending.map(mark => {
            const location = classifyLocation({ latitude: mark.location.latitude, longitude: mark.location.longitude, precisao_metros: mark.location.accuracyMeters, localizacao: mark.location.state });
            const photoPending = mark.photoState === "coletada" && Boolean(mark.photo) && !mark.uploadedPath;
            const sessionText = mark.testSessionId === testSessionId ? "Sessão atual" : "Sessão anterior, preservada";
            return <li key={mark.commandId} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
              <div><strong>{kindLabels[mark.kind]}</strong><p className="mt-0.5 text-xs text-slate-600">{new Date(mark.occurredAt).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })} · {location.label}{location.reason ? ` — ${location.reason}` : ""}{location.mapUrl && <> · <a href={location.mapUrl} target="_blank" rel="noreferrer" className="font-semibold text-[var(--gold-dark)]">Abrir no mapa</a></>}</p><p className="mt-0.5 text-xs text-slate-500">{sessionText} · {mark.serverConfirmedAt ? photoPending ? "Marcação recebida; foto aguardando envio" : "Marcação recebida pelo servidor" : "Marcação aguardando envio"}</p><p className="mt-0.5 text-xs text-slate-500">{mark.photoState === "coletada" ? photoPending ? "Foto aguardando sincronização" : "Foto preservada para envio" : mark.photoState === "negada" ? "Foto indisponível — permissão da câmera negada" : mark.photoState === "indisponivel" ? "Foto indisponível nesta marcação" : "Sem foto para esta marcação"}</p></div>
              {mark.photoState === "coletada" && <button type="button" onClick={() => viewLocalPhoto(mark)} className="rounded-lg border border-[var(--gold-dark)] bg-white px-3 py-2 text-xs font-semibold text-[var(--navy)]">Ver foto</button>}
            </li>;
          })}
        </ul>
      </article>}

      <article className="rounded-2xl border bg-white p-4 sm:p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2"><h2 className="text-lg font-bold text-[var(--navy)]">Marcações por colaborador e data</h2><span className="text-xs text-slate-500">{people.length} registro(s)</span></div>
        <div className="hidden overflow-x-auto md:block">
          <table className="w-full min-w-[980px] text-left text-sm">
            <thead className="border-b border-slate-200"><tr><th className="pb-3 pr-3">Colaborador</th><th className="pb-3 pr-3">Situação</th><th className="pb-3 pr-3">Entrada</th><th className="pb-3 pr-3">Intervalo</th><th className="pb-3 pr-3">Retorno</th><th className="pb-3 pr-3">Saída</th><th className="pb-3 pr-3">Horas trabalhadas</th><th className="pb-3">Detalhes</th></tr></thead>
            <tbody>
              {people.map(person => {
                const values = totalsFor(person.marcacoes, person.data);
                const timeFor = (kind: Kind) => person.marcacoes.find(mark => mark.tipo === kind)?.horario;
                return <tr key={`${person.usuario_id}:${person.data}:${person.sessao_id ?? "real"}`} className="border-b border-slate-100 last:border-0">
                  <td className="py-3 pr-3 font-semibold text-slate-800">{person.nome}<span className="mt-0.5 block text-xs font-normal text-slate-500">{new Date(`${person.data}T12:00:00-03:00`).toLocaleDateString("pt-BR")}{mode === "teste" ? ` · ${sessionLabel(person)}` : ""}</span></td>
                  <td className="py-3 pr-3"><span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ${statusClass(person.estado)}`}>{stateLabels[person.estado] ?? "Fora da jornada"}</span></td>
                  {["entrada", "pausa", "retorno", "saida"].map(kind => <td key={kind} className="py-3 pr-3 tabular-nums text-slate-700">{timeFor(kind as Kind) ? new Date(timeFor(kind as Kind) as string).toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" }) : "—"}</td>)}
                  <td className="py-3 pr-3 font-semibold tabular-nums text-[var(--navy)]">{duration(values.worked)}</td>
                  <td className="py-3"><button type="button" onClick={() => void open(person.usuario_id)} className="rounded-lg border border-[var(--gold-dark)] px-3 py-2 text-xs font-semibold text-[var(--navy)]">Detalhes</button></td>
                </tr>;
              })}
              {!people.length && <tr><td colSpan={8} className="py-8 text-center text-sm text-slate-500">Nenhum colaborador encontrado neste período.</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="space-y-3 md:hidden">
          {people.map(person => {
            const values = totalsFor(person.marcacoes, person.data);
            return <article key={`${person.usuario_id}:${person.data}:${person.sessao_id ?? "real"}`} className="rounded-xl border border-slate-200 bg-[var(--off-white)] p-3 shadow-none">
              <div className="flex items-start justify-between gap-3"><div><h3 className="font-semibold text-[var(--navy)]">{person.nome}</h3><p className="text-xs text-slate-500">{new Date(`${person.data}T12:00:00-03:00`).toLocaleDateString("pt-BR")}{mode === "teste" ? ` · ${sessionLabel(person)}` : ""}</p></div><span className={`rounded-full px-2 py-1 text-[11px] font-semibold ${statusClass(person.estado)}`}>{stateLabels[person.estado] ?? "Fora da jornada"}</span></div>
              <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-xs"><div><dt className="text-slate-500">Entrada</dt><dd className="font-semibold">{formatCell(person, "entrada")}</dd></div><div><dt className="text-slate-500">Intervalo</dt><dd className="font-semibold">{formatCell(person, "pausa")}</dd></div><div><dt className="text-slate-500">Retorno</dt><dd className="font-semibold">{formatCell(person, "retorno")}</dd></div><div><dt className="text-slate-500">Saída</dt><dd className="font-semibold">{formatCell(person, "saida")}</dd></div><div className="col-span-2"><dt className="text-slate-500">Horas trabalhadas</dt><dd className="font-semibold text-[var(--navy)]">{duration(values.worked)}</dd></div></dl>
              <button type="button" onClick={() => void open(person.usuario_id)} className="mt-3 w-full rounded-lg border border-[var(--gold-dark)] bg-white px-3 py-2 text-xs font-semibold text-[var(--navy)]">Detalhes</button>
            </article>;
          })}
          {!people.length && <p className="py-6 text-center text-sm text-slate-500">Nenhum colaborador encontrado neste período.</p>}
        </div>
      </article>

      {selected && <div role="dialog" aria-modal="true" aria-label="Detalhes do colaborador" className="fixed inset-0 z-50 flex justify-end bg-slate-950/45">
        <section className="h-full w-full max-w-3xl overflow-y-auto bg-white p-4 shadow-2xl sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-xs font-bold tracking-[.14em] text-[var(--gold-dark)]">{mode === "teste" ? "DETALHES DE TESTE" : "DETALHES DA JORNADA"}</p><h2 className="mt-1 text-2xl font-bold text-[var(--navy)]">{detail?.nome ?? "Colaborador"}</h2><p className="mt-1 text-sm text-slate-600">{new Date(`${inicio}T12:00:00-03:00`).toLocaleDateString("pt-BR")} a {new Date(`${fim}T12:00:00-03:00`).toLocaleDateString("pt-BR")}</p></div><div className="flex gap-2"><a href={`/api/ponto/${encodeURIComponent(empresa)}/relatorio?${new URLSearchParams({ colaborador: selected, inicio, fim, ...(mode === "teste" ? { modo: "teste", sessao: testSessionId ?? "" } : {}) }).toString()}`} className="rounded-lg bg-[var(--clinical,#2e7dd7)] px-3 py-2 text-xs font-semibold text-white">Baixar relatório individual</a><button type="button" onClick={() => { setSelected(null); setDetail(null); setPhotoUrl(null); }} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold">Fechar</button></div></div>
          {!detail && <p className="mt-6 text-sm text-slate-500">Carregando marcações autorizadas…</p>}
          {detail && <div className="mt-5 space-y-4">
            {(() => {
              const groups = new Map<string, DetailMark[]>();
              for (const mark of detail.marcacoes) {
                const day = offlineQueue.day(mark.ocorrido_em ?? mark.registrado_em);
                const key = mode === "teste" ? `${mark.sessao_id ?? "sessao"}:${day}` : day;
                groups.set(key, [...(groups.get(key) ?? []), mark]);
              }
              const ordered = [...groups.entries()].sort(([a], [b]) => b.localeCompare(a));
              if (!ordered.length) return <p className="rounded-xl bg-[var(--off-white)] p-4 text-sm text-slate-600">Nenhuma marcação registrada neste período.</p>;
              return ordered.map(([key, marks]) => {
                const date = offlineQueue.day(marks[0].ocorrido_em ?? marks[0].registrado_em);
                const values = totalsFor(marks, date);
                return <article key={key} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-none sm:p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="font-bold text-[var(--navy)]">{new Date(`${date}T12:00:00-03:00`).toLocaleDateString("pt-BR", { dateStyle: "long" })}</h3>{mode === "teste" && <p className="mt-1 text-xs text-slate-500">Sessão de teste isolada</p>}</div><div className="flex gap-4 text-xs"><span><strong className="block text-slate-500">Trabalhadas</strong>{duration(values.worked)}</span><span><strong className="block text-slate-500">Intervalo</strong>{duration(values.paused)}</span></div></div>
                  <ol className="mt-4 divide-y divide-slate-100">
                    {[...marks].sort((a, b) => Date.parse(eventTime(a)) - Date.parse(eventTime(b))).map(mark => {
                      const local = localPending.find(item => item.commandId === mark.command_id);
                      const photoPending = Boolean(local && local.photoState === "coletada" && local.photo && !local.uploadedPath);
                      const evidence = photoPending ? { ...mark.evidencia, foto: "aguardando_envio" } : mark.evidencia;
                      const location = classifyLocation(locationData(mark));
                      const issues = [...new Set((mark.ocorrencias ?? []).filter(item => !(item === "foto_indisponivel" && photoPending)).map(item => occurrenceText[item] ?? "Há uma pendência nesta marcação."))];
                      return <li key={mark.id} className="py-4">
                        <div className="flex flex-wrap justify-between gap-3"><strong className="text-[var(--navy)]">{kindLabels[mark.tipo]}</strong><span className="text-sm tabular-nums text-slate-700">{new Date(eventTime(mark)).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}</span></div>
                        {mark.offline && <p className="mt-1 text-xs text-slate-500">Feita sem conexão. Recebida pelo servidor em {mark.sincronizado_em ? new Date(mark.sincronizado_em).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }) : "horário não informado"}.</p>}
                        <div className="mt-3 grid gap-2 text-sm text-slate-700">
                          <p><strong>Localização:</strong> {location.label}{location.reason && <span className="ml-1 text-slate-600">— {location.reason}</span>}{location.mapUrl && <> · <a href={location.mapUrl} target="_blank" rel="noreferrer" className="font-semibold text-[var(--gold-dark)]">Abrir no mapa</a></>}</p>
                          <p><strong>Foto:</strong> {photoText(evidence?.foto)} {evidence?.foto_caminho && <button type="button" onClick={() => void viewPhoto(evidence.foto_caminho)} className="ml-2 font-semibold text-[var(--gold-dark)]">Ampliar foto</button>}{photoPending && local?.photo && <button type="button" onClick={() => viewLocalPhoto(local)} className="ml-2 font-semibold text-[var(--gold-dark)]">Ver foto salva no dispositivo</button>}</p>
                          {issues.length > 0 && <ul className="list-inside list-disc text-xs text-slate-600">{issues.map(issue => <li key={issue}>{issue}</li>)}</ul>}
                        </div>
                      </li>;
                    })}
                  </ol>
                </article>;
              });
            })()}
          </div>}
        </section>
      </div>}

      {photoUrl && <div role="dialog" aria-modal="true" aria-label="Foto da marcação" className="fixed inset-0 z-[60] grid place-items-center bg-slate-950/75 p-4">
        <div className="max-h-[94vh] max-w-4xl rounded-2xl bg-white p-3 shadow-2xl sm:p-4"><div className="mb-3 flex justify-end"><button type="button" onClick={() => setPhotoUrl(null)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold">Fechar foto</button></div><img src={photoUrl} alt="Foto registrada na marcação" className="max-h-[82vh] max-w-full rounded-xl object-contain" /></div>
      </div>}
    </section>
  );
}

function formatCell(person: Person, kind: Kind) {
  const value = person.marcacoes.find(mark => mark.tipo === kind)?.horario;
  return value ? new Date(value).toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" }) : "—";
}


