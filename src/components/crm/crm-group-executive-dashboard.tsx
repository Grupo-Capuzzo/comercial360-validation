"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { loadCrmGroupExecutive } from "@/services/crm-group-executive.service";
import type { CrmGroupExecutiveData } from "@/types/crm-group-executive";

const number = new Intl.NumberFormat("pt-BR");

function localDate(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function startOfPeriod() {
  const start = new Date();
  start.setDate(start.getDate() - 29);
  return localDate(start);
}

function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <section className={`rounded-2xl border border-[var(--crm-border)] bg-[var(--crm-surface)] p-4 sm:p-5 ${className}`}>{children}</section>;
}

function Metric({ label, value, detail, urgent = false }: { label: string; value: number; detail: string; urgent?: boolean }) {
  return (
    <article className={`rounded-2xl border p-4 ${urgent ? "border-rose-300/60 bg-rose-500/10" : "border-[var(--crm-border)] bg-[var(--brand-bg)]"}`}>
      <p className="text-xs text-[var(--crm-muted)]">{label}</p>
      <p className={`mt-2 text-3xl font-semibold tracking-tight ${urgent ? "text-rose-500" : "text-[var(--brand-text)]"}`}>{number.format(value)}</p>
      <p className="mt-1 text-xs leading-5 text-[var(--crm-muted)]">{detail}</p>
    </article>
  );
}

function ChartBars({ rows, labelKey, valueKey }: {
  rows: Array<Record<string, string | number>>;
  labelKey: string;
  valueKey: string;
}) {
  const maximum = Math.max(1, ...rows.map((row) => Number(row[valueKey]) || 0));
  return (
    <div className="space-y-3">
      {rows.length ? rows.map((row, index) => {
        const value = Number(row[valueKey]) || 0;
        return (
          <div className="grid grid-cols-[minmax(6rem,11rem)_1fr_auto] items-center gap-3 text-sm" key={`${row[labelKey]}-${index}`}>
            <span className="truncate text-[var(--brand-text)]">{String(row[labelKey])}</span>
            <span className="h-2.5 overflow-hidden rounded-full bg-[var(--crm-border)]">
              <span className="block h-full rounded-full bg-[var(--brand-accent)]" style={{ width: `${Math.max(value ? 5 : 0, (value / maximum) * 100)}%` }} />
            </span>
            <span className="min-w-8 text-right font-semibold tabular-nums text-[var(--brand-text)]">{number.format(value)}</span>
          </div>
        );
      }) : <p className="text-sm text-[var(--crm-muted)]">Sem registros neste período.</p>}
    </div>
  );
}

