"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";

import { loadCrmExecutiveDashboard } from "@/services/crm-executive.service";
import type { CrmScopeContext } from "@/lib/crm/scope";
import type {
  CrmExecutiveBranch,
  CrmExecutiveDashboardData,
  CrmExecutiveLeadMetrics,
  CrmExecutiveLeadProduct,
  CrmExecutiveLossReason,
  CrmExecutiveMonth,
  CrmExecutiveProduct,
  CrmExecutiveStage,
  ExecutiveAmount,
  ServopaExecutiveMetric,
} from "@/types/crm-executive";

const numberFormatter = new Intl.NumberFormat("pt-BR");
const currencyFormatter = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
  maximumFractionDigits: 0,
});

function amount(value: ExecutiveAmount) {
  return value === null ? "—" : currencyFormatter.format(value);
}

function count(value: number) {
  return numberFormatter.format(value);
}

function sumAmounts(values: ExecutiveAmount[], canViewValues: boolean) {
  if (!canViewValues) return null;
  return values.reduce<number>((total, value) => total + (value ?? 0), 0);
}

function mergeStages(branches: CrmExecutiveBranch[], canViewValues: boolean) {
  const merged = new Map<string, CrmExecutiveStage>();
  for (const branch of branches) {
    for (const stage of branch.stages) {
      const current = merged.get(stage.code);
      if (!current) {
        merged.set(stage.code, { ...stage });
        continue;
      }
      current.count += stage.count;
      current.value = sumAmounts([current.value, stage.value], canViewValues);
    }
  }
  return [...merged.values()].sort((a, b) => a.order - b.order);
}

function mergeProducts(branches: CrmExecutiveBranch[], canViewValues: boolean) {
  const merged = new Map<string, CrmExecutiveProduct>();
  for (const branch of branches) {
    for (const product of branch.products) {
      if (/est[aá]gio|parceria/i.test(product.name)) continue;
      const current = merged.get(product.code);
      if (!current) {
        merged.set(product.code, { ...product });
        continue;
      }
      current.total += product.total;
      current.open_count += product.open_count;
      current.won_count += product.won_count;
      current.lost_count += product.lost_count;
      current.open_value = sumAmounts([current.open_value, product.open_value], canViewValues);
      current.won_value = sumAmounts([current.won_value, product.won_value], canViewValues);
      current.lost_value = sumAmounts([current.lost_value, product.lost_value], canViewValues);
    }
  }
  return [...merged.values()].sort((a, b) =>
    b.won_count - a.won_count || b.open_count - a.open_count || a.name.localeCompare(b.name, "pt-BR"),
  );
}

function mergeLeadMetrics(branches: CrmExecutiveBranch[]): CrmExecutiveLeadMetrics {
  const total = { total: 0, in_funnel: 0, out_of_funnel: 0, lost_count: 0, objective_known: 0, credit_known: 0, installment_known: 0, simulation_requested: 0, cazu_november: 0 };
  const products = new Map<string, CrmExecutiveLeadProduct>();
  for (const branch of branches) {
    const metrics = branch.lead_metrics;
    if (!metrics) continue;
    for (const key of Object.keys(total) as (keyof typeof total)[]) total[key] += metrics[key] ?? 0;
    for (const product of metrics.products ?? []) {
      const current = products.get(product.code);
      if (!current) {
        products.set(product.code, { ...product });
        continue;
      }
      for (const key of ["total", "in_funnel", "out_of_funnel", "lost_count", "objective_known", "objective_home", "objective_vehicle", "credit_known", "installment_known", "simulation_requested", "cazu_november"] as const) {
        current[key] += product[key] ?? 0;
      }
    }
  }
  return { ...total, products: [...products.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, "pt-BR")) };
}

function mergeReasons(branches: CrmExecutiveBranch[], canViewValues: boolean) {
  const merged = new Map<string, CrmExecutiveLossReason>();
  for (const branch of branches) {
    for (const reason of branch.loss_reasons) {
      const current = merged.get(reason.reason);
      if (!current) {
        merged.set(reason.reason, { ...reason });
        continue;
      }
      current.count += reason.count;
      current.value = sumAmounts([current.value, reason.value], canViewValues);
    }
  }
  return [...merged.values()].sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason, "pt-BR"));
}

