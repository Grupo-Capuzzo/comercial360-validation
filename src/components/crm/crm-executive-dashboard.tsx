"use client";

import { useCallback, useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { loadLeads } from "@/services/leads.service";
import { scopedRows } from "@/services/crm-scope.client";
import type { CrmOpportunityRow, LeadCentralRow } from "@/types/database";
import { useRouter } from "next/navigation";

import { loadCrmExecutiveDashboard, loadCrmNotificationSummary } from "@/services/crm-executive.service";
import { loadRegisteredContracts } from "@/services/crm-contracts.service";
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
  AppPortfolioMetric,
  AppPortfolioProductMetric,
  ExecutiveAmount,
  RegisteredContractsReport,
  ServopaExecutiveMetric,
  CrmNotificationSummary,
} from "@/types/crm-executive";

const numberFormatter = new Intl.NumberFormat("pt-BR");
const currencyFormatter = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
  maximumFractionDigits: 0,
});
const SERVOPA_SALES_URL = "https://www.consorcioservopa.com.br/vendas/grupos";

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

function sumKnownAmounts(values: ExecutiveAmount[], canViewValues: boolean): ExecutiveAmount {
  if (!canViewValues) return null;
  const known = values.filter((value): value is number => value !== null && Number.isFinite(value));
  return known.length ? known.reduce((total, value) => total + value, 0) : null;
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
  const total = { total: 0, in_funnel: 0, out_of_funnel: 0, new_for_follow_up: 0, not_converted_count: 0, lost_count: 0, objective_known: 0, credit_known: 0, installment_known: 0, simulation_requested: 0, cazu_november: 0 };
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
      for (const key of ["total", "in_funnel", "out_of_funnel", "new_for_follow_up", "not_converted_count", "lost_count", "objective_known", "objective_home", "objective_vehicle", "credit_known", "installment_known", "simulation_requested", "cazu_november"] as const) {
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

function mergeAppPortfolio(branches: CrmExecutiveBranch[], canViewValues: boolean): AppPortfolioMetric | null {
  const available = branches.map((branch) => branch.app_portfolio).filter((metric): metric is AppPortfolioMetric => Boolean(metric?.available));
  if (!available.length) return null;

  const products = new Map<string, AppPortfolioProductMetric>();
  for (const metric of available) {
    for (const product of metric.products ?? []) {
      const current = products.get(product.code);
      if (!current) {
        products.set(product.code, { ...product });
        continue;
      }
      current.customer_summaries += product.customer_summaries;
      current.customers += product.customers;
      current.active_quotas = current.active_quotas === null || product.active_quotas === null
        ? null
        : current.active_quotas + product.active_quotas;
      current.participation_percentage = sumKnownAmounts(
        [current.participation_percentage, product.participation_percentage],
        canViewValues,
      );
      const participationByEmail = new Map((current.participation_by_client ?? []).map((client) => [client.email, client]));
      for (const client of product.participation_by_client ?? []) {
        const existing = participationByEmail.get(client.email);
        participationByEmail.set(client.email, existing ? {
          ...existing,
          name: existing.name || client.name,
          participation_percentage: existing.participation_percentage === null
            ? client.participation_percentage
            : client.participation_percentage === null
              ? existing.participation_percentage
              : existing.participation_percentage + client.participation_percentage,
        } : { ...client });
      }
      current.participation_by_client = [...participationByEmail.values()];
      current.principal_value = sumKnownAmounts([current.principal_value, product.principal_value], canViewValues);
      current.latest_reported_return = sumKnownAmounts([current.latest_reported_return, product.latest_reported_return], canViewValues);
      current.source_rows += product.source_rows;
      current.pending_source_rows += product.pending_source_rows;
      current.active_source_rows += product.active_source_rows;
      current.reserved_source_rows += product.reserved_source_rows;
      current.closed_source_rows += product.closed_source_rows;
      current.included_in_validated_subtotal &&= product.included_in_validated_subtotal;
      current.requires_reconciliation ||= product.requires_reconciliation;
      if (product.latest_reference && (!current.latest_reference || product.latest_reference > current.latest_reference)) current.latest_reference = product.latest_reference;
    }
  }

  const pending = available.reduce((total, metric) => total + (metric.pending_source_rows ?? 0), 0);
  const completeness = available.every((metric) => metric.complete === true);
  return {
    available: true,
    financial_values_available: canViewValues,
    source: available.map((metric) => metric.source).filter(Boolean).join(" · "),
    customer_product_summaries: available.reduce((total, metric) => total + (metric.customer_product_summaries ?? 0), 0),
    validated_subtotal: sumKnownAmounts(available.map((metric) => metric.validated_subtotal ?? null), canViewValues),
    pending_source_rows: pending,
    collected_at: available.map((metric) => metric.collected_at).filter((date): date is string => Boolean(date)).sort().at(-1) ?? null,
    complete: completeness,
    coverage_note: completeness ? "Posições atuais conciliadas para os produtos exibidos." : "Subtotal das posições conciliadas. A composição completa depende da revisão das linhas pendentes e das participações acionárias.",
    products: [...products.values()].sort((a, b) => a.name.localeCompare(b.name, "pt-BR")),
  };
}

function MetricCard({
  label,
  value,
  detail,
  breakdown = [],
  source = "Indicadores do CRM no escopo selecionado.",
  accent = false,
}: {
  label: string;
  value: string;
  detail: string;
  breakdown?: { label: string; value: string }[];
  source?: string;
  accent?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();

  return (
    <article className="group relative rounded-2xl border border-[var(--crm-border)] bg-[var(--crm-surface)] transition-colors hover:border-[var(--brand-accent)] focus-within:border-[var(--brand-accent)]">
      <button
        aria-controls={detailsId}
        aria-expanded={expanded}
        aria-label={`${label}: ${value}. Abrir detalhamento`}
        className="w-full rounded-2xl p-4 text-left outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--crm-surface)] sm:p-5"
        onClick={() => setExpanded((current) => !current)}
        type="button"
      >
        <span className="flex items-start justify-between gap-2">
          <span className="text-xs font-medium text-[var(--crm-muted)]">{label}</span>
          <span aria-hidden="true" className="shrink-0 text-[10px] font-semibold text-[var(--brand-accent-dark)]">{expanded ? "Fechar" : "Detalhar"}</span>
        </span>
        <span className={`mt-2 block text-2xl font-semibold tracking-tight ${accent ? "text-[var(--brand-accent-dark)]" : "text-[var(--brand-text)]"}`}>
          {value}
        </span>
        <span className="mt-1 block text-xs leading-5 text-[var(--crm-muted)]">{detail}</span>
      </button>

      {!expanded ? (
        <div aria-hidden="true" className="pointer-events-none absolute bottom-[calc(100%+0.5rem)] left-0 z-30 hidden w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-[var(--crm-border)] bg-[var(--crm-surface)] p-3 shadow-xl group-hover:block group-focus-within:block">
          <p className="text-xs font-semibold text-[var(--brand-text)]">{label} · {value}</p>
          <p className="mt-1 text-[11px] leading-4 text-[var(--crm-muted)]">{detail}</p>
          {breakdown.slice(0, 4).map((row) => (
            <p className="mt-2 flex justify-between gap-3 text-[11px] leading-4 text-[var(--brand-text)]" key={`${row.label}-${row.value}`}>
              <span className="min-w-0 truncate">{row.label}</span>
              <span className="shrink-0 font-semibold">{row.value}</span>
            </p>
          ))}
          <p className="mt-2 text-[10px] text-[var(--crm-muted)]">Clique ou toque para ver o detalhamento completo.</p>
        </div>
      ) : null}

      {expanded ? (
        <div className="mx-4 mb-4 rounded-xl border border-[var(--crm-border)] bg-[var(--brand-bg)] p-3 sm:mx-5 sm:mb-5" id={detailsId} role="region" aria-label={`Detalhamento: ${label}`}>
          <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--crm-muted)]">Detalhamento</p>
          <dl className="mt-2 max-h-72 space-y-2 overflow-y-auto">
            {breakdown.length ? breakdown.map((row) => (
              <div className="flex items-start justify-between gap-3 text-xs" key={`${row.label}-${row.value}`}>
                <dt className="min-w-0 text-[var(--crm-muted)]">{row.label}</dt>
                <dd className="min-w-0 break-words text-right font-semibold text-[var(--brand-text)]">{row.value}</dd>
              </div>
            )) : <p className="text-xs text-[var(--crm-muted)]">{detail}</p>}
          </dl>
          <p className="mt-3 border-t border-[var(--crm-border)] pt-2 text-[10px] leading-4 text-[var(--crm-muted)]">Fonte: {source}</p>
        </div>
      ) : null}
    </article>
  );
}

function StageMetricCard({
  stage,
  maxStageCount,
  breakdown,
}: {
  stage: CrmExecutiveStage;
  maxStageCount: number;
  breakdown: { label: string; value: string }[];
}) {
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();

  return (
    <article className="group relative rounded-xl border border-[var(--crm-border)] bg-[var(--brand-bg)] transition-colors hover:border-[var(--brand-accent)] focus-within:border-[var(--brand-accent)]">
      <button
        aria-controls={detailsId}
        aria-expanded={expanded}
        aria-label={`${stage.name}: ${count(stage.count)} oportunidades. Abrir detalhamento`}
        className="w-full rounded-xl p-3.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-accent)]"
        onClick={() => setExpanded((current) => !current)}
        type="button"
      >
        <span className="flex items-center justify-between gap-2">
          <span className="text-sm font-semibold text-[var(--brand-text)]">{stage.name}</span>
          <span className="rounded-full bg-[var(--brand-surface)] px-2 py-1 text-xs font-semibold text-[var(--brand-text)]">{count(stage.count)}</span>
        </span>
        <span aria-hidden="true" className="mt-3 block h-1.5 overflow-hidden rounded-full bg-[var(--crm-border)]">
          <span className="block h-full rounded-full bg-[var(--brand-accent)]" style={{ width: `${Math.max(stage.count ? 5 : 0, (stage.count / maxStageCount) * 100)}%` }} />
        </span>
        <span className="mt-2 block text-xs text-[var(--crm-muted)]">Potencial: <strong className="text-[var(--brand-text)]">{amount(stage.value)}</strong></span>
        <span className="mt-1 block text-[10px] font-semibold text-[var(--brand-accent-dark)]">{expanded ? "Fechar detalhamento" : "Toque para detalhar"}</span>
      </button>

      {!expanded ? (
        <div aria-hidden="true" className="pointer-events-none absolute bottom-[calc(100%+0.5rem)] left-0 z-30 hidden w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-[var(--crm-border)] bg-[var(--crm-surface)] p-3 shadow-xl group-hover:block group-focus-within:block">
          <p className="text-xs font-semibold text-[var(--brand-text)]">{stage.name} · {count(stage.count)} oportunidades</p>
          <p className="mt-1 text-[11px] text-[var(--crm-muted)]">Potencial nesta etapa: {amount(stage.value)}</p>
          {breakdown.slice(0, 4).map((row) => (
            <p className="mt-2 flex justify-between gap-3 text-[11px] text-[var(--brand-text)]" key={`${row.label}-${row.value}`}>
              <span className="truncate">{row.label}</span>
              <span className="shrink-0 font-semibold">{row.value}</span>
            </p>
          ))}
          <p className="mt-2 text-[10px] text-[var(--crm-muted)]">Clique ou toque para ver o detalhamento completo.</p>
        </div>
      ) : null}

      {expanded ? (
        <div className="mx-3.5 mb-3.5 rounded-lg border border-[var(--crm-border)] bg-[var(--crm-surface)] p-3" id={detailsId} role="region" aria-label={`Detalhamento da etapa ${stage.name}`}>
          <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--crm-muted)]">Oportunidades</p>
          <dl className="mt-2 max-h-72 space-y-2 overflow-y-auto">
            {breakdown.map((row) => (
              <div className="flex items-start justify-between gap-3 text-xs" key={`${row.label}-${row.value}`}>
                <dt className="text-[var(--crm-muted)]">{row.label}</dt>
                <dd className="text-right font-semibold text-[var(--brand-text)]">{row.value}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-3 border-t border-[var(--crm-border)] pt-2 text-[10px] leading-4 text-[var(--crm-muted)]">Conta oportunidades que estão nesta etapa. O potencial soma os valores informados para essas oportunidades.</p>
        </div>
      ) : null}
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

function NotificationOperationsCard({ summary }: { summary: CrmNotificationSummary | null }) {
  const pending = summary?.pendentes ?? {};
  const pendingTotal = Object.values(pending).reduce((total, value) => total + (Number(value) || 0), 0);
  const specialistWindow = summary
    ? `${summary.configuracao.hora_inicio.slice(0, 5)}–${summary.configuracao.hora_fim.slice(0, 5)} BRT`
    : "09:00–18:00 BRT";

  return (
    <section aria-label="Operação da Cazu e notificações" className="rounded-2xl border border-[var(--crm-border)] bg-[var(--crm-surface)] p-4 sm:p-5">
      <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-start">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--brand-accent-dark)]">Operação automática</p>
          <h3 className="mt-1 text-base font-semibold text-[var(--brand-text)]">Cazu 24h · especialistas no horário comercial</h3>
          <p className="mt-1 max-w-3xl text-xs leading-5 text-[var(--crm-muted)]">
            A Cazu registra o lead a qualquer hora e continua falando no WhatsApp. O SLA do especialista começa no próximo período de {specialistWindow}; cada evento fica na fila do CRM sem duplicar o WhatsApp.
          </p>
        </div>
        <div className="grid grid-cols-2 gap-2 text-center text-xs sm:min-w-[250px]">
          <div className="rounded-xl bg-[var(--brand-bg)] px-3 py-2.5">
            <span className="block text-[var(--crm-muted)]">Pendentes</span>
            <strong className="mt-1 block text-lg text-[var(--brand-text)]">{pendingTotal}</strong>
            <span className="block text-[10px] text-[var(--crm-muted)]">e-mail · push · in-app</span>
          </div>
          <div className="rounded-xl bg-[var(--brand-bg)] px-3 py-2.5">
            <span className="block text-[var(--crm-muted)]">WhatsApp Cazu</span>
            <strong className="mt-1 block text-lg text-[var(--brand-text)]">{summary?.whatsapp_delegado ?? "—"}</strong>
            <span className="block text-[10px] text-[var(--crm-muted)]">delegado, sem duplicidade</span>
          </div>
        </div>
      </div>
      <div className="mt-4 flex flex-wrap gap-2 text-[11px] font-medium">
        <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-emerald-800">Cazu: 24 horas</span>
        <span className="rounded-full bg-blue-100 px-2.5 py-1 text-blue-800">SLA: {summary?.configuracao.minutos_sla_especialista ?? 30} min úteis</span>
        <span className="rounded-full bg-amber-100 px-2.5 py-1 text-amber-800">E-mail e push dependem do dispatcher configurado</span>
      </div>
      {!summary ? (
        <p className="mt-3 text-[11px] text-amber-800">A fila aparecerá aqui assim que a migração de notificações for publicada no Supabase.</p>
      ) : null}
    </section>
  );
}

function monthLabel(month: string) {
  const date = new Date(`${month}-01T12:00:00`);
  return new Intl.DateTimeFormat("pt-BR", { month: "short" }).format(date).replace(".", "");
}

function monthYearLabel(month: string) {
  const date = new Date(`${month}-01T12:00:00`);
  return new Intl.DateTimeFormat("pt-BR", { month: "short", year: "numeric" }).format(date).replace(".", "");
}

export function CrmExecutiveDashboard({ context }: { context: CrmScopeContext }) {
  const router = useRouter();
  const [storedData, setStoredData] = useState<CrmExecutiveDashboardData | null>(null);
  const [dashboardError, setDashboardError] = useState<{ scope: string; message: string } | null>(null);
  const [dashboardReadyScope, setDashboardReadyScope] = useState<string | null>(null);
  const [selectedBranch, setSelectedBranch] = useState("todas");
  const data = dashboardReadyScope === context.scope ? storedData : null;
  const error = dashboardError?.scope === context.scope ? dashboardError.message : null;
  const loading = dashboardReadyScope !== context.scope && error === null;

  const refresh = useCallback(async () => {
    setDashboardReadyScope(null);
    setDashboardError(null);
    try {
      const result = await loadCrmExecutiveDashboard(context.scope);
      if (result.ok) {
        setStoredData(result.data);
        setDashboardReadyScope(context.scope);
      } else {
        setDashboardError({ scope: context.scope, message: result.error });
      }
    } catch {
      setDashboardError({ scope: context.scope, message: "crm_dashboard_unavailable" });
    }
  }, [context.scope]);

  useEffect(() => {
    let active = true;
    void loadCrmExecutiveDashboard(context.scope).then((result) => {
      if (!active) return;
      if (result.ok) {
        setStoredData(result.data);
        setDashboardReadyScope(context.scope);
      } else {
        setDashboardError({ scope: context.scope, message: result.error });
      }
    }).catch(() => {
      if (!active) return;
      setDashboardError({ scope: context.scope, message: "crm_dashboard_unavailable" });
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

  const recordScope = context.general && selectedBranch !== "todas" ? selectedBranch : context.scope;
  const dashboardReady = dashboardReadyScope === context.scope;
  const [contractReportState, setContractReportState] = useState<{ scope: string; result: Awaited<ReturnType<typeof loadRegisteredContracts>> } | null>(null);
  useEffect(() => {
    let current = true;
    if (!dashboardReady) return () => { current = false; };
    void loadRegisteredContracts(recordScope).then((result) => {
      if (current) setContractReportState({ scope: recordScope, result });
    });
    return () => { current = false; };
  }, [dashboardReady, recordScope]);
  const contractReport = contractReportState?.scope === recordScope ? contractReportState.result : null;
  const [notificationState, setNotificationState] = useState<{ scope: string; result: Awaited<ReturnType<typeof loadCrmNotificationSummary>> } | null>(null);
  useEffect(() => {
    let current = true;
    if (!dashboardReady) return () => { current = false; };
    void loadCrmNotificationSummary(recordScope).then((result) => {
      if (current) setNotificationState({ scope: recordScope, result });
    });
    return () => { current = false; };
  }, [dashboardReady, recordScope]);
  const notificationSummary = notificationState?.scope === recordScope && notificationState.result.ok ? notificationState.result.data : null;
  const [records,setRecords] = useState<{scope:string;leads:LeadCentralRow[];ops:CrmOpportunityRow[]}|null>(null);
  useEffect(()=>{
    let current=true;
    if (!dashboardReady) return ()=>{current=false;};
    void (async()=>{
      const leadsResult = await loadLeads(recordScope);
      if (!current || leadsResult.error) return;
      const opportunitiesResult = await scopedRows<CrmOpportunityRow>(recordScope,"opportunities");
      if(current && !opportunitiesResult.error) setRecords({scope:recordScope,leads:leadsResult.data,ops:opportunitiesResult.data});
    })().catch(()=>{});
    return ()=>{current=false;};
  },[dashboardReady,recordScope]);
  const leads = records?.scope===recordScope ? records.leads : [];
  const ops = records?.scope===recordScope ? records.ops : [];
  const opportunityRows=(filter:(o:CrmOpportunityRow)=>boolean)=>ops.filter(filter).map(o=>({label:o.nome_cliente||o.nome_prospect||o.titulo,value:[o.etapa_nome, data?.can_view_values ? amount(o.valor_potencial):null, o.proxima_acao].filter(Boolean).join(" · ")}));
  const leadRows=(filter:(l:LeadCentralRow)=>boolean)=>leads.filter(filter).map(l=>({label:l.nome,value:[l.objetivo,l.origem,l.investimento_mensal].filter(Boolean).join(" · ")}));
  const linked=(l:LeadCentralRow)=>Boolean(l.detalhes && typeof l.detalhes==="object" && !Array.isArray(l.detalhes) && l.detalhes.crm_oportunidade_id);
  const proposalValue = totals.stages.find((stage) => stage.code.toUpperCase() === "PROPOSTA")?.value ?? null;
  const servopa = visibleBranches.find((branch) => branch.scope === "cred")?.servopa ?? null;
  const appPortfolio = mergeAppPortfolio(visibleBranches, data?.can_view_values ?? false);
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
          {context.general || context.scope === "cred" ? (
            <p className="mt-2 max-w-3xl text-xs leading-5 text-[var(--crm-muted)]">
              A Cazu registra a intenção e a qualificação; o especialista confere os dados e conclui a venda no sistema oficial da Servopa. Documentos são opcionais nesta etapa do Portal.
            </p>
          ) : null}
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
            <>
              <a
                className="inline-flex min-h-10 items-center justify-center rounded-xl bg-[var(--brand-accent)] px-4 text-sm font-semibold text-[var(--brand-on-accent)] transition hover:brightness-95 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand-accent)]"
                href="/consorcio/propostas"
              >
                Gerar proposta no Portal
              </a>
              <a
                aria-label="Abrir sistema de vendas do Consórcio Servopa"
                className="inline-flex min-h-10 items-center justify-center rounded-xl border border-[var(--brand-accent)] px-4 text-sm font-semibold text-[var(--brand-accent-dark)] transition hover:bg-[var(--brand-bg)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand-accent)]"
                href={SERVOPA_SALES_URL}
                rel="noreferrer"
                target="_blank"
                title="O especialista conclui o cadastro e a venda no ambiente oficial da Servopa"
              >
                Abrir vendas Servopa
              </a>
            </>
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
            <p className="mt-1 text-xs text-amber-900/80">{error === "crm_query_timeout" ? "A consulta demorou além do limite. Tente novamente em alguns instantes." : error === "session_required" ? "Sua sessão expirou. Entre novamente no Portal." : error === "crm_scope_forbidden" ? "Seu acesso não permite consultar este painel." : "O painel está temporariamente indisponível. Tente novamente em alguns instantes."}</p>
          </div>
          <button className="min-h-10 rounded-xl border border-amber-400 px-4 text-sm font-semibold text-amber-950 hover:bg-amber-100" onClick={() => void refresh()} type="button">
            Tentar novamente
          </button>
        </section>
      ) : (
        <>
          <section aria-label="Indicadores do funil" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
            <MetricCard
              label="Leads em aberto"
              value={count(totals.openCount)}
              detail="Oportunidades nas etapas abertas do CRM"
              breakdown={opportunityRows(o=>o.etapa_tipo==="aberta")}
              source="Oportunidades em etapas abertas do CRM, separadas por filial."
            />
            <MetricCard
              label="Potencial em aberto"
              value={amount(totals.openValue)}
              detail="Soma do valor potencial no funil"
              breakdown={opportunityRows(o=>o.etapa_tipo==="aberta")}
              source="Valor potencial das oportunidades abertas. O total respeita a permissão financeira do usuário."
              accent
            />
            <MetricCard
              label="Propostas"
              value={count(totals.proposalCount)}
              detail={proposalValue === null ? "Valor de proposta indisponível" : `Em etapa de proposta · ${amount(proposalValue)}`}
              breakdown={opportunityRows(o=>o.etapa_codigo.toUpperCase()==="PROPOSTA")}
              source="Oportunidades na etapa Proposta do funil; o valor só aparece quando a fonte o informa."
            />
            <MetricCard
              label="Fechados no CRM"
              value={count(totals.wonCount)}
              detail={`${amount(totals.wonValue)} registrados como ganhos`}
              breakdown={opportunityRows(o=>o.etapa_tipo==="ganha")}
              source="Oportunidades marcadas como ganhas no CRM."
            />
            <MetricCard
              label="Taxa de fechamento"
              value={totals.winRate === null ? "—" : `${totals.winRate.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`}
              detail={`${count(totals.wonCount)} ganhos de ${count(totals.closedCount)} oportunidades encerradas`}
              breakdown={opportunityRows(o=>["ganha","perdida"].includes(o.etapa_tipo))}
              source="Ganhos ÷ total de oportunidades encerradas (ganhas + perdidas). Oportunidades ainda abertas não entram na taxa."
            />
          </section>

          <LeadHistory key={context.general ? selectedBranch : context.scope} scope={context.general && selectedBranch !== "todas" ? selectedBranch : context.scope} />
          <NotificationOperationsCard summary={notificationSummary} />
          <section aria-label="Indicadores de leads recebidos" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6">
            <MetricCard
              label="Leads recebidos"
              value={count(totals.leadMetrics.total)}
              detail="Todos os registros da central comercial neste escopo"
              breakdown={leadRows(()=>true)}
              source="Registros recebidos na central comercial dentro do escopo e período carregados pelo painel."
            />
            <MetricCard
              label="Leads no funil"
              value={count(totals.leadMetrics.in_funnel)}
              detail="Já vinculados a uma oportunidade do CRM"
              breakdown={leadRows(linked)}
              source="Leads que já possuem vínculo com uma oportunidade do CRM."
              accent
            />
            <MetricCard
              label="Novos para follow-up"
              value={count(totals.leadMetrics.new_for_follow_up)}
              detail="Status novo e sem oportunidade no CRM"
              breakdown={leadRows(l=>!linked(l) && l.status?.toLowerCase()==="novo")}
              source="Leads classificados como novos que ainda não têm oportunidade vinculada."
              accent
            />
            <MetricCard
              label="Não convertidos"
              value={count(totals.leadMetrics.not_converted_count)}
              detail="Classificados como não conversão, fora do funil"
              breakdown={leadRows(l=>!linked(l) && ["nao_convertido","perdido"].includes(l.status?.toLowerCase() ?? ""))}
              source="Leads sem oportunidade vinculada e classificados como não convertidos ou perdidos."
            />
            <MetricCard
              label="Com objetivo informado"
              value={count(totals.leadMetrics.objective_known)}
              detail="Objetivo preenchido no formulário ou atendimento"
              breakdown={leadRows(l=>Boolean(l.objetivo?.trim()))}
              source="Leads cujo formulário ou atendimento registrou um objetivo comercial."
            />
            <MetricCard
              label="Cazu · novembro"
              value={count(totals.leadMetrics.cazu_november)}
              detail="Leads recebidos no WhatsApp em novembro de 2026"
              breakdown={leadRows(l=>l.origem==="Atendimento WhatsApp Cazu" && l.origem_tipo?.toLowerCase()==="hermes" && l.data_entrada>="2026-11-01T03:00" && l.data_entrada<"2026-12-01T03:00")}
              source="Registros do canal WhatsApp Cazu recebidos em novembro de 2026."
            />
          </section>

          <div className="grid gap-4 xl:grid-cols-[minmax(0,1.35fr)_minmax(300px,.8fr)]">
            <Panel title="Funil do CRM por etapa" description="Quantidade de oportunidades e valor potencial em cada fase. Prazos de SLA ainda dependem de metas definidas pela empresa.">
              {totals.stages.length ? (
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  {totals.stages.map((stage) => (
                    <StageMetricCard
                      key={stage.code}
                      stage={stage}
                      maxStageCount={maxStageCount}
                      breakdown={opportunityRows(o=>o.etapa_codigo===stage.code)}
                    />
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
                      <th className="px-2 pb-3 text-right font-medium">Acompanhamento</th>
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
                        <td className="px-2 py-3 text-right text-[var(--brand-text)]">{count(product.in_funnel)}<span className="block text-[var(--crm-muted)]">{count(product.new_for_follow_up)} novos · {count(product.not_converted_count)} não convertidos</span></td>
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
          {contractReport?.ok ? <RegisteredContractsPanel metric={contractReport.data} /> : null}
          {contractReport && !contractReport.ok ? <Panel title="Contratos registrados · todos os serviços desde jul/2026"><EmptyState message="Não foi possível carregar os contratos registrados para este escopo." /></Panel> : null}
          {appPortfolio ? <AppPortfolioPanel metric={appPortfolio} canViewValues={data?.can_view_values ?? false} /> : null}

          <p className="text-right text-[11px] text-[var(--crm-muted)]">
            Atualizado em {data?.generated_at ? new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" }).format(new Date(data.generated_at)) : "—"}
          </p>
        </>
      )}
    </div>
  );
}

function RegisteredContractsPanel({ metric }: { metric: RegisteredContractsReport }) {
  const latestDate = metric.latest_contract_date
    ? new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeZone: "UTC" }).format(new Date(`${metric.latest_contract_date}T12:00:00Z`))
    : "sem registro";
  const months = (metric.months ?? []).slice(-6).reverse();
  const services = metric.services ?? [];
  const missingStatuses = services.reduce((total, service) => total + service.source_status_missing, 0);

  return (
    <Panel title="Contratos registrados · todos os serviços desde jul/2026" description="Produção contratual agrupada por mês e serviço, pela data de início registrada.">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-left text-sm">
          <thead><tr className="text-xs text-[var(--crm-muted)]">{["Mês", "Contratos", "Clientes", "Ativos hoje", "Cancelados / inativos", "Sem situação"].map((label) => <th className="p-2" key={label}>{label}</th>)}</tr></thead>
          <tbody>{months.map((month) => <tr className="border-t border-[var(--crm-border)]" key={month.month}>
            <td className="p-2">{monthYearLabel(month.month)}</td><td className="p-2 font-semibold">{count(month.contracts)}</td><td className="p-2">{count(month.clients)}</td><td className="p-2">{count(month.active_contracts)}</td><td className="p-2">{count(month.inactive_contracts)}</td><td className="p-2">{count(month.source_status_missing)}</td>
          </tr>)}</tbody>
        </table>
      </div>
      <div className="mt-5 overflow-x-auto">
        <h3 className="mb-2 font-semibold">Totais por serviço · jul/2026 em diante</h3>
        <table className="w-full min-w-[640px] text-left text-sm">
          <thead><tr className="text-xs text-[var(--crm-muted)]">{["Serviço", "Contratos", "Clientes", "Ativos hoje", "Cancelados / inativos", "Último registro"].map((label) => <th className="p-2" key={label}>{label}</th>)}</tr></thead>
          <tbody>{services.map((service) => <tr className="border-t border-[var(--crm-border)]" key={service.product_id}>
            <td className="p-2">{service.name}<span className="block text-xs text-[var(--crm-muted)]">{service.company}</span></td><td className="p-2 font-semibold">{count(service.contracts)}</td><td className="p-2">{count(service.clients)}</td><td className="p-2">{count(service.active_contracts)}</td><td className="p-2">{count(service.inactive_contracts)}</td><td className="p-2">{service.latest_contract_date ? new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeZone: "UTC" }).format(new Date(`${service.latest_contract_date}T12:00:00Z`)) : "—"}</td>
          </tr>)}</tbody>
        </table>
      </div>
      <p className="mt-3 text-xs leading-5 text-[var(--crm-muted)]">Fonte: {metric.source}. Período desde 01/07/2026. Último contrato registrado: {latestDate}.{missingStatuses ? ` ${count(missingStatuses)} linha(s) estão sem situação confirmada na vigência do D4.` : ""} A contagem de clientes é distinta por mês ou serviço; o mesmo cliente pode aparecer em mais de um serviço.</p>
    </Panel>
  );
}

function AppPortfolioPanel({ metric, canViewValues }: { metric: AppPortfolioMetric; canViewValues: boolean }) {
  const products = metric.products ?? [];
  const categoryOf = (product: AppPortfolioProductMetric) => product.category ?? (
    product.code.startsWith("ACOES_") ? "actions" :
      ["AGRONEGOCIO", "CONSTRUCAO_CIVIL", "SAUDE_PRIME"].includes(product.code) ? "condominiums" : "other"
  );
  const condominiums = products.filter((product) => categoryOf(product) === "condominiums");
  const actions = products.filter((product) => categoryOf(product) === "actions");
  const otherProducts = products.filter((product) => categoryOf(product) === "other");
  const reference = (value: string | null) => value
    ? new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeZone: "UTC" }).format(new Date(`${value}T12:00:00Z`))
    : "Sem data";
  const reconciliation = (product: AppPortfolioProductMetric) => (
    <span className={product.requires_reconciliation ? "rounded-full bg-amber-100 px-2 py-1 text-xs font-semibold text-amber-900" : "rounded-full bg-emerald-100 px-2 py-1 text-xs font-semibold text-emerald-800"}>
      {product.pending_source_rows ? `${count(product.pending_source_rows)} pendente(s)` : product.requires_reconciliation ? "Revisar" : "Conciliado"}
    </span>
  );

  return (
    <Panel title="Investimentos · Grupo Capuzzo App" description="Posição mais recente por cliente e produto no consolidado do Comercial 360. Condomínios e ações são acompanhados separadamente; ações são participação percentual, não cotas.">
      <div className="grid gap-3 sm:grid-cols-3">
        <MiniMetric label="Resumos cliente-produto" value={count(metric.customer_product_summaries ?? 0)} />
        <MiniMetric label="Subtotal conciliado · sem ações" value={canViewValues ? amount(metric.validated_subtotal ?? null) : "Sem permissão de valores"} />
        <MiniMetric label="Registros pendentes" value={count(metric.pending_source_rows ?? 0)} />
      </div>
      {condominiums.length ? (
        <div className="mt-4 overflow-x-auto">
          <h3 className="mb-2 text-sm font-semibold text-[var(--brand-text)]">Condomínios</h3>
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead className="text-xs text-[var(--crm-muted)]"><tr>
              {["Produto", "Clientes com registro", "Cotas ativas", "Principal na posição", "Rendimento informado", "Referência", "Conciliação"].map((label) => <th className="p-2" key={label}>{label}</th>)}
            </tr></thead>
            <tbody>{condominiums.map((product) => (
              <tr className="border-t border-[var(--crm-border)]" key={product.code}>
                <td className="p-2 font-semibold text-[var(--brand-text)]">{product.name}<span className="block text-[11px] font-normal text-[var(--crm-muted)]">{count(product.source_rows)} linhas de origem</span></td>
                <td className="p-2">{count(product.customers)}</td>
                <td className="p-2">{product.active_quotas === null ? "—" : count(product.active_quotas)}</td>
                <td className="p-2">{canViewValues ? (product.included_in_validated_subtotal ? amount(product.principal_value) : "Em revisão") : "Restrito"}</td>
                <td className="p-2">{canViewValues ? amount(product.latest_reported_return) : "Restrito"}</td>
                <td className="p-2">{reference(product.latest_reference)}</td>
                <td className="p-2">{reconciliation(product)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      ) : null}
      {actions.length ? (
        <div className="mt-6 overflow-x-auto border-t border-[var(--crm-border)] pt-4">
          <h3 className="text-sm font-semibold text-[var(--brand-text)]">Ações · participação percentual</h3>
          <p className="mt-1 mb-2 text-xs leading-5 text-[var(--crm-muted)]">Percentuais consolidados por e-mail e posição vigente, separados das cotas dos condomínios.</p>
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead className="text-xs text-[var(--crm-muted)]"><tr>
              {["Ação", "Clientes com registro", "Participação ativa", "Valor informado", "Rendimento informado", "Referência", "Conciliação"].map((label) => <th className="p-2" key={label}>{label}</th>)}
            </tr></thead>
            <tbody>{actions.map((product) => (
              <tr className="border-t border-[var(--crm-border)]" key={product.code}>
                <td className="p-2 font-semibold text-[var(--brand-text)]">{product.name}<span className="block text-[11px] font-normal text-[var(--crm-muted)]">{count(product.source_rows)} linhas de origem</span></td>
                <td className="p-2">{count(product.customers)}</td>
                <td className="p-2">
                  {canViewValues && typeof product.participation_percentage === "number" ? `${numberFormatter.format(product.participation_percentage)}%` : canViewValues ? "Não informado" : "Restrito"}
                  {canViewValues && product.participation_by_client?.length ? (
                    <details className="mt-1 text-xs">
                      <summary className="cursor-pointer text-[var(--brand-accent-dark)]">Ver por cliente</summary>
                      <ul className="mt-1 space-y-1">
                        {product.participation_by_client.map((client) => (
                          <li className="flex justify-between gap-3" key={client.email}>
                            <span>{client.name}</span>
                            <span className="font-semibold">{client.participation_percentage === null ? "—" : `${numberFormatter.format(client.participation_percentage)}%`}</span>
                          </li>
                        ))}
                      </ul>
                    </details>
                  ) : null}
                </td>
                <td className="p-2">{canViewValues ? (product.principal_value === null ? "Em revisão" : amount(product.principal_value)) : "Restrito"}</td>
                <td className="p-2">{canViewValues ? amount(product.latest_reported_return) : "Restrito"}</td>
                <td className="p-2">{reference(product.latest_reference)}</td>
                <td className="p-2">{reconciliation(product)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      ) : null}
      {otherProducts.length ? (
        <div className="mt-6 overflow-x-auto border-t border-[var(--crm-border)] pt-4">
          <h3 className="mb-2 text-sm font-semibold text-[var(--brand-text)]">Outros produtos</h3>
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead className="text-xs text-[var(--crm-muted)]"><tr>
              {["Produto", "Clientes com registro", "Unidades", "Valor informado", "Rendimento informado", "Referência", "Conciliação"].map((label) => <th className="p-2" key={label}>{label}</th>)}
            </tr></thead>
            <tbody>{otherProducts.map((product) => (
              <tr className="border-t border-[var(--crm-border)]" key={product.code}>
                <td className="p-2 font-semibold text-[var(--brand-text)]">{product.name}<span className="block text-[11px] font-normal text-[var(--crm-muted)]">{count(product.source_rows)} linhas de origem</span></td>
                <td className="p-2">{count(product.customers)}</td>
                <td className="p-2">{product.active_quotas === null ? "—" : count(product.active_quotas)}</td>
                <td className="p-2">{canViewValues ? (product.included_in_validated_subtotal ? amount(product.principal_value) : "Em revisão") : "Restrito"}</td>
                <td className="p-2">{canViewValues ? amount(product.latest_reported_return) : "Restrito"}</td>
                <td className="p-2">{reference(product.latest_reference)}</td>
                <td className="p-2">{reconciliation(product)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      ) : null}
      {!products.length ? <EmptyState message="Ainda não há posições App conciliadas para este escopo." /> : null}
      <p className="mt-3 rounded-xl bg-[var(--brand-bg)] p-3 text-xs leading-5 text-[var(--crm-muted)]">{metric.coverage_note} Rendimento informado é o valor da posição mais recente, não o acumulado pago. Registros históricos não são somados como novas aquisições. {metric.collected_at ? `Última coleta: ${new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" }).format(new Date(metric.collected_at))}.` : ""}</p>
      {!canViewValues ? <p className="mt-2 text-xs text-[var(--crm-muted)]">Este perfil consulta quantidades e referências, sem permissão para valores financeiros.</p> : null}
    </Panel>
  );
}

function LeadHistory({ scope }: {scope: string}) {
  const [rows,setRows] = useState<LeadCentralRow[]>([]);
  const [state,setState] = useState("Carregando histórico…");
  const [selection,setSelection] = useState("");
  const [dimension,setDimension] = useState("Objetivo");
  const [status,setStatus] = useState("nao_convertido");
  useEffect(() => {
    let current = true;
    loadLeads(scope).then(result => {
      if (current) { setRows(result.data); setState(result.error ? "Falha ao consultar os leads." : ""); }
    }).catch(() => { if(current) setState("Falha ao consultar os leads."); });
    return () => { current = false; };
  }, [scope]);
  const groups = new Map<string,LeadCentralRow[]>();
  for (const lead of rows.filter(r => !status || r.status === status)) {
    const origin = lead.origem || "Sem origem";
    const channel = /remarketing/i.test(origin) ? "Remarketing" : /whats|cazu|hermes/i.test(origin) ? "WhatsApp" : /palestra|crea|sinduscon|secretaria de obras|capuzzo experience/i.test(origin) ? "Palestras e eventos" : /instagram/i.test(origin) ? "Instagram" : origin;
    const field = dimension === "Objetivo" ? lead.objetivo : dimension === "Parcela" ? lead.investimento_mensal : dimension === "Crédito" ? lead.faixa_valor : dimension === "Canal" ? channel : dimension === "Mês de entrada" ? lead.data_entrada?.slice(0,7) : origin;
    for (const key of new Set((field || "").split(";").map(v=>v.trim()).filter(Boolean).map(v=>v.toLocaleLowerCase("pt-BR")).concat(field?.trim() ? [] : ["Não informado"]))) {
      const bucket = groups.get(key) || []; bucket.push(lead); groups.set(key,bucket);
    }
  }
  return <Panel title="Carteira para follow-up" description="Selecione uma faixa, objetivo ou canal para ver quem contatar. Um lead pode ter vários objetivos.">
    <div className="flex flex-wrap gap-3"><select aria-label="Situação dos leads" value={status} onChange={e=>{setStatus(e.target.value);setSelection("");}}><option value="nao_convertido">Não convertidos</option><option value="">Todos os leads</option></select>
    <select aria-label="Analisar por" value={dimension} onChange={e=>{setDimension(e.target.value);setSelection("");}}>{["Objetivo","Parcela","Crédito","Canal","Origem","Mês de entrada"].map(x=><option key={x}>{x}</option>)}</select></div>
    {state || <div className="my-3 flex flex-wrap gap-2">{[...groups].sort((a,b)=>b[1].length-a[1].length).map(([key,list])=><button type="button" aria-pressed={selection===key} className="rounded-lg border px-3 py-2 text-sm aria-pressed:font-bold" key={key} onClick={()=>setSelection(key)}>{key} · {list.length}</button>)}{!groups.size && "Nenhum lead neste recorte."}</div>}
    {selection && <ul className="max-h-96 space-y-2 overflow-auto">{groups.get(selection)?.map(l=><li key={l.lead_id} className="rounded-lg border p-3 text-sm"><strong>{l.nome}</strong> · {l.origem || "Origem não informada"}<br/>{l.objetivo || "Sem objetivo"} · Crédito: {l.faixa_valor || "não informado"} · Parcela: {l.investimento_mensal || "não informada"}</li>)}</ul>}
  </Panel>;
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
  const segments = new Map<string,{ contracts:number; active:number; credit:number }>();
  for(const p of products){const row=segments.get(p.segment) || {contracts:0,active:0,credit:0}; row.contracts+=p.contracts; row.active+=p.active; row.credit+=p.credit_sold || 0; segments.set(p.segment,row);}
  const delinquency = metric.delinquency;
  return (
    <Panel title="Consórcio · Capuzzo Cred" description="Produção Servopa e inadimplência atual. Os fechamentos abaixo são contratos da fonte oficial; o funil acima acompanha oportunidades do CRM.">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard
          label="Contratos registrados"
          value={count(metric.total_records ?? 0)}
          detail={`${count(metric.active_count ?? 0)} ativos · ${count(metric.cancelled_count ?? 0)} cancelados · ${count(metric.reversed_count ?? 0)} estornados`}
          breakdown={[
            { label: "Ativos", value: count(metric.active_count ?? 0) },
            { label: "Cancelados", value: count(metric.cancelled_count ?? 0) },
            { label: "Estornados", value: count(metric.reversed_count ?? 0) },
            { label: "Demais situações", value: count(Math.max(0, (metric.total_records ?? 0) - (metric.active_count ?? 0) - (metric.cancelled_count ?? 0) - (metric.reversed_count ?? 0))) },
          ]}
          source="Contratos identificados na base oficial Servopa, agrupados pela situação atual."
        />
        <MetricCard
          label="Crédito ativo"
          value={amount(metric.active_credit ?? null)}
          detail={`${count(metric.active_count ?? 0)} contratos ativos`}
          breakdown={products.map((product) => ({ label: `${product.name} · ${product.segment}`, value: `${count(product.active)} · ${amount(product.credit_active)}` }))}
          source="Crédito dos contratos ativos na Servopa, agrupado por produto e segmento."
          accent
        />
        <MetricCard
          label="Crédito vendido"
          value={amount(metric.sold_credit ?? null)}
          detail={`${count(metric.sold_count ?? 0)} contratos sem estorno`}
          breakdown={products.map((product) => ({ label: `${product.name} · ${product.segment}`, value: `${count(product.contracts)} · ${amount(product.credit_sold)}` }))}
          source="Crédito dos contratos vendidos sem estorno, agrupado por produto e segmento."
        />
        <MetricCard
          label="Ticket médio vendido"
          value={amount(metric.avg_sold_ticket ?? null)}
          detail="Contratos vendidos sem estorno"
          breakdown={[{ label: "Contratos considerados", value: count(metric.sold_count ?? 0) }, { label: "Crédito vendido", value: amount(metric.sold_credit ?? null) }]}
          source="Crédito vendido dividido pela quantidade de contratos vendidos sem estorno."
        />
        <MetricCard
          label="Ticket médio ativo"
          value={amount(metric.avg_active_ticket ?? null)}
          detail={`Parcela média ativa: ${amount(metric.avg_active_installment ?? null)}`}
          breakdown={[{ label: "Contratos ativos", value: count(metric.active_count ?? 0) }, { label: "Crédito ativo", value: amount(metric.active_credit ?? null) }, { label: "Parcela média", value: amount(metric.avg_active_installment ?? null) }]}
          source="Ticket médio calculado sobre contratos ativos; parcela média considera o valor mensal registrado na Servopa."
        />
        <MetricCard
          label="Média de vendas por mês"
          value={amount(monthlyAverage)}
          detail="Crédito registrado nos últimos 12 meses"
          breakdown={(metric.months ?? []).map((month) => ({ label: monthYearLabel(month.month), value: `${count(month.contracts)} contratos · ${amount(month.credit)}` }))}
          source="Soma do crédito vendido na janela de 12 meses dividida por 12."
        />
        <MetricCard
          label="Contemplados / alienados"
          value={`${count(metric.contemplated_count ?? 0)} / ${count(metric.alienated_count ?? 0)}`}
          detail="Contratos com marcador positivo na Servopa"
          breakdown={[{ label: "Contemplados", value: count(metric.contemplated_count ?? 0) }, { label: "Alienados", value: count(metric.alienated_count ?? 0) }]}
          source="Marcadores de contemplação e alienação registrados nos contratos da Servopa."
        />
        <MetricCard
          label="Contratos com seguro"
          value={count(metric.insured_count ?? 0)}
          detail={`${count(metric.active_insured_count ?? 0)} ativos com seguro`}
          breakdown={[{ label: "Com seguro", value: count(metric.insured_count ?? 0) }, { label: "Ativos com seguro", value: count(metric.active_insured_count ?? 0) }]}
          source="Contratos marcados com seguro na base Servopa; comissão não é estimada quando a taxa não está disponível."
        />
        <MetricCard
          label="Contratos flex"
          value={count(metric.flex_count ?? 0)}
          detail="Marcados como flex na base Servopa"
          breakdown={[{ label: "Contratos flex", value: count(metric.flex_count ?? 0) }, { label: "Todos os contratos", value: count(metric.total_records ?? 0) }]}
          source="Marcador de flex do contrato na base Servopa."
        />
      </div>

      <section className="mt-4 rounded-xl border border-[var(--crm-border)] p-4"><h3 className="font-semibold">Clientes e vendas de consórcio por mês</h3><p className="my-2 text-xs text-[var(--crm-muted)]">Data da venda na Servopa. Cada CPF ou CNPJ conta uma vez por mês. Novo é quem fez a primeira compra registrada no histórico. Estornos são excluídos.</p><div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr>{["Mês","Compradores","Novos","Recorrentes","Contratos","Crédito vendido"].map(h=><th className="p-2" key={h}>{h}</th>)}</tr></thead><tbody>{[...(metric.months ?? [])].reverse().map(row=><tr key={row.month} className="border-t border-[var(--crm-border)]">{[monthYearLabel(row.month),count(row.buyers),count(row.new_buyers),count(Math.max(0,row.buyers-row.new_buyers)),count(row.contracts),amount(row.credit)].map((v,i)=><td className="p-2" key={i}>{v}</td>)}</tr>)}</tbody></table></div></section>
      <div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(280px,.8fr)]">
        <section className="rounded-xl border border-[var(--crm-border)] p-4">
          <h3 className="text-sm font-semibold text-[var(--brand-text)]">Produção por segmento</h3>
          {[...segments].sort((a,b)=>b[1].credit-a[1].credit).map(([name,row])=><div key={name} className="mt-3 rounded-lg border p-3 text-sm"><strong>{name}</strong><p>{row.contracts} contratos · {row.active} ativos</p>{canViewValues && <p>Crédito vendido: {amount(row.credit)}</p>}</div>)}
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
