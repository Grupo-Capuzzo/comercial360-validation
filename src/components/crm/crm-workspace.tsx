"use client";

import { Component, useEffect, useState, type ErrorInfo, type ReactNode } from "react";

import { ClientsPage } from "@/components/clients/clients-page";
import { CrmPage } from "@/components/crm/crm-page";
import { CrmScopeContextProvider } from "@/components/crm/scope-context";
import { CrmExecutiveDashboard } from "@/components/crm/crm-executive-dashboard";
import { CrmCommercialHome } from "@/components/crm/crm-commercial-home";
import { CrmGroupExecutiveDashboard } from "@/components/crm/crm-group-executive-dashboard";
import { CrmGroupToday } from "@/components/crm/crm-group-today";
import { CrmGroupInteractions } from "@/components/crm/crm-group-interactions";
import { LeadsPage } from "@/components/leads/leads-page";
import { ProductsPage } from "@/components/products/products-page";
import { EMPRESAS } from "@/components/portal-grupo/portal-data";
import type { CrmScopeContext } from "@/lib/crm/scope";
import { scopedRows } from "@/services/crm-scope.client";

type PipelineBoundaryProps = { children: ReactNode; onReturn: () => void };
type PipelineBoundaryState = { error: Error | null; resetKey: number };

class PipelineErrorBoundary extends Component<PipelineBoundaryProps, PipelineBoundaryState> {
  state: PipelineBoundaryState = { error: null, resetKey: 0 };

  static getDerivedStateFromError(error: unknown): Partial<PipelineBoundaryState> {
    return { error: error instanceof Error ? error : new Error("Erro inesperado no pipeline.") };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Falha ao renderizar Pipeline e tarefas", error, info);
  }

  private retry = () => this.setState((state) => ({ error: null, resetKey: state.resetKey + 1 }));

  render() {
    if (this.state.error) {
      return (
        <section className="rounded-xl border border-rose-200 bg-rose-50 p-5" role="alert">
          <h2 className="font-semibold text-rose-900">Não foi possível abrir Pipeline e tarefas.</h2>
          <p className="mt-1 text-sm text-rose-800">O restante do CRM continua disponível. Tente abrir o painel novamente ou volte para a fila comercial.</p>
          <details className="mt-3 text-xs text-rose-800"><summary className="cursor-pointer font-semibold">Detalhes técnicos</summary><pre className="mt-2 overflow-x-auto whitespace-pre-wrap">{this.state.error.name}: {this.state.error.message}</pre></details>
          <div className="mt-4 flex flex-wrap gap-2">
            <button className="rounded-lg bg-[var(--navy)] px-3 py-2 text-xs font-semibold text-white" onClick={this.retry} type="button">Tentar novamente</button>
            <button className="rounded-lg border border-rose-300 bg-white px-3 py-2 text-xs font-semibold text-rose-900" onClick={this.props.onReturn} type="button">Voltar para Comercial hoje</button>
          </div>
        </section>
      );
    }
    return <div key={this.state.resetKey}>{this.props.children}</div>;
  }
}

function BranchInteractions({ scope }: { scope: string }) {
  const [result, setResult] = useState<{ data: Record<string, unknown>[]; error: { message: string } | null } | null>(null);
  useEffect(() => {
    let active = true;
    void scopedRows<Record<string, unknown>>(scope, "interactions").then((value) => { if (active) setResult(value); });
    return () => { active = false; };
  }, [scope]);
  if (!result) return <p>Carregando interações…</p>;
  if (result.error) return <p role="alert">{result.error.message}</p>;
  return (
    <section className="space-y-3">
      <h2 className="text-xl font-semibold">Interações</h2>
      {result.data.length ? result.data.map((row) => (
        <article className="rounded-xl border border-[var(--crm-border)] bg-[var(--crm-surface)] p-4" key={String(row.interacao_id)}>
          <p className="text-[var(--brand-text)]">{String(row.resumo ?? "")}</p>
          <p className="text-sm text-[var(--crm-muted)]">{String(row.nome_cliente ?? "")} · {String(row.canal ?? "")}</p>
        </article>
      )) : <p className="text-sm text-[var(--crm-muted)]">Nenhuma interação neste escopo.</p>}
    </section>
  );
}

const groupTabs = [["today", "Comercial hoje"], ["dashboard", "Dashboard"], ["interactions", "Interações"]] as const;
const branchTabs = [["today", "Comercial hoje"], ["dashboard", "Dashboard"], ["pipeline", "Pipeline e tarefas"], ["clients", "Clientes"], ["products", "Produtos"], ["leads", "Leads"], ["interactions", "Interações"]] as const;

