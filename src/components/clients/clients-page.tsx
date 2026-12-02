"use client";
import { useCrmScope } from "@/components/crm/scope-context";

import { useEffect, useMemo, useState } from "react";

import { loadClientBirthdays, loadClientDetail, loadClients as loadClientsScoped, type ClientDetail } from "@/services/clients.service";
import type { Client360Row } from "@/types/database";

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

function statusClasses(status: string | null) {
  const normalized = status?.toLowerCase() ?? "";

  if (normalized.includes("ativ")) {
    return "bg-emerald-50 text-emerald-700 ring-emerald-600/20";
  }

  if (
    normalized.includes("valida") ||
    normalized.includes("pend") ||
    normalized.includes("análise")
  ) {
    return "bg-amber-50 text-amber-700 ring-amber-600/20";
  }

  if (normalized.includes("inativ")) {
    return "bg-slate-100 text-slate-600 ring-slate-500/20";
  }

  return "bg-slate-100 text-slate-600 ring-slate-500/20";
}

function qualityClasses(quality: string | null) {
  const normalized = quality?.toLowerCase() ?? "";

  if (
    normalized.includes("bom") ||
    normalized.includes("ok") ||
    normalized.includes("complet")
  ) {
    return "text-emerald-700";
  }

  if (
    normalized.includes("pend") ||
    normalized.includes("incomplet") ||
    normalized.includes("baixa")
  ) {
    return "text-amber-700";
  }

  return "text-slate-500";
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

      const [result, birthdays] = await Promise.all([
        loadClientsScoped(scope),
        loadClientBirthdays(scope),
      ]);

      if (!active) return;

      setBirthdayAlerts(new Map(birthdays.map((item) => [item.cliente_id_global, item.dias_para_aniversario])));

      if (!result.ok) {
        setError(result.error.message);
        setClients([]);
      } else {
        setClients(result.data);
      }

      setLoading(false);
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
          .map((client) => client.status_cliente)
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
        client.status_cliente === statusFilter;

      return matchesQuery && matchesStatus;
    });
  }, [clients, query, statusFilter]);

  const activeClients = useMemo(
    () =>
      clients.filter((client) =>
        client.status_cliente?.toLowerCase().includes("ativ"),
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
                {status}
              </option>
            ))}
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
                      Status
                    </th>
                    <th className="px-5 py-3 text-center text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      Vínculos
                    </th>
                    <th className="px-5 py-3 text-center text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      Ativos
                    </th>
                    <th className="px-5 py-3 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      Qualidade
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
                            client.status_cliente,
                          )}`}
                        >
                          {client.status_cliente || "Não definido"}
                        </span>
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

                      <td className="px-5 py-4">
                        <span
                          className={`text-xs font-semibold ${qualityClasses(
                            client.qualidade_cadastro,
                          )}`}
                        >
                          {client.qualidade_cadastro || "Não avaliado"}
                        </span>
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
          <section className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-[var(--crm-border)] bg-[var(--crm-surface)] p-5 text-[var(--brand-text)] shadow-2xl sm:p-7">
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
                  <DetailField label="Status no CRM" value={clientField(selectedClient.status_cliente)} />
                </dl>
                <p className="mt-4 text-[11px] text-[var(--crm-muted)]">Fontes consultadas: {selectedClient.fonte_dados}.</p>
                <div className="mt-5 flex flex-wrap gap-2">
                  {whatsappUrl(selectedClient.whatsapp) ? (
                    <a className="inline-flex min-h-10 items-center justify-center rounded-xl bg-emerald-600 px-4 text-sm font-semibold text-white hover:bg-emerald-700" href={whatsappUrl(selectedClient.whatsapp)!} rel="noreferrer" target="_blank">Abrir conversa com o cliente</a>
                  ) : <span className="rounded-xl bg-[var(--brand-bg)] px-4 py-3 text-xs text-[var(--crm-muted)]">O telefone do cliente não está cadastrado.</span>}
                  <a className="inline-flex min-h-10 items-center justify-center rounded-xl border border-[var(--crm-border)] px-4 text-sm font-semibold text-[var(--brand-text)] hover:bg-[var(--brand-bg)]" href={`https://wa.me/556140429355?text=${encodeURIComponent(`Olá, preciso falar sobre o atendimento de ${selectedClient.nome_completo ?? "um cliente"}.`)}`} rel="noreferrer" target="_blank">Abrir canal da empresa · (61) 4042-9355</a>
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
