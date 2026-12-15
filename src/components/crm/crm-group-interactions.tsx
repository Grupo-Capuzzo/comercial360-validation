"use client";

import { useEffect, useMemo, useState } from "react";
import { scopedRows } from "@/services/crm-scope.client";
import type { CrmGroupThreadsData } from "@/types/crm-group-executive";

const dateTime = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" });

export function CrmGroupInteractions() {
  const [data, setData] = useState<CrmGroupThreadsData | null>(null);
  const [error, setError] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [search, setSearch] = useState("");

  useEffect(() => {
    let active = true;
    void scopedRows<CrmGroupThreadsData>("geral", "threads").then((result) => {
      if (!active) return;
      setError(Boolean(result.error));
      const value = result.data[0] ?? null;
      setData(value);
      setSelectedId((current) => current && value?.threads.some((thread) => thread.conversation_id === current)
        ? current : value?.threads[0]?.conversation_id ?? null);
    });
    return () => { active = false; };
  }, []);

  const threads = data?.threads ?? [];
  const filtered = useMemo(() => {
    const term = search.trim().toLocaleLowerCase("pt-BR");
    if (!term) return threads;
    return threads.filter((thread) => [thread.client_name, thread.channel, thread.provider, ...thread.branches, ...thread.messages.map((message) => message.text)]
      .some((value) => value.toLocaleLowerCase("pt-BR").includes(term)));
  }, [search, threads]);
  const selected = filtered.find((thread) => thread.conversation_id === selectedId) ?? filtered[0] ?? null;

  if (error) return <section className="rounded-2xl border border-amber-400/50 bg-amber-400/10 p-5" role="alert"><h2 className="font-semibold text-[var(--brand-text)]">Não foi possível carregar as conversas do grupo.</h2><p className="mt-1 text-sm text-[var(--crm-muted)]">Tente novamente abrindo a aba novamente.</p></section>;
  if (!data) return <section className="rounded-2xl border border-[var(--crm-border)] bg-[var(--crm-surface)] p-8 text-center text-sm text-[var(--crm-muted)]">Carregando atendimentos…</section>;

  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div><p className="text-xs font-semibold uppercase tracking-[0.16em] text-[var(--brand-accent)]">Atendimentos do grupo</p><h2 className="mt-1 text-2xl font-semibold text-[var(--brand-text)]">Interações e WhatsApp</h2><p className="mt-1 text-sm text-[var(--crm-muted)]">Histórico somente para consulta, agrupado por conversa e filial.</p></div>
        <label className="grid gap-1 text-xs font-medium text-[var(--crm-muted)]">Buscar cliente ou mensagem<input className="min-h-10 min-w-[min(20rem,80vw)] rounded-lg border border-[var(--crm-border)] bg-[var(--crm-surface)] px-3 text-sm text-[var(--brand-text)]" onChange={(event) => setSearch(event.target.value)} placeholder="Nome, filial ou palavra…" value={search} /></label>
      </header>

      {threads.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[var(--crm-border)] bg-[var(--crm-surface)] p-8 text-center">
          <h3 className="font-semibold text-[var(--brand-text)]">O histórico da Cazu ainda não está chegando ao Portal.</h3>
          <p className="mx-auto mt-2 max-w-2xl text-sm leading-6 text-[var(--crm-muted)]">A base ainda não contém conversas ou mensagens para exibir. Quando o serviço da Cazu enviar cada mensagem para a função de integração do Portal, o atendimento aparecerá aqui com cliente, autoria, horário e filial.</p>
        </div>
      ) : (
        <div className="grid min-h-[38rem] overflow-hidden rounded-2xl border border-[var(--crm-border)] bg-[var(--crm-surface)] lg:grid-cols-[minmax(16rem,0.36fr)_minmax(0,1fr)]">
          <aside aria-label="Conversas" className="border-b border-[var(--crm-border)] lg:border-b-0 lg:border-r">
            <div className="border-b border-[var(--crm-border)] px-4 py-3"><p className="text-sm font-semibold text-[var(--brand-text)]">Conversas <span className="ml-1 rounded-full bg-[var(--brand-bg)] px-2 py-0.5 text-xs text-[var(--crm-muted)]">{filtered.length}</span></p></div>
            <div className="max-h-[33rem] overflow-y-auto">
              {filtered.length ? filtered.map((thread) => {
                const last = thread.messages.at(-1);
                return <button aria-current={selected?.conversation_id === thread.conversation_id ? "true" : undefined} className={`block w-full border-b border-[var(--crm-border)] px-4 py-3 text-left transition hover:bg-[var(--brand-bg)] ${selected?.conversation_id === thread.conversation_id ? "bg-[var(--brand-bg)]" : ""}`} key={thread.conversation_id} onClick={() => setSelectedId(thread.conversation_id)} type="button">
                  <span className="flex items-center justify-between gap-2"><span className="truncate text-sm font-semibold text-[var(--brand-text)]">{thread.client_name}</span><span className="shrink-0 text-[10px] text-[var(--crm-muted)]">{dateTime.format(new Date(thread.last_at))}</span></span>
                  <span className="mt-1 block truncate text-xs text-[var(--crm-muted)]">{last ? `${last.author_name}: ${last.text || "[anexo]"}` : "Nenhuma mensagem registrada"}</span>
                  <span className="mt-2 flex flex-wrap gap-1">{thread.branches.map((branch) => <span className="rounded-full bg-[var(--brand-bg)] px-2 py-0.5 text-[10px] text-[var(--crm-muted)]" key={branch}>{branch}</span>)}{thread.cazu_paused ? <span className="rounded-full bg-amber-400/15 px-2 py-0.5 text-[10px] font-semibold text-amber-700">Cazu pausada</span> : null}</span>
                </button>;
              }) : <p className="p-5 text-sm text-[var(--crm-muted)]">Nenhuma conversa corresponde à busca.</p>}
            </div>
          </aside>
          <div className="flex min-h-[33rem] min-w-0 flex-col">
            {selected ? <>
              <header className="border-b border-[var(--crm-border)] p-4 sm:p-5"><div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="font-semibold text-[var(--brand-text)]">{selected.client_name}</h3><p className="mt-1 text-xs text-[var(--crm-muted)]">{selected.channel} · {selected.provider} · iniciado {dateTime.format(new Date(selected.started_at))}</p><div className="mt-2 flex flex-wrap gap-1">{selected.branches.map((branch) => <span className="rounded-full border border-[var(--crm-border)] px-2 py-0.5 text-[10px] text-[var(--crm-muted)]" key={branch}>{branch}</span>)}</div></div>{selected.cazu_paused ? <span className="rounded-full bg-amber-400/15 px-3 py-1 text-xs font-semibold text-amber-700">Cazu pausada{selected.paused_by ? ` por ${selected.paused_by}` : ""}</span> : null}</div></header>
              <div aria-label="Histórico da conversa" className="flex-1 space-y-3 overflow-y-auto bg-[var(--brand-bg)] p-4 sm:p-5" role="log">
                {selected.messages.length ? selected.messages.map((message) => <article className={`max-w-[min(90%,42rem)] rounded-2xl border p-3 ${message.author_type === "agente" || message.author_type === "usuario" ? "ml-auto border-[var(--brand-accent)]/30 bg-[var(--brand-accent)]/10" : "border-[var(--crm-border)] bg-[var(--crm-surface)]"}`} key={message.message_id}>
                  <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1"><p className="text-xs font-semibold text-[var(--brand-text)]">{message.author_name}</p><time className="text-[10px] text-[var(--crm-muted)]">{dateTime.format(new Date(message.occurred_at))}</time></div>
                  <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-6 text-[var(--brand-text)]">{message.text || `[${message.kind}]`}</p>
                  {message.attachment_name ? <p className="mt-2 text-xs text-[var(--crm-muted)]">Anexo: {message.attachment_name}{message.attachment_type ? ` · ${message.attachment_type}` : ""}</p> : null}
                </article>) : <p className="m-auto py-8 text-center text-sm text-[var(--crm-muted)]">Esta conversa não tem mensagens sincronizadas.</p>}
              </div>
              <footer className="border-t border-[var(--crm-border)] px-4 py-3 text-xs text-[var(--crm-muted)]">Somente leitura · nenhuma mensagem é enviada pelo Portal nesta tela.</footer>
            </> : <div className="m-auto p-8 text-center text-sm text-[var(--crm-muted)]">Selecione uma conversa para ver o histórico.</div>}
          </div>
        </div>
      )}

      {data.recent_interactions.length ? <section className="rounded-2xl border border-[var(--crm-border)] bg-[var(--crm-surface)] p-4"><h3 className="font-semibold text-[var(--brand-text)]">Outros registros recentes</h3><div className="mt-3 space-y-2">{data.recent_interactions.map((interaction) => <article className="rounded-xl border border-[var(--crm-border)] p-3" key={interaction.interaction_id}><div className="flex flex-wrap justify-between gap-2"><p className="text-sm font-semibold text-[var(--brand-text)]">{interaction.client_name} · {interaction.author_name}</p><time className="text-xs text-[var(--crm-muted)]">{dateTime.format(new Date(interaction.occurred_at))}</time></div><p className="mt-1 text-sm text-[var(--brand-text)]">{interaction.summary}</p></article>)}</div></section> : null}
    </section>
  );
}
