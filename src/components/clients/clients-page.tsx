"use client";
import { useCrmScope } from "@/components/crm/scope-context";

import { useEffect, useMemo, useState } from "react";

import { loadClientBirthdays, loadClientDetail, loadClients as loadClientsScoped, type ClientDetail } from "@/services/clients.service";
import type { Client360Row } from "@/types/database";
import { commercialStatus, needsRegistrationReview, statusClasses, statusLabel } from "@/lib/crm/client-status";

function formatDocument(value: string | null) {
  if (!value) return "Não informado";

  const digits = value.replace(/\D/g, "");

  if (digits.length === 11) {
    return digits.replace(
      /(\d{3})(\d{3})(\d{3})(\d{2})/,
      "$1.$2.$3-$4",
    );
  }

  if (digits.length === 14) {
    return digits.replace(
      /(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/,
      "$1.$2.$3/$4-$5",
    );
  }

  return value;
}

function dateLabel(value: string | null) {
  if (!value) return "Não informado";
  const date = new Date(`${value.slice(0, 10)}T12:00:00Z`);
  return Number.isNaN(date.getTime()) ? "Não informado" : new Intl.DateTimeFormat("pt-BR", { dateStyle: "long", timeZone: "UTC" }).format(date);
}

function whatsappUrl(value: string | null) {
  const digits = value?.replace(/\D/g, "") ?? "";
  if (digits.length < 10) return null;
  return `https://wa.me/${digits.startsWith("55") ? digits : `55${digits}`}`;
}

function clientField(value: string | null) {
  return value?.trim() || "Não cadastrado";
}

function moneyField(value: number | null, canViewValues: boolean) {
  if (!canViewValues) return "Sem permissão";
  if (value === null || !Number.isFinite(value)) return "Sem informação";
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 2 }).format(value);
}

function valueField(value: number | null | undefined) {
  return value === null || value === undefined || !Number.isFinite(value) ? "—" : value.toLocaleString("pt-BR", { maximumFractionDigits: 2 });
}

