/* eslint-disable @next/next/no-img-element */
"use client";

import { useCallback, useEffect, useState } from "react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { classifyLocation } from "@/lib/ponto/location-quality.mjs";

type Person = {
  usuario_id: string;
  nome: string;
  estado: string;
  marcacoes_no_dia: number;
  jornada: { minutos_trabalhados: number };
};
type Panel = { data: string; colaboradores: Person[] };
type DetailMark = {
  id: string;
  tipo: string;
  registrado_em: string;
  ocorrido_em?: string;
  sincronizado_em?: string | null;
  offline?: boolean;
  evidencia?: {
    localizacao?: string;
    latitude?: number;
    longitude?: number;
    precisao_metros?: number;
    foto?: string;
    foto_caminho?: string;
  };
  ocorrencias?: string[];
};
type Detail = { nome: string; marcacoes: DetailMark[] };

const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
const duration = (minutes: number) => `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")}`;
const photoText = (state?: string) => {
  if (state === "coletada") return "Foto registrada";
  if (state === "negada") return "Permissão da câmera negada";
  return "Foto indisponível nesta marcação";
};
const occurrenceText: Record<string, string> = {
  foto_indisponivel: "A câmera não forneceu uma foto para esta marcação.",
  localizacao_indisponivel: "O dispositivo não forneceu coordenadas.",
  localizacao_imprecisa: "A precisão ficou acima do limite configurado para o piloto.",
  local_nao_autorizado: "A localização ficou fora do local autorizado.",
};