export function CrmGroupExecutiveDashboard() {
  const today = localDate(new Date());
  const [start, setStart] = useState(startOfPeriod);
  const [end, setEnd] = useState(today);
  const [selected, setSelected] = useState<string[]>([]);
  const [availableBranches, setAvailableBranches] = useState<CrmGroupExecutiveData["branches"]>([]);
  const [data, setData] = useState<CrmGroupExecutiveData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    const result = await loadCrmGroupExecutive(start, end, selected);
    if (result.error) {
      setData(null);
      setError(result.error.message === "invalid_dashboard_period"
        ? "Confira o intervalo de datas selecionado."
        : "Não foi possível carregar o painel executivo agora.");
    } else {
      setData(result.data);
      if (!selected.length && result.data) setAvailableBranches(result.data.branches);
    }
    setLoading(false);
  }, [start, end, selected, retry]);

  useEffect(() => { void refresh(); }, [refresh]);

  const branches = data?.branches ?? [];
  const channels = useMemo(() => {
    const totals = new Map<string, number>();
    for (const row of data?.channels ?? []) totals.set(row.channel, (totals.get(row.channel) ?? 0) + row.count);
    return [...totals].map(([channel, count]) => ({ channel, count })).sort((a, b) => b.count - a.count);
  }, [data]);
  const lossReasons = useMemo(() => {
    const totals = new Map<string, number>();
    for (const row of data?.loss_reasons ?? []) totals.set(row.reason, (totals.get(row.reason) ?? 0) + row.count);
    return [...totals].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count);
  }, [data]);
  const total = useMemo(() => branches.reduce((sum, branch) => ({
    customers: sum.customers + branch.customers_total,
    products: sum.products + branch.products_total,
    newLeads: sum.newLeads + branch.leads_new_without_opportunity,
    proposals: sum.proposals + branch.proposals,
    urgent: sum.urgent + branch.urgent_overdue + branch.urgent_due_soon,
  }), { customers: 0, products: 0, newLeads: 0, proposals: 0, urgent: 0 }), [branches]);

  function toggleBranch(scope: string) {
    setSelected((current) => current.includes(scope) ? current.filter((item) => item !== scope) : [...current, scope]);
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[var(--brand-accent)]">Visão executiva do grupo</p>
          <h2 className="mt-1 text-2xl font-semibold text-[var(--brand-text)]">Comercial em uma tela</h2>
          <p className="mt-1 text-sm text-[var(--crm-muted)]">Clientes, produtos, etapas, canais, conversão e perdas por filial.</p>
        </div>
        {data?.generated_at ? <p className="text-xs text-[var(--crm-muted)]">Atualizado {new Date(data.generated_at).toLocaleString("pt-BR")}</p> : null}
      </div>

      <Card className="flex flex-col gap-4">
        <div className="flex flex-wrap items-end gap-3">
          <label className="grid gap-1 text-xs font-medium text-[var(--crm-muted)]">De
            <input className="rounded-lg border border-[var(--crm-border)] bg-[var(--brand-bg)] px-3 py-2 text-sm text-[var(--brand-text)]" type="date" value={start} max={end} onChange={(event) => setStart(event.target.value)} />
          </label>
          <label className="grid gap-1 text-xs font-medium text-[var(--crm-muted)]">Até
            <input className="rounded-lg border border-[var(--crm-border)] bg-[var(--brand-bg)] px-3 py-2 text-sm text-[var(--brand-text)]" type="date" value={end} min={start} max={today} onChange={(event) => setEnd(event.target.value)} />
          </label>
          <button className="rounded-lg border border-[var(--crm-border)] px-3 py-2 text-sm font-semibold text-[var(--brand-text)] hover:border-[var(--brand-accent)]" onClick={() => { setStart(startOfPeriod()); setEnd(today); setSelected([]); }} type="button">Últimos 30 dias · todas as filiais</button>
        </div>
        <div>
          <p className="mb-2 text-xs font-medium text-[var(--crm-muted)]">Comparar filiais</p>
          <div className="flex flex-wrap gap-2">
            {availableBranches.map((branch) => (
              <button aria-pressed={!selected.length || selected.includes(branch.scope)} className={`rounded-full border px-3 py-1.5 text-xs font-semibold transition ${!selected.length || selected.includes(branch.scope) ? "border-[var(--brand-accent)] bg-[var(--brand-accent)]/10 text-[var(--brand-text)]" : "border-[var(--crm-border)] text-[var(--crm-muted)]"}`} key={branch.scope} onClick={() => toggleBranch(branch.scope)} type="button">
                {branch.name}
              </button>
            ))}
            {selected.length ? <button className="px-2 py-1 text-xs font-semibold text-[var(--brand-accent)]" onClick={() => setSelected([])} type="button">Mostrar todas</button> : null}
          </div>
        </div>
      </Card>

      {loading ? <Card><p className="py-8 text-center text-sm text-[var(--crm-muted)]">Carregando o resumo do grupo…</p></Card> : null}
      {!loading && error ? <Card><div className="flex flex-wrap items-center justify-between gap-3"><p className="text-sm text-rose-500" role="alert">{error}</p><button className="rounded-lg border border-[var(--brand-accent)] px-3 py-2 text-sm font-semibold text-[var(--brand-text)]" onClick={() => setRetry((value) => value + 1)} type="button">Tentar novamente</button></div></Card> : null}

      {!loading && !error && data ? <>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
          <Metric label="Clientes nas filiais" value={total.customers} detail="Clientes vinculados a produto ou oportunidade." />
          <Metric label="Produtos ativos" value={total.products} detail="Catálogo ativo nas filiais selecionadas." />
          <Metric label="Leads novos sem oportunidade" value={total.newLeads} detail="No período selecionado, aguardando entrada no funil." urgent={total.newLeads > 0} />
          <Metric label="Propostas em aberto" value={total.proposals} detail="Etapa Proposta no funil atual." />
          <Metric label="Tarefas urgentes" value={total.urgent} detail="Atrasadas ou com prazo na próxima hora." urgent={total.urgent > 0} />
        </div>

        <section>
          <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
            <div><h3 className="text-lg font-semibold text-[var(--brand-text)]">Filiais e etapas do funil</h3><p className="text-sm text-[var(--crm-muted)]">Abra uma filial para ver os registros e trabalhar as oportunidades.</p></div>
          </div>
          <div className="grid gap-3 xl:grid-cols-2">
            {branches.map((branch) => (
              <Link className="rounded-2xl border border-[var(--crm-border)] bg-[var(--crm-surface)] p-4 transition hover:border-[var(--brand-accent)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--brand-accent)]" href={`/comercial/${branch.scope}`} key={branch.scope}>
                <div className="flex items-start justify-between gap-3">
                  <div><p className="text-base font-semibold text-[var(--brand-text)]">{branch.name}</p><p className="mt-1 text-xs text-[var(--crm-muted)]">{number.format(branch.customers_total)} clientes · {number.format(branch.customers_active)} ativos · {number.format(branch.products_total)} produtos ativos · {number.format(branch.active_product_links)} vínculos ativos</p></div>
                  <span className="text-xs font-semibold text-[var(--brand-accent)]">Abrir filial →</span>
                </div>
                <div className="mt-4 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
                  <span className="rounded-lg bg-[var(--brand-bg)] p-2 text-[var(--crm-muted)]">Novos sem funil <b className="block text-base text-[var(--brand-text)]">{number.format(branch.leads_new_without_opportunity)}</b></span>
                  <span className="rounded-lg bg-[var(--brand-bg)] p-2 text-[var(--crm-muted)]">No funil <b className="block text-base text-[var(--brand-text)]">{number.format(branch.open_opportunities)}</b></span>
                  <span className="rounded-lg bg-[var(--brand-bg)] p-2 text-[var(--crm-muted)]">Convertidos <b className="block text-base text-[var(--brand-text)]">{number.format(branch.won_in_period)} · {branch.conversion_rate == null ? "—" : `${branch.conversion_rate}%`}</b></span>
                  <span className="rounded-lg bg-[var(--brand-bg)] p-2 text-[var(--crm-muted)]">Urgências <b className={`block text-base ${branch.urgent_overdue ? "text-rose-500" : "text-[var(--brand-text)]"}`}>{number.format(branch.urgent_overdue)} vencidas · {number.format(branch.urgent_due_soon)} próximas</b></span>
                </div>
                {branch.stages.length ? <div className="mt-4 flex flex-wrap gap-2">{branch.stages.map((stage) => <span className="rounded-full border border-[var(--crm-border)] px-2.5 py-1 text-[11px] text-[var(--crm-muted)]" key={stage.code}>{stage.name} <b className="text-[var(--brand-text)]">{number.format(stage.count)}</b></span>)}</div> : <p className="mt-4 text-xs text-[var(--crm-muted)]">Sem oportunidades abertas.</p>}
                {branch.leads_new_without_opportunity > 0 ? <div className="mt-3 border-t border-[var(--crm-border)] pt-3"><p className="text-[11px] font-semibold text-[var(--crm-muted)]">OBJETIVOS DOS LEADS NOVOS</p><div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">{branch.new_lead_objectives.map((row) => <span className="text-xs text-[var(--brand-text)]" key={row.objective}>{row.objective} <b>{number.format(row.count)}</b></span>)}</div></div> : null}
              </Link>
            ))}
          </div>
        </section>

        <div className="grid gap-4 xl:grid-cols-2">
          <Card><div className="mb-4"><h3 className="text-base font-semibold text-[var(--brand-text)]">Canais de entrada</h3><p className="text-xs text-[var(--crm-muted)]">Leads recebidos no período · todas as filiais selecionadas.</p></div><ChartBars rows={channels} labelKey="channel" valueKey="count" /></Card>
          <Card><div className="mb-4"><h3 className="text-base font-semibold text-[var(--brand-text)]">Motivos de perda</h3><p className="text-xs text-[var(--crm-muted)]">Oportunidades encerradas como perdidas no período.</p></div><ChartBars rows={lossReasons} labelKey="reason" valueKey="count" /></Card>
        </div>

        <Card>
          <div className="mb-4"><h3 className="text-base font-semibold text-[var(--brand-text)]">Conversão por filial</h3><p className="text-xs text-[var(--crm-muted)]">Ganhas ÷ (ganhas + perdidas) no período selecionado.</p></div>
          <div className="space-y-3">
            {branches.length ? branches.map((branch) => <div className="grid grid-cols-[minmax(6rem,12rem)_1fr_auto] items-center gap-3 text-sm" key={branch.scope}><span className="truncate text-[var(--brand-text)]">{branch.name}</span><span className="h-2.5 overflow-hidden rounded-full bg-[var(--crm-border)]"><span className="block h-full rounded-full bg-emerald-500" style={{ width: `${Math.max(branch.conversion_rate !== null && branch.conversion_rate > 0 ? 5 : 0, branch.conversion_rate ?? 0)}%` }} /></span><span className="min-w-24 text-right text-xs tabular-nums text-[var(--crm-muted)]">{branch.conversion_rate == null ? "Sem fechamentos" : `${branch.conversion_rate}%`} · {branch.won_in_period} ganhas / {branch.lost_in_period} perdidas</span></div>) : <p className="text-sm text-[var(--crm-muted)]">Sem filiais neste filtro.</p>}
          </div>
        </Card>

        <Card>
          <div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="text-base font-semibold text-[var(--brand-text)]">Avisos e integrações</h3><p className="text-xs text-[var(--crm-muted)]">Especialistas: segunda a sexta, {data.sla?.hora_inicio ?? "09:00"}–{data.sla?.hora_fim ?? "18:00"}. Cazu: qualificação em 120 min úteis, encaminhamento em 30 min úteis e atendimento 24 horas.</p></div><p className="text-xs text-[var(--crm-muted)]">WhatsApp encaminhado: <b className="text-[var(--brand-text)]">{number.format(data.notifications.whatsapp_delegated)}</b></p></div>
          <div className="mt-3 flex flex-wrap gap-2">{Object.entries(data.notifications.pending_by_channel).length ? Object.entries(data.notifications.pending_by_channel).map(([channel, count]) => <span className="rounded-lg bg-[var(--brand-bg)] px-3 py-2 text-xs text-[var(--crm-muted)]" key={channel}>{channel}: <b className="text-[var(--brand-text)]">{number.format(count)}</b> pendente(s)</span>) : <p className="text-sm text-[var(--crm-muted)]">Nenhuma notificação pendente neste período.</p>}</div>
        </Card>
      </> : null}
    </div>
  );
}