export function CrmWorkspace({ context }: { context: CrmScopeContext }) {
  const [tab, setTab] = useState<string>("today");
  const [visitedTabs, setVisitedTabs] = useState<Set<string>>(() => new Set(["today"]));
  const company = EMPRESAS.find((item) => item.slug === context.scope);
  const tabs = context.general ? groupTabs : branchTabs;

  const prefetchTab = (id: string) => {
    if (context.general) {
      if (id === "interactions") void scopedRows(context.scope, "threads");
      return;
    }
    const kinds = id === "today" ? ["pipeline", "opportunities", "tasks", "leads", "products"]
      : id === "pipeline" ? ["pipeline", "opportunities", "tasks"]
        : id === "clients" ? ["clients", "birthdays"]
          : id === "leads" ? ["leads", "products"]
            : id === "products" ? ["products"]
              : id === "interactions" ? ["interactions"] : [];
    for (const kind of kinds) void scopedRows(context.scope, kind as Parameters<typeof scopedRows>[1]);
  };

  useEffect(() => {
    const syncFromHistory = () => {
      const hash = window.location.hash.slice(1);
      const selected = tabs.find(([id]) => id === hash)?.[0] ?? tabs[0][0];
      setTab(selected);
      setVisitedTabs((current) => current.has(selected) ? current : new Set(current).add(selected));
    };

    syncFromHistory();
    window.addEventListener("popstate", syncFromHistory);
    return () => window.removeEventListener("popstate", syncFromHistory);
  }, [context.scope, context.general, tabs]);

  const visit = (id: string) => {
    setTab(id);
    setVisitedTabs((current) => current.has(id) ? current : new Set(current).add(id));
    const nextHash = id === "today" ? "" : `#${id}`;
    if (window.location.hash !== nextHash) {
      window.history.pushState({ crmTab: id }, "", `${window.location.pathname}${window.location.search}${nextHash}`);
    }
  };

  const renderTabContent = (id: string): ReactNode => {
    if (!visitedTabs.has(id)) return null;
    if (id === "today") {
      return context.general
        ? <CrmGroupToday onOpenDashboard={() => visit("dashboard")} />
        : <CrmCommercialHome context={context} onOpenPipeline={() => visit("pipeline")} />;
    }
    if (id === "dashboard") {
      return context.general
        ? <CrmGroupExecutiveDashboard />
        : <CrmExecutiveDashboard context={context} />;
    }
    if (id === "interactions") {
      return context.general
        ? <CrmGroupInteractions />
        : <BranchInteractions scope={context.scope} />;
    }
    if (context.general) return null;
    if (id === "pipeline") {
      return (
        <PipelineErrorBoundary onReturn={() => visit("today")}>
          <CrmPage />
        </PipelineErrorBoundary>
      );
    }
    if (id === "clients") return <ClientsPage />;
    if (id === "products") return <ProductsPage />;
    if (id === "leads") return <LeadsPage />;
    return null;
  };

  return (
    <CrmScopeContextProvider value={{ scope: context.scope, can_write: context.can_write, can_delete: context.can_delete }}>
      <div className="space-y-6">
        <header className="border-l-4 py-1 pl-4 sm:pl-5" style={{ borderLeftColor: company?.tema.accent ?? "#C9A45C" }}>
          <h1 className="font-serif text-2xl font-semibold text-[var(--brand-text)] sm:text-3xl">{context.general ? "CRM Geral" : `CRM — ${context.nome}`}</h1>
          <p className="mt-1 max-w-3xl text-sm leading-6 text-[var(--crm-muted)]">{context.general ? "Visão executiva do comercial do grupo. Abra uma filial para operar seus clientes, produtos e oportunidades." : "Registros e indicadores exclusivos desta empresa."}</p>
          {!context.can_write ? <p className="mt-1 text-sm text-[var(--crm-muted)]">Acesso somente para leitura.</p> : null}
        </header>

        {!context.mapped ? (
          <section className="rounded-2xl border border-amber-300 bg-amber-50 p-6 text-amber-950" role="status">
            <h2 className="font-semibold">CRM pendente de conciliação</h2><p className="mt-1 text-sm">O vínculo desta empresa com o catálogo Comercial precisa ser validado antes de liberar registros e operações.</p>
          </section>
        ) : <>
          <nav aria-label={context.general ? "CRM Geral" : "Áreas do CRM da filial"} className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap" role="tablist">
            {tabs.map(([id, label]) => (
              <button
                aria-controls={`crm-panel-${id}`}
                aria-selected={tab === id}
                className={`w-full min-h-11 rounded-lg border px-3 py-2 text-center text-sm font-semibold transition sm:w-auto sm:whitespace-nowrap sm:px-4 ${tab === id ? "border-[var(--brand-accent)] bg-[var(--brand-accent)] text-[var(--brand-on-accent)] shadow-sm" : "border-[var(--crm-border)] bg-[var(--crm-surface)] text-[var(--brand-text)] hover:border-[var(--brand-accent)]"}`}
                id={`crm-tab-${id}`}
                key={id}
                onKeyDown={(event) => {
                  if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
                  event.preventDefault();
                  const currentIndex = tabs.findIndex(([candidate]) => candidate === id);
                  const nextIndex =
                    (currentIndex + (event.key === "ArrowRight" ? 1 : tabs.length - 1)) %
                    tabs.length;
                  const nextId = tabs[nextIndex][0];
                  visit(nextId);
                  document.getElementById(`crm-tab-${nextId}`)?.focus();
                }}
                onPointerEnter={() => prefetchTab(id)}
                onFocus={() => prefetchTab(id)}
                onClick={() => visit(id)}
                role="tab"
                tabIndex={tab === id ? 0 : -1}
                type="button"
              >
                {label}
              </button>
            ))}
          </nav>

          <div key={context.scope}>
            {tabs.map(([id]) => (
              <div
                aria-labelledby={`crm-tab-${id}`}
                hidden={tab !== id}
                id={`crm-panel-${id}`}
                key={id}
                role="tabpanel"
                tabIndex={0}
              >
                {renderTabContent(id)}
              </div>
            ))}
          </div>
        </>}
      </div>
    </CrmScopeContextProvider>
  );
}