export function EquipePonto({ empresa }: { empresa: string }) {
  const [data, setData] = useState<Panel | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [inicio, setInicio] = useState(today);
  const [fim, setFim] = useState(today);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);

  const load = useCallback(async () => {
    const response = await fetch(`/api/ponto/${empresa}/equipe?data=${inicio}`, { cache: "no-store" });
    if (response.ok) setData(await response.json() as Panel);
    else setNotice("A consulta da equipe não está disponível para este acesso.");
  }, [empresa, inicio]);

  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void load(); }, [load]);
  const people = (data?.colaboradores ?? []).filter(person =>
    person.nome.toLocaleLowerCase("pt-BR").includes(filter.toLocaleLowerCase("pt-BR")),
  );

  async function open(userId: string) {
    setSelected(userId);
    setDetail(null);
    setPhotoUrl(null);
    const response = await fetch(`/api/ponto/${empresa}/equipe?colaborador=${encodeURIComponent(userId)}&inicio=${inicio}&fim=${fim}`);
    if (response.ok) setDetail(await response.json() as Detail);
    else setNotice("Não foi possível consultar este colaborador.");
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

  return (
    <section className="mx-auto max-w-5xl">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-bold tracking-[.18em] text-[var(--gold-dark)]">GESTÃO · PILOTO</p>
          <h2 className="mt-1 font-serif text-3xl text-[var(--navy)]">Equipe</h2>
        </div>
        <button onClick={() => void load()} className="rounded-lg border px-4 py-2 text-sm font-semibold">Atualizar</button>
      </div>

      <div className="mt-5 flex flex-wrap gap-3 rounded-2xl border bg-white p-4">
        <label className="text-sm">De<input type="date" value={inicio} max={fim} onChange={event => setInicio(event.target.value)} className="ml-2 rounded border px-2 py-1" /></label>
        <label className="text-sm">Até<input type="date" value={fim} min={inicio} onChange={event => setFim(event.target.value)} className="ml-2 rounded border px-2 py-1" /></label>
        <input value={filter} onChange={event => setFilter(event.target.value)} placeholder="Buscar colaborador" aria-label="Buscar colaborador" className="rounded border px-3 py-1 text-sm" />
      </div>
      {notice && <p role="status" className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{notice}</p>}

      <article className="mt-5 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-serif text-xl text-[var(--navy)]">Situação da equipe</h3>
          <span className="text-sm text-slate-500">{people.length} colaborador(es)</span>
        </div>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b text-slate-500"><tr><th className="pb-2">Colaborador</th><th className="pb-2">Situação atual</th><th className="pb-2">Marcações</th><th className="pb-2">Horas no dia</th><th className="pb-2" /></tr></thead>
            <tbody>
              {people.map(person => <tr key={person.usuario_id} className="border-b last:border-0">
                <td className="py-3 font-semibold">{person.nome}</td>
                <td className="py-3 capitalize">{person.estado.replaceAll("_", " ")}</td>
                <td className="py-3">{person.marcacoes_no_dia}</td>
                <td className="py-3">{duration(person.jornada.minutos_trabalhados)}</td>
                <td><button onClick={() => void open(person.usuario_id)} className="text-xs font-bold text-[var(--gold-dark)]">Detalhes</button></td>
              </tr>)}
              {data && !people.length && <tr><td colSpan={5} className="py-5 text-slate-500">Nenhum colaborador encontrado.</td></tr>}
            </tbody>
          </table>
        </div>
      </article>

      {selected && <article className="mt-5 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-serif text-xl text-[var(--navy)]">{detail?.nome ?? "Detalhes do colaborador"}</h3>
          <a href={`/api/ponto/${encodeURIComponent(empresa)}/relatorio?${new URLSearchParams({ colaborador: selected, inicio, fim }).toString()}`} className="text-sm font-bold text-[var(--gold-dark)]">Baixar CSV</a>
        </div>
        {!detail && <p className="mt-4 text-sm text-slate-500">Carregando dados autorizados…</p>}
        {detail && <ul className="mt-4 divide-y text-sm">
          {detail.marcacoes.map(mark => {
            const evidence = mark.evidencia;
            const location = classifyLocation(evidence);
            const issues = [...new Set((mark.ocorrencias ?? []).map(item => occurrenceText[item] ?? "Existe uma pendência nesta marcação."))];
            return <li key={mark.id} className="py-4">
              <div className="flex flex-wrap justify-between gap-3">
                <strong className="capitalize">{mark.tipo}</strong>
                <span>{new Date(mark.ocorrido_em ?? mark.registrado_em).toLocaleString("pt-BR")}</span>
              </div>
              {mark.offline && <p className="mt-1 text-xs text-slate-500">Feita sem conexão. Recebida pelo servidor em {mark.sincronizado_em ? new Date(mark.sincronizado_em).toLocaleString("pt-BR") : "horário não informado"}.</p>}
              <div className="mt-2 grid gap-2 text-sm text-slate-700">
                <div>
                  <strong>Localização:</strong> {location.label}
                  {location.reason && <span className="ml-1 text-amber-800">— {location.reason}</span>}
                  {location.mapUrl && <> · <a href={location.mapUrl} target="_blank" rel="noreferrer" className="font-bold text-[var(--gold-dark)]">Abrir no mapa</a></>}
                </div>
                <div><strong>Foto:</strong> {photoText(evidence?.foto)} {evidence?.foto_caminho && <button onClick={() => void viewPhoto(evidence.foto_caminho)} className="ml-2 font-bold text-[var(--gold-dark)]">Ver foto</button>}</div>
                {issues.length > 0 && <ul className="list-inside list-disc text-amber-800">{issues.map(issue => <li key={issue}>{issue}</li>)}</ul>}
              </div>
            </li>;
          })}
          {!detail.marcacoes.length && <li className="py-4 text-slate-500">Nenhuma marcação no período.</li>}
        </ul>}
        {photoUrl && <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/70 p-4"><div className="max-h-[95vh] max-w-3xl rounded-xl bg-white p-4"><button onClick={() => setPhotoUrl(null)} className="mb-3 rounded border px-3 py-1 text-sm font-bold">Fechar foto</button><img src={photoUrl} alt="Evidência de marcação ampliada" className="max-h-[80vh] rounded-xl object-contain" /></div></div>}
      </article>}
    </section>
  );
}