export function ClientsPage() {
  const scope = useCrmScope();

  const [clients, setClients] = useState<Client360Row[]>([]);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("todos");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const [birthdayAlerts, setBirthdayAlerts] = useState<Map<string, number>>(new Map());
  const [selectedClient, setSelectedClient] = useState<ClientDetail | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);

  const openClient = async (clientId: string) => {
    setSelectedClient(null);
    setProfileLoading(true);
    setProfileError(null);
    const result = await loadClientDetail(scope, clientId);
    setSelectedClient(result.data);
    setProfileError(result.error);
    setProfileLoading(false);
  };

  useEffect(() => {
    let active = true;

    async function fetchClients() {
      setLoading(true);
      setError(null);

      try {
        const result = await loadClientsScoped(scope);
        if (!active) return;

        if (!result.ok) {
          setError(result.error.message);
          setClients([]);
        } else {
          setClients(result.data);
          void loadClientBirthdays(scope).then((birthdays) => {
            if (active) setBirthdayAlerts(new Map(birthdays.map((item) => [item.cliente_id_global, item.dias_para_aniversario])));
          });
        }
      } catch {
        if (active) {
          setError("Não foi possível consultar os clientes. Tente novamente.");
          setClients([]);
        }
      } finally {
        if (active) setLoading(false);
      }
    }

    fetchClients();

    return () => {
      active = false;
    };
  }, [scope, retryCount]);

  const statuses = useMemo(() => {
    return Array.from(
      new Set(
        clients
          .map((client) => commercialStatus(client))
          .filter((value): value is string => Boolean(value)),
      ),
    ).sort((a, b) => a.localeCompare(b, "pt-BR"));
  }, [clients]);

  const filteredClients = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();

    return clients.filter((client) => {
      const matchesQuery =
        !normalizedQuery ||
        client.nome_preferencial?.toLowerCase().includes(normalizedQuery) ||
        client.cpf_cnpj_normalizado?.toLowerCase().includes(normalizedQuery) ||
        client.email_preferencial?.toLowerCase().includes(normalizedQuery) ||
        client.telefone_preferencial?.toLowerCase().includes(normalizedQuery);

      const matchesStatus =
        statusFilter === "todos" ||
        (statusFilter === "cadastro" ? needsRegistrationReview(client.status_cliente) : commercialStatus(client) === statusFilter);

      return matchesQuery && matchesStatus;
    });
  }, [clients, query, statusFilter]);

  const activeClients = useMemo(
    () =>
      clients.filter((client) =>
        commercialStatus(client) === "ativo",
      ).length,
    [clients],
  );

  const conflictClients = useMemo(
    () => clients.filter((client) => client.tem_conflito).length,
    [clients],
  );

  const activeProducts = useMemo(
    () =>
      clients.reduce(
        (total, client) => total + Number(client.total_produtos_ativos ?? 0),
        0,
      ),
    [clients],
  );

  return (
    <div className="space-y-6">
      <section>
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[var(--gold)]">
          Comercial 360
        </p>
        <div className="mt-2 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="font-serif text-3xl font-semibold text-[var(--navy)] sm:text-4xl">
              Clientes
            </h1>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-500">
              Visão consolidada da base comercial, vínculos de produtos e
              qualidade cadastral.
            </p>
          </div>

          <div
            className={
              "rounded-xl border px-4 py-2 text-xs font-semibold " +
              (error
                ? "border-rose-200 bg-rose-50 text-rose-700"
                : "border-emerald-200 bg-emerald-50 text-emerald-700")
            }
            role="status"
          >
            {loading
              ? "Carregando dados…"
              : error
                ? "Falha ao sincronizar"
                : "Dados sincronizados"}
          </div>
        </div>
      </section>

      <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <p className="text-xs font-medium text-slate-500">Clientes cadastrados</p>
          <p className="mt-3 text-3xl font-semibold text-[var(--navy)]">
            {clients.length.toLocaleString("pt-BR")}
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <p className="text-xs font-medium text-slate-500">Clientes ativos</p>
          <p className="mt-3 text-3xl font-semibold text-[var(--navy)]">
            {activeClients.toLocaleString("pt-BR")}
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <p className="text-xs font-medium text-slate-500">Produtos ativos</p>
          <p className="mt-3 text-3xl font-semibold text-[var(--navy)]">
            {activeProducts.toLocaleString("pt-BR")}
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <p className="text-xs font-medium text-slate-500">Cadastros com conflito</p>
          <p
            className={`mt-3 text-3xl font-semibold ${
              conflictClients > 0 ? "text-amber-600" : "text-[var(--navy)]"
            }`}
          >
            {conflictClients.toLocaleString("pt-BR")}
          </p>
        </div>
      </section>

      <p className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm leading-6 text-amber-950">
        A situação comercial considera os produtos visíveis neste CRM. “Cadastro a conferir” indica que a integração ainda não confirmou o status geral do cadastro; um cliente pode ter contratos ativos ao mesmo tempo. Abra a ficha para consultar a origem e os pontos de conferência.
      </p>

      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-col gap-3 border-b border-slate-200 p-4 sm:flex-row sm:items-center">
          <div className="flex-1">
            <input
              className="h-11 w-full rounded-xl border border-slate-200 bg-slate-50 px-4 text-sm text-slate-700 outline-none transition placeholder:text-slate-400 focus:border-[var(--gold)] focus:bg-white focus:ring-4 focus:ring-amber-100/50"
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Buscar por nome, CPF/CNPJ, e-mail ou telefone..."
              type="search"
              value={query}
            />
          </div>

          <select
            className="h-11 rounded-xl border border-slate-200 bg-white px-4 text-sm text-slate-600 outline-none focus:border-[var(--gold)]"
            onChange={(event) => setStatusFilter(event.target.value)}
            value={statusFilter}
          >
            <option value="todos">Todos os status</option>
            {statuses.map((status) => (
              <option key={status} value={status}>
                {status === "em_validacao" ? "Comercial sem confirmação" : statusLabel(status)}
              </option>
            ))}
            <option value="cadastro">Cadastro a conferir (qualquer situação comercial)</option>
          </select>
        </div>

        {loading ? (
          <div className="p-10 text-center text-sm text-slate-500">
            Carregando clientes...
          </div>
        ) : error ? (
          <div className="p-10 text-center">
            <p className="font-semibold text-rose-700">
              Não foi possível carregar os clientes.
            </p>
            <p className="mt-2 text-sm text-slate-500">{error}</p>
            <button
              className="mt-4 rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:border-[var(--gold)]"
              disabled={loading}
              onClick={() => setRetryCount((value) => value + 1)}
              type="button"
            >
              Tentar novamente
            </button>
          </div>
        ) : filteredClients.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            Nenhum cliente encontrado para os filtros informados.
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200">
                <thead className="bg-slate-50/80">
                  <tr>
                    <th className="px-5 py-3 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      Cliente
                    </th>
                    <th className="px-5 py-3 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      Documento
                    </th>
                    <th className="px-5 py-3 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      Contato
                    </th>
                    <th className="px-5 py-3 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      Situação comercial / cadastro
                    </th>
                    <th className="px-5 py-3 text-center text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      Vínculos
                    </th>
                    <th className="px-5 py-3 text-center text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      Ativos
                    </th>

                  </tr>
                </thead>

                <tbody className="divide-y divide-slate-100 bg-white">
                  {filteredClients.map((client) => (
                    <tr
                      className="transition hover:bg-slate-50/70"
                      key={client.cliente_id_global}
                    >
                      <td className="px-5 py-4">
                        <div className="flex items-center gap-3">
                          <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[var(--navy)]/5 text-xs font-bold text-[var(--navy)]">
                            {(client.nome_preferencial || "C")
                              .slice(0, 2)
                              .toUpperCase()}
                          </div>

                          <div>
                            <button
                              className="max-w-[280px] truncate text-left text-sm font-semibold text-[var(--brand-text)] underline-offset-2 hover:text-[var(--brand-accent-dark)] hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand-accent)]"
                              onClick={() => void openClient(client.cliente_id_global)}
                              type="button"
                            >
                              {client.nome_preferencial || "Nome não informado"}
                            </button>
                            <p className="mt-0.5 text-xs text-slate-400">
                              {client.tipo_pessoa || "Tipo não informado"}
                              {client.tem_conflito ? (
                                <span className="ml-2 font-semibold text-amber-600">
                                  • conflito cadastral
                                </span>
                              ) : null}
                              {birthdayAlerts.has(client.cliente_id_global) ? (
                                <span className="ml-2 inline-flex rounded-full bg-amber-100 px-2 py-0.5 font-semibold text-amber-800">
                                  {birthdayAlerts.get(client.cliente_id_global) === 0 ? "Aniversário hoje" : `Aniversário em ${birthdayAlerts.get(client.cliente_id_global)} dias`}
                                </span>
                              ) : null}
                            </p>
                          </div>
                        </div>
                      </td>

                      <td className="whitespace-nowrap px-5 py-4 text-sm text-slate-600">
                        {formatDocument(client.cpf_cnpj_normalizado)}
                      </td>

                      <td className="px-5 py-4">
                        <p className="max-w-[250px] truncate text-sm text-slate-600">
                          {client.email_preferencial || "E-mail não informado"}
                        </p>
                        <p className="mt-0.5 text-xs text-slate-400">
                          {client.telefone_preferencial || "Telefone não informado"}
                        </p>
                      </td>

                      <td className="px-5 py-4">
                        <span
                          className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ${statusClasses(
                            commercialStatus(client),
                          )}`}
                        >
                          {commercialStatus(client) === "em_validacao" ? "Sem confirmação comercial" : statusLabel(commercialStatus(client))}
                        </span>
                        {needsRegistrationReview(client.status_cliente) ? <button className="mt-1 block text-left text-xs font-medium text-amber-700 underline underline-offset-2" onClick={() => void openClient(client.cliente_id_global)} type="button">Cadastro a conferir · ver motivo</button> : null}
                      </td>

                      <td className="px-5 py-4 text-center text-sm font-semibold text-slate-700">
                        {Number(client.total_vinculos_produto ?? 0).toLocaleString(
                          "pt-BR",
                        )}
                      </td>

                      <td className="px-5 py-4 text-center text-sm font-semibold text-slate-700">
                        {Number(client.total_produtos_ativos ?? 0).toLocaleString(
                          "pt-BR",
                        )}
                      </td>


                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="border-t border-slate-200 px-5 py-3 text-xs text-slate-400">
              Exibindo {filteredClients.length.toLocaleString("pt-BR")} de{" "}
              {clients.length.toLocaleString("pt-BR")} clientes.
            </div>
          </>
        )}
      </section>

      {profileLoading || selectedClient || profileError ? (
        <div
          aria-label="Detalhes do cliente"
          aria-modal="true"
          className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-3 sm:p-6"
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              setSelectedClient(null);
              setProfileError(null);
            }
          }}
          role="dialog"
        >
          <section className="max-h-[92vh] w-full max-w-6xl overflow-y-auto rounded-2xl border border-[var(--crm-border)] bg-[var(--crm-surface)] p-5 text-[var(--brand-text)] shadow-2xl sm:p-7">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[var(--brand-accent-dark)]">Ficha do cliente</p>
                <h2 className="mt-2 text-xl font-semibold">{selectedClient?.nome_completo ?? (profileLoading ? "Carregando cadastro…" : "Dados do cliente")}</h2>
              </div>
              <button className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-[var(--crm-border)] text-lg hover:bg-[var(--brand-bg)]" onClick={() => { setSelectedClient(null); setProfileError(null); }} type="button" aria-label="Fechar detalhes">×</button>
            </div>

            {profileLoading ? <p className="mt-6 text-sm text-[var(--crm-muted)]">Buscando o cadastro nas fontes disponíveis…</p> : null}
            {profileError ? <p className="mt-6 rounded-xl border border-rose-300 bg-rose-50 p-4 text-sm text-rose-800" role="alert">Não foi possível abrir os dados deste cliente. ({profileError})</p> : null}
            {selectedClient ? (
              <>
                {birthdayAlerts.has(selectedClient.cliente_id_global) ? (
                  <p className="mt-4 inline-flex rounded-full bg-amber-100 px-3 py-1.5 text-xs font-semibold text-amber-900">
                    {birthdayAlerts.get(selectedClient.cliente_id_global) === 0 ? "Aniversário hoje" : `Aniversário se aproximando · ${birthdayAlerts.get(selectedClient.cliente_id_global)} dias`}
                  </p>
                ) : null}
                <dl className="mt-5 grid gap-3 sm:grid-cols-2">
                  <DetailField label="Nome completo" value={clientField(selectedClient.nome_completo)} />
                  <DetailField label="CPF / CNPJ" value={formatDocument(selectedClient.cpf_cnpj)} />
                  <DetailField label="Endereço" value={clientField(selectedClient.endereco)} />
                  <DetailField label="Chave PIX" value={clientField(selectedClient.pix)} />
                  <DetailField label="WhatsApp do cliente" value={clientField(selectedClient.whatsapp)} />
                  <DetailField label="E-mail" value={clientField(selectedClient.email)} />
                  <DetailField label="Data de aniversário" value={dateLabel(selectedClient.data_nascimento)} />
                  <DetailField label="Situação comercial neste CRM" value={commercialStatus(selectedClient) === "em_validacao" ? "Sem confirmação comercial" : statusLabel(commercialStatus(selectedClient))} />
                  <DetailField label="Status geral do cadastro" value={statusLabel(selectedClient.status_cliente)} />
                </dl>
                {needsRegistrationReview(selectedClient.status_cliente) || selectedClient.validation?.pending_items.length ? (
                  <section className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950" aria-label="Conferência do cadastro">
                    <h3 className="font-semibold">O que precisa ser conferido no cadastro</h3>
                    <p className="mt-2 leading-6">{selectedClient.validation?.explanation ?? "O status geral recebido da integração aguarda confirmação. Os vínculos de produtos e os contratos abaixo têm situação própria; um contrato ativo continua ativo."}</p>
                    {selectedClient.validation?.source ? <p className="mt-2 text-xs">Origem: {selectedClient.validation.source} · situação recebida: {selectedClient.validation.source_status || "não informada"} · coleta {dateLabel(selectedClient.validation.collected_at)}.</p> : null}
                    {selectedClient.validation ? <p className="mt-2 text-xs">{selectedClient.validation.pending_items.length ? `${selectedClient.validation.pending_items.length} pendência(s) cadastral(is) identificada(s).` : "Nenhuma pendência cadastral de campo foi registrada na base de qualidade."}</p> : null}
                    {selectedClient.validation?.pending_items.length ? <ul className="mt-2 list-disc space-y-1 pl-5">{selectedClient.validation.pending_items.map((item, index) => <li key={`${item.field}-${index}`}>{item.field || "Cadastro"}: {item.reason.replace(/_/g, " ")}</li>)}</ul> : null}
                    {selectedClient.validation?.next_step ? <p className="mt-2 font-medium">Próximo passo: {selectedClient.validation.next_step}</p> : null}
                  </section>
                ) : null}
                <p className="mt-4 text-[11px] text-[var(--crm-muted)]">Fontes consultadas: {selectedClient.fonte_dados}.</p>
                <div className="mt-5 flex flex-wrap gap-2">
                  {whatsappUrl(selectedClient.whatsapp) ? (
                    <a className="inline-flex min-h-10 items-center justify-center rounded-xl bg-emerald-600 px-4 text-sm font-semibold text-white hover:bg-emerald-700" href={whatsappUrl(selectedClient.whatsapp)!} rel="noreferrer" target="_blank">Abrir conversa com o cliente</a>
                  ) : <span className="rounded-xl bg-[var(--brand-bg)] px-4 py-3 text-xs text-[var(--crm-muted)]">O telefone do cliente não está cadastrado.</span>}
                  <a className="inline-flex min-h-10 items-center justify-center rounded-xl border border-[var(--crm-border)] px-4 text-sm font-semibold text-[var(--brand-text)] hover:bg-[var(--brand-bg)]" href={`https://wa.me/556140429355?text=${encodeURIComponent(`Olá, preciso falar sobre o atendimento de ${selectedClient.nome_completo ?? "um cliente"}.`)}`} rel="noreferrer" target="_blank">Abrir canal da empresa · (61) 4042-9355</a>
                </div>

                <div className="mt-7 grid gap-4 xl:grid-cols-2">
                  <section className="rounded-2xl border border-[var(--crm-border)] p-4">
                    <h3 className="font-semibold">Produtos e contratos no Grupo</h3>
                    <p className="mt-1 text-xs text-[var(--crm-muted)]">Cada status pertence ao vínculo daquele produto; o status geral do cadastro é independente.</p>
                    <div className="mt-3 space-y-2">
                      {(selectedClient.products ?? []).length ? selectedClient.products.map((product, index) => (
                        <article className="rounded-xl bg-[var(--brand-bg)] p-3" key={`${product.produto_id}-${product.data_inicio ?? index}-${index}`}>
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div><p className="font-semibold">{product.produto_nome}</p><p className="text-xs text-[var(--crm-muted)]">{product.empresa_nome} · {product.produto_codigo}</p></div>
                            <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ${statusClasses(product.status)}`}>{statusLabel(product.status)}</span>
                          </div>
                          <p className="mt-2 text-xs text-[var(--crm-muted)]">Início: {dateLabel(product.data_inicio)} · Encerramento: {dateLabel(product.data_fim)} · Vencimento: {dateLabel(product.data_vencimento)}</p>
                          {product.valor_referencia !== null ? <p className="mt-1 text-xs">Valor de referência: {moneyField(product.valor_referencia, selectedClient.can_view_values)}</p> : null}
                          {product.fontes?.length ? <div className="mt-2 space-y-1 border-t border-[var(--crm-border)] pt-2">{product.fontes.map((source, sourceIndex) => <p className="break-words text-[11px] text-[var(--crm-muted)]" key={`${source.fonte}-${source.tabela_origem}-${sourceIndex}`}>Fonte {source.fonte} · {source.papel} · {source.tabela_origem}{source.status_origem ? ` · ${source.status_origem}` : ""}{source.referencia ? ` · ref. ${source.referencia}` : ""}</p>)}</div> : null}
                        </article>
                      )) : <p className="rounded-xl bg-[var(--brand-bg)] p-3 text-sm text-[var(--crm-muted)]">Nenhum vínculo de produto visível neste escopo.</p>}
                    </div>
                  </section>

                  <section className="rounded-2xl border border-[var(--crm-border)] p-4">
                    <h3 className="font-semibold">Posição atual de investimentos</h3>
                    <p className="mt-1 text-xs text-[var(--crm-muted)]">Posição usada pelo consolidado atual, com empresa, referência e fonte.</p>
                    <div className="mt-3 space-y-2">
                      {(selectedClient.current_positions ?? []).length ? selectedClient.current_positions.map((position, index) => (
                        <article className="rounded-xl bg-[var(--brand-bg)] p-3" key={`${position.produto_codigo}-${index}`}>
                          <div className="flex flex-wrap items-start justify-between gap-2"><div><p className="font-semibold">{position.produto_nome}</p><p className="text-xs text-[var(--crm-muted)]">{position.fonte || "Fonte não informada"} · referência {dateLabel(position.data_referencia)}</p></div><span className="text-xs">{position.status_origem || "Status não informado"}</span></div>
                          <dl className="mt-2 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
                            <DetailField label="Cotas" value={valueField(position.numero_cotas_ativas)} />
                            <DetailField label="Principal / valor ativo" value={moneyField(position.valor_ativo ?? position.montante ?? position.saldo_final, selectedClient.can_view_values)} />
                            <DetailField label="Rendimento informado" value={moneyField(position.rendimento, selectedClient.can_view_values)} />
                            <DetailField label="Rentabilidade informada" value={position.rentabilidade === null ? "Sem informação" : `${valueField(position.rentabilidade)}%`} />
                          </dl>
                        </article>
                      )) : <p className="rounded-xl bg-[var(--brand-bg)] p-3 text-sm text-[var(--crm-muted)]">{selectedClient.can_view_values ? "Não há posição atual conciliada nesta fonte para o cliente." : "Este perfil pode ver os vínculos, mas não possui permissão para a projeção financeira atual."}</p>}
                    </div>
                    <p className="mt-3 text-[11px] leading-5 text-[var(--crm-muted)]">{selectedClient.portfolio_note}</p>
                  </section>

                  {selectedClient.servopa_contracts?.length ? (
                    <section className="rounded-2xl border border-[var(--crm-border)] p-4 xl:col-span-2">
                      <h3 className="font-semibold">Consórcios · contratos Servopa</h3>
                      <div className="mt-3 space-y-2">
                        {selectedClient.servopa_contracts.map((contract) => (
                          <article className="rounded-xl bg-[var(--brand-bg)] p-3" key={contract.contrato}>
                            <div className="flex flex-wrap items-start justify-between gap-2"><div><p className="font-semibold">Contrato {contract.contrato} · Grupo {contract.grupo ?? "—"} · Cota {contract.cota || "—"}</p><p className="text-xs text-[var(--crm-muted)]">{contract.produto || "Consórcio"}{contract.segmento ? ` · ${contract.segmento}` : ""} · venda {dateLabel(contract.data_venda)}</p></div><span className={`rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ${statusClasses(contract.status)}`}>{statusLabel(contract.status)}</span></div>
                            <dl className="mt-2 grid gap-2 text-xs sm:grid-cols-3"><DetailField label="Crédito" value={moneyField(contract.credito, selectedClient.can_view_values)} /><DetailField label="Parcela" value={moneyField(contract.parcela, selectedClient.can_view_values)} /><DetailField label="Contemplado / alienado" value={`${contract.contemplado || "Não informado"} / ${contract.alienado || "Não informado"}`} /></dl>
                            <div className="mt-2 flex flex-wrap gap-2 text-xs text-[var(--crm-muted)]"><span>Seguro: {contract.seguro || "—"}</span><span>Flex: {contract.flex || "—"}</span><span>Contemplação: {dateLabel(contract.data_contemplacao)}</span><span>Cancelamento: {dateLabel(contract.data_cancelamento)}</span></div>
                            {contract.inadimplencia ? <p className="mt-2 rounded-lg border border-amber-300 bg-amber-50 p-2 text-xs text-amber-950">Atraso registrado {contract.inadimplencia.ativa ? "na lista ativa" : "no histórico"}: {valueField(contract.inadimplencia.parcelas)} parcela(s) · {moneyField(contract.inadimplencia.valor_em_atraso, selectedClient.can_view_values)} · última ocorrência {dateLabel(contract.inadimplencia.ultima_ocorrencia)}.</p> : null}
                          </article>
                        ))}
                      </div>
                    </section>
                  ) : null}

                  <section className="rounded-2xl border border-[var(--crm-border)] p-4">
                    <h3 className="font-semibold">Negociações abertas e encerradas</h3>
                    <div className="mt-3 space-y-2">
                      {(selectedClient.opportunities ?? []).length ? selectedClient.opportunities.map((opportunity) => <article className="rounded-xl bg-[var(--brand-bg)] p-3 text-sm" key={opportunity.oportunidade_id}><p className="font-semibold">{opportunity.produto_nome || "Oportunidade"} · {opportunity.etapa_nome || "Etapa não informada"}</p><p className="mt-1 text-xs text-[var(--crm-muted)]">Valor potencial: {moneyField(opportunity.valor_potencial, selectedClient.can_view_values)} · próxima ação: {opportunity.proxima_acao || "Não cadastrada"}{opportunity.proxima_acao_em ? ` · ${dateLabel(opportunity.proxima_acao_em)}` : ""}</p>{opportunity.motivo_perda ? <p className="mt-1 text-xs">Motivo da perda: {opportunity.motivo_perda}</p> : null}</article>) : <p className="rounded-xl bg-[var(--brand-bg)] p-3 text-sm text-[var(--crm-muted)]">Nenhuma oportunidade vinculada no CRM para este cliente.</p>}
                    </div>
                    {(selectedClient.leads ?? []).length ? <><h4 className="mt-4 text-sm font-semibold">Histórico de leads</h4><div className="mt-2 space-y-2">{selectedClient.leads.map((lead) => <article className="rounded-xl border border-[var(--crm-border)] p-3 text-sm" key={lead.lead_id}><p className="font-semibold">{lead.produto_nome || "Lead"} · {lead.status || "Status não informado"}</p><p className="text-xs text-[var(--crm-muted)]">{lead.origem || "Origem não informada"} · {dateLabel(lead.data_entrada)} · objetivo: {lead.objetivo || "não informado"}</p><p className="text-xs text-[var(--crm-muted)]">Crédito: {lead.credito_desejado || "não informado"} · parcela: {lead.parcela_desejada || "não informada"}</p></article>)}</div></> : null}
                  </section>

                  <section className="rounded-2xl border border-[var(--crm-border)] p-4">
                    <h3 className="font-semibold">Eventos contratuais</h3>
                    <div className="mt-3 space-y-2">
                      {(selectedClient.contract_events ?? []).length ? selectedClient.contract_events.map((event, index) => <article className="rounded-xl bg-[var(--brand-bg)] p-3 text-sm" key={`${event.referencia}-${index}`}><p className="font-semibold">{event.produto_nome} · {event.evento}</p><p className="mt-1 text-xs text-[var(--crm-muted)]">{event.empresa_nome} · {dateLabel(event.data)} · {event.status || "Status não informado"} · {event.fonte}{event.referencia ? ` · ref. ${event.referencia}` : ""}</p>{event.valor !== null ? <p className="mt-1 text-xs">Valor do evento: {moneyField(event.valor, selectedClient.can_view_values)}</p> : null}</article>) : <p className="rounded-xl bg-[var(--brand-bg)] p-3 text-sm text-[var(--crm-muted)]">Nenhum evento contratual foi vinculado a este cliente.</p>}
                    </div>
                  </section>

                  <details className="rounded-2xl border border-[var(--crm-border)] p-4 xl:col-span-2">
                    <summary className="cursor-pointer font-semibold">Histórico de posições da integração (até 100 registros)</summary>
                    <p className="mt-2 text-xs text-[var(--crm-muted)]">Linhas de histórico para auditoria. Cada linha não representa necessariamente uma aquisição nova; não some esta lista.</p>
                    <div className="mt-3 overflow-x-auto"><table className="w-full min-w-[720px] text-left text-xs"><thead className="text-[var(--crm-muted)]"><tr>{["Produto", "Referência", "Cotas", "Principal", "Rendimento", "Movimentos", "Fonte / registro"].map((label) => <th className="p-2" key={label}>{label}</th>)}</tr></thead><tbody>{(selectedClient.investment_history ?? []).map((position, index) => <tr className="border-t border-[var(--crm-border)]" key={`${position.referencia}-${index}`}><td className="p-2">{position.produto_nome}</td><td className="p-2">{dateLabel(position.data_referencia)}</td><td className="p-2">{valueField(position.numero_cotas_ativas)}</td><td className="p-2">{moneyField(position.valor_ativo ?? position.montante ?? position.saldo_final, selectedClient.can_view_values)}</td><td className="p-2">{moneyField(position.rendimento, selectedClient.can_view_values)}</td><td className="p-2">Aportes {moneyField(position.aportes, selectedClient.can_view_values)} · retiradas {moneyField(position.saques, selectedClient.can_view_values)}</td><td className="p-2">{position.fonte || "—"}{position.referencia ? ` · ${position.referencia}` : ""}</td></tr>)}</tbody></table></div>
                  </details>
                </div>
              </>
            ) : null}
          </section>
        </div>
      ) : null}
    </div>
  );
}

function DetailField({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 rounded-xl border border-[var(--crm-border)] bg-[var(--brand-bg)] p-3.5">
      <dt className="text-[11px] font-medium text-[var(--crm-muted)]">{label}</dt>
      <dd className="mt-1 break-words text-sm font-medium text-[var(--brand-text)]">{value}</dd>
    </div>
  );
}