function mergeMonths(branches: CrmExecutiveBranch[], canViewValues: boolean) {
  const merged = new Map<string, CrmExecutiveMonth>();
  for (const branch of branches) {
    for (const month of branch.months) {
      const current = merged.get(month.month);
      if (!current) {
        merged.set(month.month, { ...month });
        continue;
      }
      current.created_count += month.created_count;
      current.won_count += month.won_count;
      current.created_value = sumAmounts([current.created_value, month.created_value], canViewValues);
      current.won_value = sumAmounts([current.won_value, month.won_value], canViewValues);
    }
  }
  return [...merged.values()].sort((a, b) => a.month.localeCompare(b.month));
}

function MetricCard({
  label,
  value,
  detail,
  accent = false,
}: {
  label: string;
  value: string;
  detail: string;
  accent?: boolean;
}) {
  return (
    <article className="rounded-2xl border border-[var(--crm-border)] bg-[var(--crm-surface)] p-4 sm:p-5">
      <p className="text-xs font-medium text-[var(--crm-muted)]">{label}</p>
      <p className={`mt-2 text-2xl font-semibold tracking-tight ${accent ? "text-[var(--brand-accent-dark)]" : "text-[var(--brand-text)]"}`}>
        {value}
      </p>
      <p className="mt-1 text-xs leading-5 text-[var(--crm-muted)]">{detail}</p>
    </article>
  );
}

function Panel({
  title,
  description,
  children,
  className = "",
}: {
  title: string;
  description?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`rounded-2xl border border-[var(--crm-border)] bg-[var(--crm-surface)] ${className}`}>
      <div className="border-b border-[var(--crm-border)] px-4 py-4 sm:px-5">
        <h2 className="text-base font-semibold text-[var(--brand-text)]">{title}</h2>
        {description ? <p className="mt-1 text-xs leading-5 text-[var(--crm-muted)]">{description}</p> : null}
      </div>
      <div className="p-4 sm:p-5">{children}</div>
    </section>
  );
}

function monthLabel(month: string) {
  const date = new Date(`${month}-01T12:00:00`);
  return new Intl.DateTimeFormat("pt-BR", { month: "short" }).format(date).replace(".", "");
}

