"use client";

import { useState } from "react";

type Tab = "meu-ponto" | "equipe";

const marks = [
  { label: "Entrada", time: "08:02", detail: "Localização registrada", tone: "bg-emerald-500" },
  { label: "Início do intervalo", time: "12:03", detail: "Localização registrada", tone: "bg-amber-400" },
  { label: "Retorno", time: "13:01", detail: "Localização registrada", tone: "bg-sky-500" },
];

const team = [
  ["Maria Eduarda", "Em jornada", "+01h12", "bg-emerald-50 text-emerald-800"],
  ["João Silva", "Em intervalo", "−00h35", "bg-amber-50 text-amber-800"],
  ["Ana Costa", "Em jornada", "+02h10", "bg-emerald-50 text-emerald-800"],
  ["Pedro Santos", "Fora da jornada", "00h00", "bg-slate-100 text-slate-700"],
] as const;

/** Preview visual isolado: os dados são deliberadamente demonstrativos até a integração aprovada. */
export function PontoPilotoPreview({ showTeam = true }: { showTeam?: boolean }) {
  const [tab, setTab] = useState<Tab>("meu-ponto");
  const [notice, setNotice] = useState<string | null>(null);

  const action = () => {
    setNotice("Demonstração visual: a marcação será conectada ao registro seguro após a validação da integração.");
  };

  return (
    <section aria-labelledby="ponto-title" className="mx-auto max-w-5xl">
      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-bold tracking-[0.18em] text-[var(--gold-dark)]">ETHER NEXUS · PILOTO</p>
          <h1 id="ponto-title" className="mt-1 font-serif text-3xl text-[var(--navy)]">Ponto</h1>
          <p className="mt-2 text-sm text-slate-600">Prévia visual com dados de demonstração.</p>
        </div>
        <p className="rounded-full bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-900">16 de dezembro de 2026</p>
      </div>

      <div className="mb-6 inline-flex rounded-xl border border-slate-200 bg-white p-1 shadow-sm" role="tablist" aria-label="Ponto">
        <button type="button" role="tab" aria-selected={tab === "meu-ponto"} onClick={() => setTab("meu-ponto")} className={`rounded-lg px-4 py-2 text-sm font-semibold transition ${tab === "meu-ponto" ? "bg-[var(--navy)] text-white shadow-sm" : "text-slate-600 hover:bg-slate-100"}`}>Meu ponto</button>
        {showTeam && <button type="button" role="tab" aria-selected={tab === "equipe"} onClick={() => setTab("equipe")} className={`rounded-lg px-4 py-2 text-sm font-semibold transition ${tab === "equipe" ? "bg-[var(--navy)] text-white shadow-sm" : "text-slate-600 hover:bg-slate-100"}`}>Equipe</button>}
      </div>

      {tab === "meu-ponto" ? (
        <div className="grid gap-5 lg:grid-cols-[1.45fr_0.85fr]">
          <article className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <p className="text-sm font-medium text-slate-500">Hoje</p>
                <h2 className="mt-1 font-serif text-2xl text-[var(--navy)]">Você está em jornada</h2>
                <p className="mt-2 text-sm text-slate-600">Entrada registrada às 08:02.</p>
              </div>
              <span className="inline-flex items-center gap-2 rounded-full bg-emerald-50 px-3 py-1.5 text-sm font-semibold text-emerald-800"><span className="h-2 w-2 rounded-full bg-emerald-500" /> Em andamento</span>
            </div>
            <div className="my-7 border-y border-slate-100 py-6">
              <p className="text-xs font-bold tracking-[0.14em] text-slate-500">TEMPO DE HOJE</p>
              <p className="mt-2 text-5xl font-semibold tracking-tight text-[var(--navy)]">04:58:21</p>
            </div>
            <button type="button" onClick={action} className="w-full rounded-xl bg-[var(--navy)] px-5 py-4 text-base font-bold text-white shadow-sm transition hover:bg-[var(--navy-soft)]">Iniciar intervalo</button>
            {notice && <p role="status" className="mt-3 rounded-lg bg-sky-50 px-3 py-2 text-sm text-sky-900">{notice}</p>}
          </article>

          <aside className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
            <p className="text-xs font-bold tracking-[0.14em] text-slate-500">BANCO DE HORAS</p>
            <p className="mt-3 text-4xl font-semibold text-emerald-700">+01h12</p>
            <p className="mt-2 text-sm leading-6 text-slate-600">Saldo demonstrativo. O cálculo oficial será habilitado após a fase de regras de jornada.</p>
            <div className="mt-6 space-y-2 border-t border-slate-100 pt-5">
              <button type="button" onClick={action} className="w-full rounded-lg border border-slate-200 px-4 py-2.5 text-left text-sm font-semibold text-[var(--navy)] hover:bg-slate-50">Ver histórico</button>
              <button type="button" onClick={action} className="w-full rounded-lg border border-slate-200 px-4 py-2.5 text-left text-sm font-semibold text-[var(--navy)] hover:bg-slate-50">Gerar meu relatório</button>
            </div>
          </aside>

          <article className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm lg:col-span-2">
            <div className="flex items-center justify-between gap-3"><div><h2 className="font-serif text-xl text-[var(--navy)]">Marcações de hoje</h2><p className="mt-1 text-sm text-slate-500">Dados de demonstração.</p></div><span className="text-sm font-medium text-slate-500">3 registros</span></div>
            <ol className="mt-6 grid gap-4 sm:grid-cols-3">{marks.map((mark) => <li key={mark.label} className="relative rounded-xl border border-slate-100 bg-slate-50 p-4"><span className={`mb-4 block h-2.5 w-2.5 rounded-full ${mark.tone}`} /><p className="font-semibold text-[var(--navy)]">{mark.label}</p><p className="mt-1 text-2xl font-semibold text-slate-800">{mark.time}</p><p className="mt-2 text-xs text-slate-500">{mark.detail}</p></li>)}</ol>
          </article>
        </div>
      ) : (
        <div className="space-y-5">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{[["Em jornada", "8", "bg-emerald-50 text-emerald-800"], ["Em intervalo", "2", "bg-amber-50 text-amber-800"], ["Fora da jornada", "2", "bg-slate-100 text-slate-700"], ["Pendências", "3", "bg-rose-50 text-rose-800"]].map(([label, value, style]) => <article key={label} className={`rounded-2xl border border-transparent p-5 ${style}`}><p className="text-sm font-medium">{label}</p><p className="mt-2 text-3xl font-semibold">{value}</p></article>)}</div>
          <article className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
            <div className="flex flex-col gap-3 border-b border-slate-100 p-5 sm:flex-row sm:items-center sm:justify-between"><div><h2 className="font-serif text-xl text-[var(--navy)]">Equipe · Ether Nexus</h2><p className="mt-1 text-sm text-slate-500">Informações demonstrativas para validação visual.</p></div><div className="flex gap-2"><button type="button" onClick={action} className="rounded-lg border border-slate-200 px-3 py-2 text-sm font-semibold text-[var(--navy)] hover:bg-slate-50">Buscar</button><button type="button" onClick={action} className="rounded-lg bg-[var(--navy)] px-3 py-2 text-sm font-semibold text-white hover:bg-[var(--navy-soft)]">Relatório</button></div></div>
            <div className="overflow-x-auto"><table className="w-full min-w-[580px] text-left text-sm"><thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500"><tr><th className="px-5 py-3 font-semibold">Colaborador</th><th className="px-5 py-3 font-semibold">Situação</th><th className="px-5 py-3 font-semibold">Saldo</th><th className="px-5 py-3 font-semibold"><span className="sr-only">Detalhes</span></th></tr></thead><tbody>{team.map(([name, status, balance, style]) => <tr key={name} className="border-t border-slate-100"><td className="px-5 py-4 font-semibold text-[var(--navy)]">{name}</td><td className="px-5 py-4"><span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${style}`}>{status}</span></td><td className="px-5 py-4 font-semibold text-slate-700">{balance}</td><td className="px-5 py-4 text-right"><button type="button" onClick={action} className="text-sm font-semibold text-[var(--gold-dark)] hover:underline">Ver</button></td></tr>)}</tbody></table></div>
          </article>
        </div>
      )}
    </section>
  );
}

