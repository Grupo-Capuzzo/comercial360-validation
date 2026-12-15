"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { loadCrmGroupExecutive } from "@/services/crm-group-executive.service";
import type { CrmGroupExecutiveData } from "@/types/crm-group-executive";

const count = new Intl.NumberFormat("pt-BR");

function todayKey() {
  const value = new Date();
  return `${value.getFullYear()}-${String(value.getMonth()+1).padStart(2,"0")}-${String(value.getDate()).padStart(2,"0")}`;
}

export function CrmGroupToday({ onOpenDashboard }: { onOpenDashboard: () => void }) {
  const [data, setData] = useState<CrmGroupExecutiveData | null>(null);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let active = true;
    void loadCrmGroupExecutive(todayKey(), todayKey(), []).then((result) => {
      if (!active) return;
      setData(result.data);
      setError(Boolean(result.error));
    });
    return () => { active = false; };
  }, [retry]);

  if (error) return <section className="rounded-2xl border border-amber-400/50 bg-amber-400/10 p-5"><p className="font-semibold text-[var(--brand-text)]">Não foi possível carregar as prioridades de hoje.</p><button className="mt-3 rounded-lg border border-[var(--brand-accent)] px-3 py-2 text-sm font-semibold text-[var(--brand-text)]" onClick={() => setRetry((value) => value + 1)} type="button">Tentar novamente</button></section>;
  if (!data) return <section className="rounded-2xl border border-[var(--crm-border)] bg-[var(--crm-surface)] p-8 text-center text-sm text-[var(--crm-muted)]">Carregando prioridades do grupo…</section>;

  const overdue = data.urgent_tasks.filter((task) => task.overdue);
  const dueSoon = data.urgent_tasks.filter((task) => !task.overdue);
  const newLeads = data.branches.reduce((sum, branch) => sum + branch.leads_new_without_opportunity, 0);
  const pendingNotifications = Object.values(data.notifications.pending_by_channel).reduce((sum, value) => sum + value, 0);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3"><div><p className="text-xs font-semibold uppercase tracking-[0.16em] text-[var(--brand-accent)]">Fila executiva</p><h2 className="mt-1 text-2xl font-semibold text-[var(--brand-text)]">Comercial hoje</h2><p className="mt-1 text-sm text-[var(--crm-muted)]">Alertas para priorizar o atendimento e proteger o SLA do grupo.</p></div><button className="rounded-lg border border-[var(--brand-accent)] px-3 py-2 text-sm font-semibold text-[var(--brand-text)]" onClick={onOpenDashboard} type="button">Abrir dashboard</button></div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <article className={`rounded-2xl border p-4 ${overdue.length ? "border-rose-400/60 bg-rose-500/10" : "border-[var(--crm-border)] bg-[var(--crm-surface)]"}`}><p className="text-xs text-[var(--crm-muted)]">Tarefas atrasadas</p><p className={`mt-2 text-3xl font-semibold ${overdue.length ? "text-rose-500" : "text-[var(--brand-text)]"}`}>{count.format(overdue.length)}</p><p className="mt-1 text-xs text-[var(--crm-muted)]">Em oportunidades ainda abertas.</p></article>
        <article className={`rounded-2xl border p-4 ${dueSoon.length ? "border-amber-400/60 bg-amber-400/10" : "border-[var(--crm-border)] bg-[var(--crm-surface)]"}`}><p className="text-xs text-[var(--crm-muted)]">Prazo na próxima hora</p><p className="mt-2 text-3xl font-semibold text-[var(--brand-text)]">{count.format(dueSoon.length)}</p><p className="mt-1 text-xs text-[var(--crm-muted)]">Prioridades para os especialistas.</p></article>
        <article className={`rounded-2xl border p-4 ${newLeads ? "border-amber-400/60 bg-amber-400/10" : "border-[var(--crm-border)] bg-[var(--crm-surface)]"}`}><p className="text-xs text-[var(--crm-muted)]">Leads sem oportunidade</p><p className="mt-2 text-3xl font-semibold text-[var(--brand-text)]">{count.format(newLeads)}</p><p className="mt-1 text-xs text-[var(--crm-muted)]">Recebidos hoje e sem entrada no funil.</p></article>
        <article className={`rounded-2xl border p-4 ${pendingNotifications ? "border-amber-400/60 bg-amber-400/10" : "border-[var(--crm-border)] bg-[var(--crm-surface)]"}`}><p className="text-xs text-[var(--crm-muted)]">Notificações pendentes</p><p className="mt-2 text-3xl font-semibold text-[var(--brand-text)]">{count.format(pendingNotifications)}</p><p className="mt-1 text-xs text-[var(--crm-muted)]">Na fila dos canais do Portal.</p></article>
      </div>

      <section className="rounded-2xl border border-[var(--crm-border)] bg-[var(--crm-surface)] p-4 sm:p-5">
        <div className="mb-4"><h3 className="text-lg font-semibold text-[var(--brand-text)]">Atenção prioritária</h3><p className="text-sm text-[var(--crm-muted)]">Tarefas ligadas a oportunidades abertas; o Portal deixa o acompanhamento com a filial.</p></div>
        {data.urgent_tasks.length ? <div className="space-y-2">{data.urgent_tasks.map((task) => <article className={`flex flex-col gap-3 rounded-xl border p-3 sm:flex-row sm:items-center sm:justify-between ${task.overdue ? "border-rose-400/50 bg-rose-500/10" : "border-[var(--crm-border)] bg-[var(--brand-bg)]"}`} key={task.task_id}><div className="min-w-0"><p className={`text-xs font-semibold uppercase tracking-wide ${task.overdue ? "text-rose-500" : "text-amber-600"}`}>{task.overdue ? "Atrasada" : "Prazo próximo"} · {task.branch_name}</p><p className="mt-1 truncate font-semibold text-[var(--brand-text)]">{task.title} — {task.customer_name}</p><p className="mt-1 text-xs text-[var(--crm-muted)]">{task.product_name} · {task.responsible_name ?? "Sem responsável"} · até {new Date(task.due_at).toLocaleString("pt-BR")}</p></div><Link className="shrink-0 rounded-lg border border-[var(--crm-border)] px-3 py-2 text-center text-xs font-semibold text-[var(--brand-text)] hover:border-[var(--brand-accent)]" href={`/comercial/${task.branch_scope}`}>Abrir filial</Link></article>)}</div> : <div className="rounded-xl border border-dashed border-[var(--crm-border)] p-6 text-center"><p className="font-medium text-[var(--brand-text)]">Nenhuma tarefa urgente agora.</p><p className="mt-1 text-sm text-[var(--crm-muted)]">O sistema acompanha os prazos e atualiza esta fila quando você abre a tela.</p></div>}
      </section>

      <section className="grid gap-3 lg:grid-cols-2">
        {data.branches.map((branch) => <Link className="rounded-2xl border border-[var(--crm-border)] bg-[var(--crm-surface)] p-4 hover:border-[var(--brand-accent)]" href={`/comercial/${branch.scope}`} key={branch.scope}><div className="flex items-center justify-between gap-3"><span className="font-semibold text-[var(--brand-text)]">{branch.name}</span><span className="text-xs font-semibold text-[var(--brand-accent)]">Abrir CRM →</span></div><div className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4"><span className="rounded-lg bg-[var(--brand-bg)] p-2 text-[var(--crm-muted)]">Leads novos sem funil <b className="block text-base text-[var(--brand-text)]">{count.format(branch.leads_new_without_opportunity)}</b></span><span className="rounded-lg bg-[var(--brand-bg)] p-2 text-[var(--crm-muted)]">Abertas no funil <b className="block text-base text-[var(--brand-text)]">{count.format(branch.open_opportunities)}</b></span><span className="rounded-lg bg-[var(--brand-bg)] p-2 text-[var(--crm-muted)]">Vencidas <b className={`block text-base ${branch.urgent_overdue ? "text-rose-500" : "text-[var(--brand-text)]"}`}>{count.format(branch.urgent_overdue)}</b></span><span className="rounded-lg bg-[var(--brand-bg)] p-2 text-[var(--crm-muted)]">Na próxima hora <b className="block text-base text-[var(--brand-text)]">{count.format(branch.urgent_due_soon)}</b></span></div></Link>)}
      </section>
    </div>
  );
}
