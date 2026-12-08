"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";

import type { CrmScopeContext } from "@/lib/crm/scope";
import { completeCrmTask, createCrmTask, loadCrm } from "@/services/crm.service";
import { createLead, loadLeads, sendLeadToCrm } from "@/services/leads.service";
import { loadProducts } from "@/services/products.service";
import type { CrmLoadResult } from "@/services/crm.service";
import type { LeadCentralRow, ProductSummaryRow } from "@/types/database";

type HomeData = Extract<CrmLoadResult, { ok: true }>["data"];

const panel = "rounded-2xl border border-slate-200 bg-white p-5";
const button = "rounded-xl bg-[var(--navy)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50";

function withinMinutes(date: string | null, minutes: number, now: number) {
  if (!date) return false;
  const timestamp = new Date(date).getTime();
  return Number.isFinite(timestamp) && timestamp > now && timestamp <= now + minutes * 60_000;
}

function opportunityId(lead: LeadCentralRow) {
  const details = lead.detalhes;
  if (!details || typeof details !== "object" || Array.isArray(details)) return null;
  const value = (details as Record<string, unknown>).crm_oportunidade_id;
  return typeof value === "string" ? value : null;
}

export function CrmCommercialHome({ context, onOpenPipeline }: { context: CrmScopeContext; onOpenPipeline: () => void }) {
  const [leads, setLeads] = useState<LeadCentralRow[]>([]);
  const [products, setProducts] = useState<ProductSummaryRow[]>([]);
  const [crm, setCrm] = useState<HomeData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sendingLeadId, setSendingLeadId] = useState<string | null>(null);
  const [showAllIncoming, setShowAllIncoming] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());

  const refresh = useCallback(async () => {
    const [leadResult, productResult, crmResult] = await Promise.all([
      loadLeads(context.scope), loadProducts(context.scope), loadCrm(context.scope),
    ]);
    setLeads(leadResult.data);
    setProducts(productResult.data);
    if (!crmResult.ok) setLoadError(crmResult.error.message);
    else { setCrm(crmResult.data); setLoadError(null); }
    if (leadResult.error || productResult.error) setLoadError(leadResult.error || productResult.error);
  }, [context.scope]);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const incoming = useMemo(() => leads
    .filter((lead) => !opportunityId(lead) && lead.status.toLowerCase() === "novo")
    .sort((a, b) => new Date(b.data_entrada).getTime() - new Date(a.data_entrada).getTime()), [leads]);
  const openTasks = useMemo(() => (crm?.tasks ?? []).filter((task) => !["concluida", "concluído", "concluido", "cancelada", "cancelado"].includes(task.status.toLowerCase())), [crm]);
  const overdue = openTasks.filter((task) => task.prazo_em && new Date(task.prazo_em).getTime() < now);
  const dueSoon = openTasks.filter((task) => withinMinutes(task.prazo_em, 60, now));
  const noNextAction = (crm?.opportunities ?? []).filter((item) => !["ganha", "perdida", "fechado"].includes(item.etapa_codigo.toLowerCase()) && !item.proxima_acao?.trim() && !openTasks.some((task) => task.oportunidade_id === item.oportunidade_id));

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const produtoId = String(form.get("produto_id") ?? "");
    const nome = String(form.get("nome") ?? "").trim();
    if (!produtoId || !nome) { setMessage("Informe produto e nome para cadastrar."); return; }

    setBusy(true); setMessage(null);
    try {
      const created = await createLead({ produto_id: produtoId, nome, email: String(form.get("email") ?? ""), telefone: String(form.get("telefone") ?? ""), origem: "Cadastro comercial" }, context.scope);
      if (!created.ok || !created.id) { setMessage(created.error || "Não foi possível cadastrar o lead."); return; }
      formElement.reset();

      const converted = await sendLeadToCrm(created.id, context.scope);
      if (!converted.ok || !converted.oportunidadeId) {
        setMessage(`Lead cadastrado. Falhou o envio ao funil: ${converted.error || "erro não identificado"}. Ele ficará na lista de leads para encaminhamento.`);
        await refresh(); return;
      }

      const deadline = new Date(Date.now() + 30 * 60_000).toISOString();
      const task = await createCrmTask({ oportunidadeId: converted.oportunidadeId, titulo: `Primeiro contato: ${nome}`, descricao: "Realizar o primeiro contato e registrar o resultado no CRM.", tipo: "follow_up", prioridade: "alta", prazoEm: deadline }, context.scope);
      setMessage(task.ok
        ? `${nome} entrou no funil com primeira tarefa de contato em até 30 minutos.`
        : `${nome} entrou no funil, mas a tarefa automática falhou: ${task.error || "erro não identificado"}. Crie o próximo passo no pipeline.`);
      await refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Não foi possível concluir o cadastro.");
    } finally { setBusy(false); }
  }

  async function finishTask(taskId: string) {
    setBusy(true); setMessage(null);
    try {
      const result = await completeCrmTask(taskId, context.scope);
      if (!result.ok) setMessage(result.error || "Não foi possível concluir a tarefa.");
      else await refresh();
    } finally { setBusy(false); }
  }

  async function startFollowUp(lead: LeadCentralRow) {
    setSendingLeadId(lead.lead_id);
    setMessage(null);
    try {
      const converted = await sendLeadToCrm(lead.lead_id, context.scope);
      if (!converted.ok || !converted.oportunidadeId) {
        setMessage(`Não foi possível encaminhar ${lead.nome} ao funil: ${converted.error || "erro não identificado"}.`);
        return;
      }

      const existingTask = (crm?.tasks ?? []).find((task) =>
        task.oportunidade_id === converted.oportunidadeId
        && !["concluida", "concluído", "concluido", "cancelada", "cancelado"].includes(task.status.toLowerCase()),
      );
      if (existingTask) {
        setMessage(`${lead.nome} já está no funil e tem uma tarefa de follow-up aberta.`);
        await refresh();
        return;
      }

      const deadline = new Date(new Date(lead.data_entrada).getTime() + 30 * 60_000).toISOString();
      const task = await createCrmTask({
        oportunidadeId: converted.oportunidadeId,
        titulo: `Primeiro contato: ${lead.nome}`,
        descricao: "Realizar o primeiro contato e registrar o resultado no CRM.",
        tipo: "follow_up",
        prioridade: "alta",
        prazoEm: deadline,
      }, context.scope);
      setMessage(task.ok
        ? `${lead.nome} entrou no funil. A tarefa de primeiro contato foi atribuída ao seu usuário e vence 30 minutos após o cadastro${new Date(deadline).getTime() < Date.now() ? " (atrasada)" : ""}.`
        : `${lead.nome} entrou no funil, mas a tarefa não foi criada: ${task.error || "erro não identificado"}.`);
      await refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Não foi possível iniciar o follow-up.");
    } finally {
      setSendingLeadId(null);
    }
  }

  return <div className="space-y-5">
    <header className={panel}>
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <div><h2 className="text-xl font-semibold text-[var(--navy)]">Comercial hoje</h2><p className="mt-1 text-sm text-slate-600">Uma fila curta para priorizar contatos, avançar oportunidades e não perder prazos.</p></div>
        <button className={button} onClick={onOpenPipeline} type="button">Abrir pipeline</button>
      </div>
      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Summary label="Leads novos sem oportunidade" value={incoming.length} />
        <Summary label="Tarefas atrasadas" value={overdue.length} warn={overdue.length > 0} />
        <Summary label="Prazos na próxima hora" value={dueSoon.length} />
        <Summary label="Oportunidades sem próximo passo" value={noNextAction.length} warn={noNextAction.length > 0} />
      </div>
      <p className="mt-3 text-xs text-slate-500">Meta inicial: primeiro contato em até 30 minutos corridos após o cadastro. O prazo já vencido aparece como atrasado; avisos externos e horário comercial podem ser configurados depois.</p>
    </header>

    {loadError ? <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900" role="alert">Não foi possível carregar todos os dados do comercial: {loadError}</p> : null}
    {message ? <p className="rounded-xl bg-sky-50 p-3 text-sm text-sky-900" role="status">{message}</p> : null}

    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.35fr)_minmax(300px,0.85fr)]">
      <section className={panel}>
        <div className="flex items-center justify-between gap-2"><h3 className="text-lg font-semibold">O que precisa de atenção</h3><span className="text-xs text-slate-500">Atualizado ao abrir a tela</span></div>
        <div className="mt-4 space-y-3">
          {overdue.slice(0, 5).map((task) => <article className="rounded-xl border border-red-200 bg-red-50 p-3" key={task.tarefa_id}><p className="font-medium">Atrasada · {task.titulo}</p><p className="text-sm text-slate-600">{task.nome_cliente || "Oportunidade"}{task.responsavel_nome ? ` · ${task.responsavel_nome}` : ""}</p>{context.can_write ? <button className="mt-2 text-sm font-semibold text-red-800 underline" disabled={busy} onClick={() => void finishTask(task.tarefa_id)} type="button">Marcar concluída</button> : null}</article>)}
          {incoming.slice(0, showAllIncoming ? incoming.length : 5).map((lead) => <article className="rounded-xl border border-amber-200 bg-amber-50 p-3" key={lead.lead_id}><p className="font-medium">Lead aguardando entrada no funil · {lead.nome}</p><p className="text-sm text-slate-600">{lead.produto_nome} · recebido {new Date(lead.data_entrada).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}</p>{context.can_write ? <button className="mt-2 rounded-lg bg-amber-900 px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50" disabled={Boolean(sendingLeadId) || busy} onClick={() => void startFollowUp(lead)} type="button">{sendingLeadId === lead.lead_id ? "Encaminhando…" : "Encaminhar e criar follow-up"}</button> : null}</article>)}
          {incoming.length > 5 ? <button className="rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm font-semibold text-amber-900 hover:bg-amber-100" onClick={() => setShowAllIncoming((value) => !value)} type="button">{showAllIncoming ? "Mostrar os 5 mais recentes" : `Ver todos os leads novos (${incoming.length})`}</button> : null}
          {noNextAction.slice(0, 5).map((item) => <article className="rounded-xl border border-slate-200 p-3" key={item.oportunidade_id}><p className="font-medium">Sem próximo passo · {item.nome_prospect || item.nome_cliente || item.titulo}</p><p className="text-sm text-slate-600">{item.produto_nome || "Produto não informado"}{item.responsavel_nome ? ` · ${item.responsavel_nome}` : ""}</p></article>)}
          {overdue.length === 0 && incoming.length === 0 && noNextAction.length === 0 ? <p className="rounded-xl bg-emerald-50 p-4 text-sm text-emerald-900">Tudo em dia. Siga acompanhando as tarefas com vencimento próximo.</p> : null}
        </div>
      </section>

      <section className={panel}>
        <h3 className="text-lg font-semibold">Cadastrar e iniciar atendimento</h3>
        <p className="mt-1 text-sm text-slate-600">Ao salvar, o lead entra no funil e recebe uma tarefa de primeiro contato com prazo inicial de 30 minutos.</p>
        {!context.can_write ? <p className="mt-4 rounded-xl bg-slate-100 p-3 text-sm">Acesso somente para leitura.</p> : <form className="mt-4 space-y-3" onSubmit={handleCreate}>
          <label className="block text-sm font-medium">Produto<select className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2" defaultValue="" name="produto_id" required><option disabled value="">Selecione</option>{products.map((product) => <option key={product.produto_id} value={product.produto_id}>{product.produto_nome}</option>)}</select></label>
          <label className="block text-sm font-medium">Nome<input autoComplete="name" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2" name="nome" required /></label>
          <label className="block text-sm font-medium">Telefone<input autoComplete="tel" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2" name="telefone" type="tel" /></label>
          <label className="block text-sm font-medium">E-mail<input autoComplete="email" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2" name="email" type="email" /></label>
          <button className={`${button} w-full`} disabled={busy || products.length === 0} type="submit">{busy ? "Salvando…" : "Cadastrar e criar atendimento"}</button>
          {products.length === 0 ? <p className="text-xs text-slate-500">Nenhum produto disponível para este escopo.</p> : null}
        </form>}
      </section>
    </div>

    <section className={panel}>
      <h3 className="text-lg font-semibold">Próximos contatos</h3>
      {openTasks.length ? <div className="mt-3 divide-y divide-slate-100">{openTasks.slice(0, 8).map((task) => <div className="flex flex-col justify-between gap-2 py-3 sm:flex-row sm:items-center" key={task.tarefa_id}><div><p className="font-medium">{task.titulo}</p><p className="text-sm text-slate-600">{task.nome_cliente || "Oportunidade"}{task.responsavel_nome ? ` · ${task.responsavel_nome}` : ""}</p></div><div className="flex items-center gap-3 text-sm"><span>{task.prazo_em ? new Date(task.prazo_em).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) : "Sem prazo"}</span>{context.can_write ? <button className="font-semibold text-[var(--navy)] underline" disabled={busy} onClick={() => void finishTask(task.tarefa_id)} type="button">Concluir</button> : null}</div></div>)}</div> : <p className="mt-2 text-sm text-slate-600">Nenhuma tarefa aberta. Use o cadastro acima ou crie uma tarefa pelo pipeline.</p>}
    </section>
  </div>;
}

function Summary({ label, value, warn = false }: { label: string; value: number; warn?: boolean }) {
  return <div className={`rounded-xl p-4 ${warn ? "bg-amber-50" : "bg-slate-50"}`}><p className="text-sm text-slate-600">{label}</p><p className={`mt-1 text-2xl font-semibold ${warn ? "text-amber-900" : "text-[var(--navy)]"}`}>{value}</p></div>;
}