export function CrmExecutiveDashboard({ context }: { context: CrmScopeContext }) {
  const router = useRouter();
  const [data, setData] = useState<CrmExecutiveDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedBranch, setSelectedBranch] = useState("todas");

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    const result = await loadCrmExecutiveDashboard(context.scope);
    if (result.ok) setData(result.data);
    else setError(result.error);
    setLoading(false);
  }, [context.scope]);

  useEffect(() => {
    let active = true;
    void loadCrmExecutiveDashboard(context.scope).then((result) => {
      if (!active) return;
      if (result.ok) setData(result.data);
      else setError(result.error);
      setLoading(false);
    });
    return () => { active = false; };
  }, [context.scope]);

  const visibleBranches = useMemo(() => {
    const branches = data?.branches ?? [];
    if (!context.general || selectedBranch === "todas") return branches;
    return branches.filter((branch) => branch.scope === selectedBranch);
  }, [context.general, data?.branches, selectedBranch]);

  const totals = useMemo(() => {
    const canViewValues = data?.can_view_values ?? false;
    const openCount = visibleBranches.reduce((sum, branch) => sum + branch.open_count, 0);
    const wonCount = visibleBranches.reduce((sum, branch) => sum + branch.won_count, 0);
    const lostCount = visibleBranches.reduce((sum, branch) => sum + branch.lost_count, 0);
    const closedCount = wonCount + lostCount;
    const proposalCount = visibleBranches.reduce((sum, branch) => sum + branch.proposal_count, 0);
    return {
      openCount,
      wonCount,
      lostCount,
      closedCount,
      proposalCount,
      leadMetrics: mergeLeadMetrics(visibleBranches),
      openValue: sumAmounts(visibleBranches.map((branch) => branch.open_value), canViewValues),
      wonValue: sumAmounts(visibleBranches.map((branch) => branch.won_value), canViewValues),
      winRate: closedCount ? (wonCount / closedCount) * 100 : null,
      stages: mergeStages(visibleBranches, canViewValues),
      products: mergeProducts(visibleBranches, canViewValues),
      lossReasons: mergeReasons(visibleBranches, canViewValues),
      months: mergeMonths(visibleBranches, canViewValues),
    };
  }, [data?.can_view_values, visibleBranches]);

  const proposalValue = totals.stages.find((stage) => stage.code.toUpperCase() === "PROPOSTA")?.value ?? null;
  const servopa = visibleBranches.find((branch) => branch.scope === "cred")?.servopa ?? null;
  const canOpenCredProposalTool = (data?.branches ?? []).some((branch) => branch.scope === "cred");
  const maxStageCount = Math.max(1, ...totals.stages.map((stage) => stage.count));
  const maxMonthWon = Math.max(1, ...totals.months.map((month) => month.won_count));
  const monthlySalesAverage = useMemo(() => {
    if (!servopa?.available || !data?.can_view_values) return null;
    const sales = servopa.months ?? [];
    if (!sales.length) return null;
    return sales.reduce((sum, month) => sum + (month.credit ?? 0), 0) / 12;
  }, [data?.can_view_values, servopa]);

  return (
    <div className="space-y-5 sm:space-y-6">
      <div className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--brand-accent-dark)]">
            Comercial 360 · funil e follow-up
          </p>
          <h2 className="mt-2 font-serif text-2xl font-semibold tracking-tight text-[var(--brand-text)] sm:text-3xl">
            {context.general ? "Visão executiva do grupo" : `Visão executiva · ${context.nome}`}
          </h2>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-[var(--crm-muted)]">
            Leads, valores e conversões acompanhados por etapa, produto e filial.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {context.general && data?.branches.length ? (
            <label className="flex min-h-10 items-center gap-2 rounded-xl border border-[var(--crm-border)] bg-[var(--crm-surface)] px-3 text-xs font-semibold text-[var(--brand-text)]">
              Filial
              <select
                className="max-w-[190px] bg-transparent text-sm outline-none"
                onChange={(event) => {
                  const scope = event.target.value;
                  setSelectedBranch(scope);
                  router.push(scope === "todas" ? "/crm" : `/crm?scope=${encodeURIComponent(scope)}`);
                }}
                value={selectedBranch}
              >
                <option value="todas">Todas as filiais</option>
                {data.branches.map((branch) => (
                  <option key={branch.scope} value={branch.scope}>{branch.name}</option>
                ))}
              </select>
            </label>
          ) : null}
          {canOpenCredProposalTool && (!context.general || selectedBranch === "todas" || selectedBranch === "cred") ? (
            <a
              className="inline-flex min-h-10 items-center justify-center rounded-xl bg-[var(--brand-accent)] px-4 text-sm font-semibold text-[var(--brand-on-accent)] transition hover:brightness-95 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand-accent)]"
              href="https://credconsorcio360.grupocapuzzo.com.br/"
              rel="noreferrer"
              target="_blank"
            >
              Gerar proposta
            </a>
          ) : null}
        </div>
      </div>

      {loading ? (
        <section aria-live="polite" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: 4 }, (_, index) => (
            <div className="h-28 animate-pulse rounded-2xl border border-[var(--crm-border)] bg-[var(--crm-surface)]" key={index} />
          ))}
        </section>
      ) : error ? (
        <section className="flex flex-col justify-between gap-4 rounded-2xl border border-amber-300 bg-amber-50 p-4 sm:flex-row sm:items-center sm:p-5" role="alert">
          <div>
            <p className="text-sm font-semibold text-amber-950">Não foi possível carregar o painel executivo.</p>
            <p className="mt-1 text-xs text-amber-900/80">A consulta foi bloqueada ou a migração do painel ainda não está publicada. Seus dados continuam protegidos.</p>
          </div>
          <button className="min-h-10 rounded-xl border border-amber-400 px-4 text-sm font-semibold text-amber-950 hover:bg-amber-100" onClick={() => void refresh()} type="button">
            Tentar novamente
          </button>
        </section>
      ) : (
        <>
          <section aria-label="Indicadores do funil" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
            <MetricCard label="Leads em aberto" value={count(totals.openCount)} detail="Oportunidades nas etapas abertas do CRM" />
            <MetricCard label="Potencial em aberto" value={amount(totals.openValue)} detail="Soma do valor potencial no funil" accent />
            <MetricCard label="Propostas" value={count(totals.proposalCount)} detail={proposalValue === null ? "Valor de proposta indisponível" : `Em etapa de proposta · ${amount(proposalValue)}`} />
            <MetricCard label="Fechados no CRM" value={count(totals.wonCount)} detail={`${amount(totals.wonValue)} registrados como ganhos`} />
            <MetricCard label="Taxa de fechamento" value={totals.winRate === null ? "—" : `${totals.winRate.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`} detail={`${count(totals.wonCount)} ganhos de ${count(totals.closedCount)} oportunidades encerradas`} />
          </section>

          <section aria-label="Indicadores de leads recebidos" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
            <MetricCard label="Leads recebidos" value={count(totals.leadMetrics.total)} detail="Todos os registros da central comercial neste escopo" />
            <MetricCard label="Leads no funil" value={count(totals.leadMetrics.in_funnel)} detail="Já vinculados a uma oportunidade do CRM" accent />
            <MetricCard label="Fora do funil" value={count(totals.leadMetrics.out_of_funnel)} detail="Aguardam encaminhamento para acompanhamento" />
            <MetricCard label="Com objetivo informado" value={count(totals.leadMetrics.objective_known)} detail="Objetivo preenchido no formulário ou atendimento" />
            <MetricCard label="Cazu · novembro" value={count(totals.leadMetrics.cazu_november)} detail="Leads recebidos no WhatsApp em novembro de 2026" />
          </section>

          <div className="grid gap-4 xl:grid-cols-[minmax(0,1.35fr)_minmax(300px,.8fr)]">
            <Panel title="Funil do CRM por etapa" description="Quantidade de oportunidades e valor potencial em cada fase. Prazos de SLA ainda dependem de metas definidas pela empresa.">
              {totals.stages.length ? (
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  {totals.stages.map((stage) => (
                    <article className="rounded-xl border border-[var(--crm-border)] bg-[var(--brand-bg)] p-3.5" key={stage.code}>
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-sm font-semibold text-[var(--brand-text)]">{stage.name}</h3>
                        <span className="rounded-full bg-[var(--brand-surface)] px-2 py-1 text-xs font-semibold text-[var(--brand-text)]">{count(stage.count)}</span>
                      </div>
                      <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-[var(--crm-border)]">
                        <div className="h-full rounded-full bg-[var(--brand-accent)]" style={{ width: `${Math.max(stage.count ? 5 : 0, (stage.count / maxStageCount) * 100)}%` }} />
                      </div>
                      <p className="mt-2 text-xs text-[var(--crm-muted)]">Potencial: <span className="font-semibold text-[var(--brand-text)]">{amount(stage.value)}</span></p>
                    </article>
                  ))}
                </div>
              ) : (
                <EmptyState message="Ainda não há oportunidades no funil deste escopo." />
              )}
              <p className="mt-4 text-xs text-[var(--crm-muted)]">Perdidos no período selecionado: <strong className="text-[var(--brand-text)]">{count(totals.lostCount)}</strong> · valor registrado: <strong className="text-[var(--brand-text)]">{amount(sumAmounts(visibleBranches.map((branch) => branch.lost_value), data?.can_view_values ?? false))}</strong></p>
            </Panel>

            <Panel title="Ritmo mensal" description="Entradas e fechamentos do CRM nos últimos 12 meses.">
              <div className="flex h-44 items-end gap-2 overflow-x-auto pb-1" role="img" aria-label="Fechamentos mensais no CRM">
                {totals.months.map((month) => (
                  <div className="flex h-full min-w-8 flex-1 flex-col items-center justify-end gap-2" key={month.month} title={`${monthLabel(month.month)}: ${count(month.won_count)} ganhos, ${count(month.created_count)} novos`}>
                    <span className="text-[10px] font-medium text-[var(--crm-muted)]">{month.won_count || ""}</span>
                    <div className="flex h-28 w-full items-end rounded-t-md bg-[var(--brand-bg)]">
                      <div className="w-full rounded-t-md bg-[var(--brand-accent)] transition-[height]" style={{ height: `${month.won_count ? Math.max(6, (month.won_count / maxMonthWon) * 100) : 0}%` }} />
                    </div>
                    <span className="text-[10px] capitalize text-[var(--crm-muted)]">{monthLabel(month.month)}</span>
                  </div>
                ))}
              </div>
              <p className="mt-3 text-xs text-[var(--crm-muted)]">Novas oportunidades: <strong className="text-[var(--brand-text)]">{count(totals.months.reduce((sum, month) => sum + month.created_count, 0))}</strong> · Ganhos: <strong className="text-[var(--brand-text)]">{count(totals.months.reduce((sum, month) => sum + month.won_count, 0))}</strong></p>
            </Panel>
          </div>

          <div className="grid gap-4 xl:grid-cols-2">
            <Panel title="Ranking de produtos" description="Leads em aberto, potencial, fechamentos e perdas por produto.">
              {totals.products.length ? (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[560px] text-left text-xs">
                    <thead className="text-[var(--crm-muted)]">
                      <tr className="border-b border-[var(--crm-border)]">
                        <th className="pb-3 pr-3 font-medium">Produto</th><th className="pb-3 px-2 text-right font-medium">Em aberto</th><th className="pb-3 px-2 text-right font-medium">Potencial</th><th className="pb-3 px-2 text-right font-medium">Fechados</th><th className="pb-3 pl-2 text-right font-medium">Perdidos</th>
                      </tr>
                    </thead>
                    <tbody>
                      {totals.products.map((product) => (
                        <tr className="border-b border-[var(--crm-border)] last:border-0" key={product.code}>
                          <td className="py-3 pr-3 font-semibold text-[var(--brand-text)]">{product.name}</td>
                          <td className="px-2 py-3 text-right text-[var(--brand-text)]">{count(product.open_count)}</td>
                          <td className="px-2 py-3 text-right text-[var(--brand-text)]">{amount(product.open_value)}</td>
                          <td className="px-2 py-3 text-right text-[var(--brand-text)]">{count(product.won_count)}<span className="block text-[var(--crm-muted)]">{amount(product.won_value)}</span></td>
                          <td className="pl-2 py-3 text-right text-[var(--brand-text)]">{count(product.lost_count)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <EmptyState message="Ainda não há oportunidades por produto neste escopo." />}
            </Panel>

            <Panel title="Leads perdidos" description="Produtos e motivos mais frequentes das perdas registradas.">
              {totals.lostCount === 0 ? (
                <EmptyState message="Nenhuma oportunidade perdida registrada neste escopo." />
              ) : (
                <div className="space-y-4">
                  <div>
                    <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[var(--crm-muted)]">Por produto</h3>
                    <div className="space-y-2">
                      {totals.products.filter((product) => product.lost_count > 0).sort((a, b) => b.lost_count - a.lost_count).slice(0, 5).map((product) => (
                        <div className="flex items-center justify-between gap-3 rounded-xl bg-[var(--brand-bg)] px-3 py-2.5" key={product.code}>
                          <span className="truncate text-sm font-medium text-[var(--brand-text)]">{product.name}</span>
                          <span className="shrink-0 text-sm font-semibold text-[var(--brand-text)]">{count(product.lost_count)} · {amount(product.lost_value)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                  {totals.lossReasons.length ? (
                    <div>
                      <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[var(--crm-muted)]">Motivos informados</h3>
                      <div className="space-y-2">
                        {totals.lossReasons.slice(0, 5).map((reason) => (
                          <div className="flex items-center justify-between gap-3 text-xs" key={reason.reason}>
                            <span className="truncate text-[var(--brand-text)]">{reason.reason}</span>
                            <span className="shrink-0 text-[var(--crm-muted)]">{count(reason.count)} · {amount(reason.value)}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : <p className="text-xs text-[var(--crm-muted)]">As oportunidades perdidas ainda não têm motivo informado.</p>}
                </div>
              )}
            </Panel>
          </div>

          <Panel title="Leads e qualificação por produto" description="Entradas, etapa no funil e objetivos de imóvel ou veículo informados no atendimento. Faixas de crédito e parcelas são texto e não entram como soma em R$.">
            {totals.leadMetrics.products.length ? (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[700px] text-left text-xs">
                  <thead className="text-[var(--crm-muted)]">
                    <tr className="border-b border-[var(--crm-border)]">
                      <th className="pb-3 pr-3 font-medium">Produto</th>
                      <th className="px-2 pb-3 text-right font-medium">Leads</th>
                      <th className="px-2 pb-3 text-right font-medium">No funil</th>
                      <th className="px-2 pb-3 text-right font-medium">Imóvel</th>
                      <th className="px-2 pb-3 text-right font-medium">Veículo</th>
                      <th className="px-2 pb-3 text-right font-medium">Crédito informado</th>
                      <th className="pb-3 pl-2 text-right font-medium">Perdidos</th>
                    </tr>
                  </thead>
                  <tbody>
                    {totals.leadMetrics.products.map((product) => (
                      <tr className="border-b border-[var(--crm-border)] last:border-0" key={product.code}>
                        <td className="py-3 pr-3 font-semibold text-[var(--brand-text)]">{product.name}</td>
                        <td className="px-2 py-3 text-right text-[var(--brand-text)]">{count(product.total)}</td>
                        <td className="px-2 py-3 text-right text-[var(--brand-text)]">{count(product.in_funnel)}<span className="block text-[var(--crm-muted)]">{count(product.out_of_funnel)} fora</span></td>
                        <td className="px-2 py-3 text-right text-[var(--brand-text)]">{count(product.objective_home)}</td>
                        <td className="px-2 py-3 text-right text-[var(--brand-text)]">{count(product.objective_vehicle)}</td>
                        <td className="px-2 py-3 text-right text-[var(--brand-text)]">{count(product.credit_known)}<span className="block text-[var(--crm-muted)]">parcela: {count(product.installment_known)}</span></td>
                        <td className="pl-2 py-3 text-right text-[var(--brand-text)]">{count(product.lost_count)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <EmptyState message="Ainda não há leads classificados por produto neste escopo." />}
          </Panel>

          {servopa ? <ServopaPanel metric={servopa} monthlyAverage={monthlySalesAverage} canViewValues={data?.can_view_values ?? false} /> : null}

          <p className="text-right text-[11px] text-[var(--crm-muted)]">
            Atualizado em {data?.generated_at ? new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" }).format(new Date(data.generated_at)) : "—"}
          </p>
        </>
      )}
    </div>
  );
}

function EmptyState({ message }: { message: string }) {
  return <p className="rounded-xl bg-[var(--brand-bg)] px-4 py-6 text-center text-sm text-[var(--crm-muted)]">{message}</p>;
}

function ServopaPanel({
  metric,
  monthlyAverage,
  canViewValues,
}: {
  metric: ServopaExecutiveMetric;
  monthlyAverage: ExecutiveAmount;
  canViewValues: boolean;
}) {
  if (!metric.available) {
    return (
      <Panel title="Consórcio · fonte Servopa" description="Contratos oficiais, inadimplência e cobrança da Capuzzo Cred.">
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
          <p className="font-semibold">A visão por especialista ainda depende do vínculo do vendedor Servopa com o usuário do portal.</p>
          <p className="mt-1 text-xs leading-5">Os registros de produção identificados não têm um vínculo de vendedor correspondente no cadastro atual. Para evitar misturar carteiras, os valores contratuais permanecem ocultos neste acesso.</p>
        </div>
      </Panel>
    );
  }

  const products = metric.products ?? [];
  const delinquency = metric.delinquency;
  return (
    <Panel title="Consórcio · Capuzzo Cred" description="Produção Servopa e inadimplência atual. Os fechamentos abaixo são contratos da fonte oficial; o funil acima acompanha oportunidades do CRM.">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard label="Contratos registrados" value={count(metric.total_records ?? 0)} detail={`${count(metric.active_count ?? 0)} ativos · ${count(metric.cancelled_count ?? 0)} cancelados · ${count(metric.reversed_count ?? 0)} estornados`} />
        <MetricCard label="Crédito ativo" value={amount(metric.active_credit ?? null)} detail={`${count(metric.active_count ?? 0)} contratos ativos`} accent />
        <MetricCard label="Crédito vendido" value={amount(metric.sold_credit ?? null)} detail={`${count(metric.sold_count ?? 0)} contratos sem estorno`} />
        <MetricCard label="Ticket médio vendido" value={amount(metric.avg_sold_ticket ?? null)} detail="Contratos vendidos sem estorno" />
        <MetricCard label="Ticket médio ativo" value={amount(metric.avg_active_ticket ?? null)} detail={`Parcela média ativa: ${amount(metric.avg_active_installment ?? null)}`} />
        <MetricCard label="Média de vendas por mês" value={amount(monthlyAverage)} detail="Crédito registrado nos últimos 12 meses" />
        <MetricCard label="Contemplados / alienados" value={`${count(metric.contemplated_count ?? 0)} / ${count(metric.alienated_count ?? 0)}`} detail="Contratos com marcador positivo na Servopa" />
        <MetricCard label="Contratos com seguro" value={count(metric.insured_count ?? 0)} detail={`${count(metric.active_insured_count ?? 0)} ativos com seguro`} />
        <MetricCard label="Contratos flex" value={count(metric.flex_count ?? 0)} detail="Marcados como flex na base Servopa" />
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(280px,.8fr)]">
        <section className="rounded-xl border border-[var(--crm-border)] p-4">
          <h3 className="text-sm font-semibold text-[var(--brand-text)]">Contratos por produto</h3>
          <p className="mt-1 text-xs text-[var(--crm-muted)]">Segmentos disponíveis: imóvel e móvel.</p>
          <div className="mt-3 space-y-2">
            {products.slice(0, 6).map((product) => (
              <div className="flex items-center justify-between gap-3 rounded-lg bg-[var(--brand-bg)] px-3 py-2" key={`${product.segment}-${product.name}`}>
                <div className="min-w-0">
                  <p className="truncate text-xs font-semibold text-[var(--brand-text)]">{product.name}</p>
                  <p className="text-[10px] text-[var(--crm-muted)]">{product.segment} · {count(product.active)} ativos</p>
                </div>
                <p className="shrink-0 text-right text-xs font-semibold text-[var(--brand-text)]">{count(product.contracts)}<span className="block font-normal text-[var(--crm-muted)]">{amount(product.credit_sold)}</span></p>
              </div>
            ))}
            {!products.length ? <p className="text-xs text-[var(--crm-muted)]">Sem contratos por produto.</p> : null}
          </div>
        </section>

        <section className="rounded-xl border border-[var(--crm-border)] p-4">
          <h3 className="text-sm font-semibold text-[var(--brand-text)]">Inadimplência atual</h3>
          <p className="mt-1 text-xs text-[var(--crm-muted)]">Posição atual indicada pela lista de inadimplentes da Servopa.</p>
          {delinquency ? (
            <div className="mt-4 grid grid-cols-2 gap-2">
              <MiniMetric label="Clientes" value={count(delinquency.clients)} />
              <MiniMetric label="Contratos" value={count(delinquency.contracts)} />
              <MiniMetric label="Em atraso" value={amount(delinquency.overdue_value)} />
              <MiniMetric label="Parcelas" value={count(delinquency.overdue_installments)} />
              <MiniMetric label="Fora da lista ativa" value={count(delinquency.history_contracts ?? 0)} />
            </div>
          ) : null}
          <div className="mt-4 rounded-lg bg-[var(--brand-bg)] p-3 text-xs leading-5 text-[var(--crm-muted)]">
            {delinquency?.history_reason ?? "A ausência na lista atual não confirma regularização; a fonte não oferece histórico estruturado de pagamentos."}
          </div>
        </section>
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <p className="rounded-xl bg-[var(--brand-bg)] p-3 text-xs leading-5 text-[var(--crm-muted)]">
          Média de crédito ofertado: {metric.offer_average_available ? "disponível" : "sem histórico persistido de propostas enviadas"}.
        </p>
        <p className="rounded-xl bg-[var(--brand-bg)] p-3 text-xs leading-5 text-[var(--crm-muted)]">
          Comissão de seguro: {metric.commission_available ? "disponível" : metric.commission_reason ?? "a taxa de comissão não consta na fonte Servopa"}.
        </p>
      </div>
      {!canViewValues ? <p className="mt-3 text-xs text-[var(--crm-muted)]">Este perfil pode consultar quantidades, mas não tem permissão para visualizar valores financeiros.</p> : null}
    </Panel>
  );
}

function MiniMetric({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg bg-[var(--brand-bg)] p-3">
      <p className="text-[10px] text-[var(--crm-muted)]">{label}</p>
      <p className="mt-1 text-sm font-semibold text-[var(--brand-text)]">{value}</p>
    </div>
  );
}
