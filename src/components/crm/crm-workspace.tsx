"use client";

import { useEffect, useState } from "react";

import { ClientsPage } from "@/components/clients/clients-page";
import { CrmPage } from "@/components/crm/crm-page";
import { CrmScopeContextProvider } from "@/components/crm/scope-context";
import { CrmExecutiveDashboard } from "@/components/crm/crm-executive-dashboard";
import { CrmCommercialHome } from "@/components/crm/crm-commercial-home";
import { LeadsPage } from "@/components/leads/leads-page";
import { ProductsPage } from "@/components/products/products-page";
import { EMPRESAS } from "@/components/portal-grupo/portal-data";
import type { CrmScopeContext } from "@/lib/crm/scope";
import { scopedRows } from "@/services/crm-scope.client";

function Interactions({ scope }: { scope: string }) {
  const [result, setResult] = useState<{
    data: Record<string, unknown>[];
    error: { message: string } | null;
  } | null>(null);

  useEffect(() => {
    let active = true;
    void scopedRows<Record<string, unknown>>(scope, "interactions").then(
      (value) => {
        if (active) setResult(value);
      },
    );
    return () => {
      active = false;
    };
  }, [scope]);

  if (!result) return <p>Carregando interações…</p>;
  if (result.error) return <p role="alert">{result.error.message}</p>;

  return (
    <section className="space-y-3">
      <h2 className="text-xl font-semibold">Interações</h2>
      {result.data.length ? (
        result.data.map((row) => (
          <article
            className="rounded-xl border bg-white p-4"
            key={String(row.interacao_id)}
          >
            <p>{String(row.resumo ?? "")}</p>
            <p className="text-sm text-slate-500">
              {String(row.nome_cliente ?? "")} · {String(row.canal ?? "")}
            </p>
          </article>
        ))
      ) : (
        <p>Nenhuma interação neste escopo.</p>
      )}
    </section>
  );
}

const tabs = [
  ["today", "Comercial hoje"],
  ["dashboard", "Dashboard"],
  ["pipeline", "Pipeline e tarefas"],
  ["clients", "Clientes"],
  ["products", "Produtos"],
  ["leads", "Leads"],
  ["interactions", "Interações"],
] as const;

export function CrmWorkspace({
  context,
}: {
  context: CrmScopeContext;
}) {
  const [tab, setTab] = useState<string>("today");
  const [visitedTabs, setVisitedTabs] = useState<Set<string>>(
    () => new Set(["today"]),
  );
  const company = EMPRESAS.find((item) => item.slug === context.scope);
  const prefetchTab = (id: string) => {
    const kinds = id === "today" ? ["pipeline", "opportunities", "tasks", "leads", "products"]
      : id === "pipeline" ? ["pipeline", "opportunities", "tasks"]
      : id === "clients" ? ["clients", "birthdays"]
        : id === "leads" ? ["leads", "products"]
          : id === "products" ? ["products"]
            : id === "interactions" ? ["interactions"] : [];
    for (const kind of kinds) void scopedRows(context.scope, kind as Parameters<typeof scopedRows>[1]);
  };

  return (
    <CrmScopeContextProvider value={{ scope: context.scope, can_write: context.can_write, can_delete: context.can_delete }}>
      <div className="space-y-6">
        <header
          className="rounded-2xl border bg-white p-5 sm:p-6"
          style={{
            borderTop: "4px solid " + (company?.tema.accent ?? "#C9A45C"),
          }}
        >
          <h1 className="font-serif text-2xl font-semibold text-[var(--navy)] sm:text-3xl">
            {context.general ? "CRM Geral" : "CRM — " + context.nome}
          </h1>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-500">
            {context.general
              ? "Consolidação das empresas autorizadas. Registros sem vínculo validado permanecem pendentes de classificação."
              : "Registros e indicadores exclusivos desta empresa."}
          </p>
          {!context.can_write ? (
            <p className="mt-2 text-sm">Acesso somente para leitura.</p>
          ) : null}
        </header>

        {!context.mapped ? (
          <section
            className="rounded-2xl border border-amber-200 bg-amber-50 p-6"
            role="status"
          >
            <h2 className="font-semibold">CRM pendente de conciliação</h2>
            <p className="mt-1 text-sm">
              O vínculo desta empresa com o catálogo Comercial precisa ser
              validado antes de liberar registros e operações.
            </p>
          </section>
        ) : (
          <>
            <nav
              aria-label="Áreas do CRM"
              className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap"
            >
              {tabs.map(([id, label]) => (
                <button
                  aria-pressed={tab === id}
                  className={
                    "w-full rounded-xl border px-3 py-2 text-center text-sm font-semibold transition sm:w-auto sm:whitespace-nowrap sm:px-4 " +
                    (tab === id
                      ? "border-[var(--gold)] bg-[var(--navy)] text-white"
                      : "border-slate-200 bg-white text-slate-600 hover:border-[var(--gold)]")
                  }
                  key={id}
                  onPointerEnter={() => prefetchTab(id)}
                  onFocus={() => prefetchTab(id)}
                  onClick={() => {
                    setTab(id);
                    setVisitedTabs((current) =>
                      current.has(id) ? current : new Set(current).add(id),
                    );
                  }}
                  type="button"
                >
                  {label}
                </button>
              ))}
            </nav>

            <div key={context.scope}>
              {visitedTabs.has("today") ? (
                <div hidden={tab !== "today"}><CrmCommercialHome context={context} onOpenPipeline={() => {
                  setTab("pipeline");
                  setVisitedTabs((current) => current.has("pipeline") ? current : new Set(current).add("pipeline"));
                }} /></div>
              ) : null}
              {visitedTabs.has("pipeline") ? (
                <div hidden={tab !== "pipeline"}><CrmPage /></div>
              ) : null}
              {visitedTabs.has("dashboard") ? (
                <div hidden={tab !== "dashboard"}><CrmExecutiveDashboard context={context} /></div>
              ) : null}
              {visitedTabs.has("clients") ? (
                <div hidden={tab !== "clients"}><ClientsPage /></div>
              ) : null}
              {visitedTabs.has("products") ? (
                <div hidden={tab !== "products"}><ProductsPage /></div>
              ) : null}
              {visitedTabs.has("leads") ? (
                <div hidden={tab !== "leads"}><LeadsPage /></div>
              ) : null}
              {visitedTabs.has("interactions") ? (
                <div hidden={tab !== "interactions"}><Interactions scope={context.scope} /></div>
              ) : null}
            </div>
          </>
        )}
      </div>
    </CrmScopeContextProvider>
  );
}
