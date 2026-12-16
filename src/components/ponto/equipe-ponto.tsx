"use client";
import { useCallback, useEffect, useState } from "react";

type Day = { saldo_minutos: number | null; minutos_trabalhados: number; minutos_previstos: number | null };
type Person = { usuario_id: string; estado: string; marcacoes_no_dia: number; jornada: Day };
type Panel = { data: string; colaboradores: Person[]; pendencias: number };
const display = (minutes: number | null) => minutes === null ? "Escala não cadastrada" : `${minutes >= 0 ? "+" : "−"}${String(Math.floor(Math.abs(minutes) / 60)).padStart(2,"0")}h${String(Math.abs(minutes) % 60).padStart(2,"0")}`;

export function EquipePonto({ empresa }: { empresa: string }) {
  const [data, setData] = useState<Panel | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const load = useCallback(async () => { const response = await fetch(`/api/ponto/${empresa}/equipe`, { cache: "no-store" }); if (response.ok) setData(await response.json() as Panel); else setNotice("A consulta da equipe não está disponível para este acesso."); }, [empresa]);
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void load(); }, [load]);
  const people = (data?.colaboradores ?? []).filter(person => person.usuario_id.includes(filter));
  const counts = people.reduce((all, person) => ({ ...all, [person.estado]: (all[person.estado] ?? 0) + 1 }), {} as Record<string, number>);
  return <section className="mx-auto max-w-5xl"><div className="flex flex-wrap items-end justify-between gap-3"><div><p className="text-xs font-bold tracking-[.18em] text-[var(--gold-dark)]">GESTÃO · PILOTO</p><h2 className="mt-1 font-serif text-3xl text-[var(--navy)]">Equipe</h2></div><button onClick={() => void load()} className="rounded-lg border px-4 py-2 text-sm font-semibold">Atualizar</button></div>
    <div className="mt-6 grid gap-3 sm:grid-cols-4"><Metric label="Em jornada" value={counts.em_jornada ?? 0}/><Metric label="Em intervalo" value={counts.em_intervalo ?? 0}/><Metric label="Fora da jornada" value={counts.fora_da_jornada ?? 0}/><Metric label="Pendências" value={data?.pendencias ?? 0}/></div>
    {notice && <p role="status" className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{notice}</p>}
    <article className="mt-5 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"><div className="flex flex-wrap items-center justify-between gap-3"><h3 className="font-serif text-xl text-[var(--navy)]">Situação da equipe</h3><input value={filter} onChange={event => setFilter(event.target.value)} placeholder="Filtrar por identificador" aria-label="Filtrar colaborador" className="rounded-lg border px-3 py-2 text-sm"/></div><p className="mt-2 text-sm text-slate-500">A identificação nominal será exibida quando o diretório corporativo for integrado; nenhum nome demonstrativo é usado.</p><div className="mt-4 overflow-x-auto"><table className="w-full text-left text-sm"><thead className="border-b text-slate-500"><tr><th className="pb-2">Colaborador</th><th className="pb-2">Situação</th><th className="pb-2">Marcações</th><th className="pb-2">Saldo do dia</th></tr></thead><tbody>{people.map(person=><tr key={person.usuario_id} className="border-b last:border-0"><td className="py-3 font-mono text-xs">{person.usuario_id}</td><td className="py-3 capitalize">{person.estado.replaceAll("_"," ")}</td><td className="py-3">{person.marcacoes_no_dia}</td><td className="py-3">{display(person.jornada.saldo_minutos)}</td></tr>)}{data && !people.length && <tr><td colSpan={4} className="py-5 text-slate-500">Nenhum colaborador corresponde ao filtro.</td></tr>}</tbody></table></div></article>
  </section>;
}
function Metric({ label, value }: { label: string; value: number }) { return <article className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm"><p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</p><p className="mt-2 text-2xl font-semibold text-[var(--navy)]">{value}</p></article>; }

