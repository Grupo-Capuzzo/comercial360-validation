"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { initialFilters, monthlyPayment, availabilityInsurance, issuanceError, proposalDetails, type ProposalFilters, type ProposalOpportunity, type SavedProposal } from "@/lib/consortium-proposals/proposal";
import type { GrupoDisponivel } from "@/lib/consortium-proposals/source-types";
import { downloadProposalPdf } from "@/lib/consortium-proposals/pdf";

const brl = (v: number | null | undefined) => v == null ? "—" : v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const inputClass = "mt-1 w-full rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-[var(--ink)]";
const buttonClass = "rounded-xl bg-[var(--brand-primary,#283e34)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50";
async function responseData(response: Response) {
  const data = await response.json();
  if (!response.ok) {
    const messages: Record<string, string> = {
      session_required: "Sua sessão expirou. Entre novamente no Portal.",
      crm_scope_forbidden: "Seu acesso não inclui o consórcio neste CRM.",
      crm_write_forbidden: "Seu perfil permite consulta, mas não a emissão de propostas.",
      availability_changed: "A oferta mudou. Consulte as cartas novamente antes de emitir.",
      invalid_filters: "Confira os valores, a faixa de parcela e o prazo informado.",
    };
    throw new Error(data.message ?? messages[data.code] ?? "Não foi possível carregar as propostas. Tente novamente em instantes.");
  }
  return data;
}
async function requestData(input: RequestInfo | URL, init?: RequestInit) {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 15000);
  try {
    return await responseData(await fetch(input, { ...init, signal: controller.signal }));
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw new Error("A consulta excedeu 15 segundos. Tente novamente.");
    throw error;
  } finally {
    window.clearTimeout(timeout);
  }
}
export function ProposalGenerator({ scope, opportunityId, canWrite }: { scope: string; opportunityId: string; canWrite: boolean }) {
  const endpoint = `/api/consorcio/propostas?scope=${encodeURIComponent(scope)}`;
  const [filters, setFilters] = useState<ProposalFilters>(initialFilters);
  const [opportunity, setOpportunity] = useState(opportunityId);
  const [opportunities, setOpportunities] = useState<ProposalOpportunity[]>([]);
  const [history, setHistory] = useState<SavedProposal[]>([]);
  const [rows, setRows] = useState<GrupoDisponivel[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [snapshot, setSnapshot] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loadingContext, setLoadingContext] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [searched, setSearched] = useState(false);
  const requests = useRef(new Map<string, string>());
  const loadContext = async () => {
    setLoadingContext(true);
    try { const data = await requestData(endpoint, { cache: "no-store" }); setOpportunities(data.opportunities ?? []); setHistory(data.history ?? []); }
    catch (e) { setError(e instanceof Error ? e.message : "Falha ao carregar oportunidades."); }
    finally { setLoadingContext(false); }
  };
  useEffect(() => { let active = true; void requestData(endpoint, { cache: "no-store" }).then(data => { if (active) { setOpportunities(data.opportunities ?? []); setHistory(data.history ?? []); } }).catch(e => { if (active) setError(e instanceof Error ? e.message : "Falha ao carregar oportunidades."); }).finally(() => { if (active) setLoadingContext(false); }); return () => { active = false; }; }, [endpoint]);
  function update<K extends keyof ProposalFilters>(key: K, value: ProposalFilters[K]) {
    setFilters(f => ({ ...f, [key]: value })); setRows([]); setSelected([]); setSearched(false); setMessage("");
  }
  async function search() {
    setBusy(true); setError(""); setMessage("");
    try {
      const data = await requestData(`${endpoint}&filters=${encodeURIComponent(JSON.stringify(filters))}`, { cache: "no-store" });
      setRows(data.rows ?? []); setSnapshot(data.snapshot); setSelected([]); setSearched(true);
    } catch (e) { setError(e instanceof Error ? e.message : "Falha na consulta."); }
    finally { setBusy(false); }
  }
  const chosen = useMemo(() => rows.filter(g => selected.includes(String(g.id))), [rows, selected]);
  const reason = issuanceError(chosen, filters);
  const details = useMemo(() => proposalDetails(chosen, filters), [chosen, filters]);
  async function issue() {
    if (reason || !opportunity) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const signature = JSON.stringify({ opportunity, selected: [...selected].sort(), filters });
      if (!requests.current.has(signature)) requests.current.set(signature, crypto.randomUUID());
      const proposal = await requestData(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ opportunity, ids: selected, filters, requestId: requests.current.get(signature) }) }) as SavedProposal;
      await downloadProposalPdf(proposal);
      setMessage(`Proposta versão ${proposal.versao} salva na oportunidade. PDF gerado.`);
      await loadContext();
    } catch (e) { setError(e instanceof Error ? e.message : "Não foi possível gerar a proposta."); }
    finally { setBusy(false); }
  }
  return <section className="space-y-6">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><p className="text-sm text-[var(--muted)]">Capuzzo Cred · Comercial 360 · piloto interno</p><h1 className="text-2xl font-semibold">Gerar proposta de consórcio</h1><p className="mt-2 max-w-3xl text-sm text-[var(--muted)]">Escolha a oportunidade, consulte as cartas disponíveis e gere o PDF com uma ou mais cartas. Cada emissão fica vinculada ao atendimento.</p><p className="mt-2 max-w-3xl text-xs text-[var(--muted)]">Nesta etapa: consulta de ofertas oficiais, seleção de cartas, lances e PDF. Comparativos, campanhas especiais, ranking de assembleias e simulação de investimento continuam no gerador atual durante a validação.</p></div>
      <div className="flex flex-wrap gap-3 text-sm"><Link href={`/crm?scope=${scope}`} className="underline">Voltar ao CRM</Link><a href="https://credconsorcio360.grupocapuzzo.com.br/" target="_blank" rel="noopener noreferrer" className="underline">Abrir gerador atual</a></div>
    </div>
    {error && <div role="alert" className="rounded-xl border border-red-300 bg-red-50 p-4 text-sm text-red-900">{error}<button className="ml-3 underline" onClick={() => { setError(""); void loadContext(); }}>Tentar novamente</button></div>}
    {message && <p role="status" className="rounded-xl bg-emerald-50 p-4 text-sm text-emerald-900">{message}</p>}
    <div className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5">
      <h2 className="font-semibold">1. Atendimento e objetivo</h2>
      <label className="mt-4 block text-sm">Oportunidade do CRM<select className={inputClass} value={opportunity} onChange={e => setOpportunity(e.target.value)} disabled={loadingContext}><option value="">{loadingContext ? "Carregando atendimentos…" : "Selecione o atendimento"}</option>{opportunities.map(o => <option key={o.id} value={o.id}>{o.nome} · {o.titulo}</option>)}</select></label>
      {!loadingContext && !opportunities.length && <p className="mt-2 text-sm text-[var(--muted)]">Cadastre ou encaminhe um lead de consórcio ao funil para vincular a proposta.</p>}
      <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <label className="text-sm">Segmento<select className={inputClass} value={filters.segmento} onChange={e => update("segmento", e.target.value)}>{[["IMOVEIS", "Imóveis"], ["AUTOMOVEIS", "Automóveis"], ["MOTOCICLETAS", "Motocicletas"], ["CAMINHOES", "Caminhões"]].map(([v,l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <label className="text-sm">Buscar por<select className={inputClass} value={filters.modo} onChange={e => update("modo", e.target.value as "credito" | "parcela")}><option value="credito">Crédito desejado</option><option value="parcela">Faixa de parcela</option></select></label>
        {filters.modo === "credito" && <><NumberField label="Crédito desejado (R$)" value={filters.credito} onChange={v => update("credito",v)} /><NumberField label="Tolerância de crédito (%)" value={filters.margem} max={50} onChange={v => update("margem",v)} /></>}
        <NumberField label="Parcela mínima (R$)" value={filters.parcelaMin} onChange={v => update("parcelaMin",v)} />
        <NumberField label="Parcela máxima (R$)" value={filters.parcelaMax} onChange={v => update("parcelaMax",v)} />
        <NumberField label="Prazo mínimo (meses)" value={filters.prazoMin} onChange={v => update("prazoMin",v)} />
        <NumberField label="Prazo máximo (meses)" value={filters.prazoMax} onChange={v => update("prazoMax",v)} />
        <label className="text-sm">Modalidade da parcela<select className={inputClass} value={filters.flex} onChange={e => update("flex", e.target.value)}><option value="TODAS">Todas</option><option value="0">Integral</option>{[10,20,30,40,50].map(v => <option key={v} value={v}>Flex {v}%</option>)}</select></label>
      </div>
      <p className="mt-3 text-xs text-[var(--muted)]">Deixe 0 nos limites que deseja ignorar. O prazo considera os meses disponíveis para contratação.</p>
      <label className="my-4 flex items-center gap-2 text-sm"><input type="checkbox" checked={filters.seguro} onChange={e => update("seguro",e.target.checked)} />Incluir seguro nas parcelas (seguro obrigatório é aplicado automaticamente)</label>
      <button className={buttonClass} disabled={busy || loadingContext} onClick={() => void search()}>{busy ? "Consultando…" : "Consultar cartas disponíveis"}</button>
    </div>
    {searched && <div className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5"><h2 className="font-semibold">2. Cartas disponíveis</h2><p className="my-2 text-sm text-[var(--muted)]">{rows.length} cartas · posição {snapshot ?? "não informada"} · selecione até 5. A consulta mostra até 300 cartas; refine os filtros quando necessário.</p>
      {!rows.length && <p className="py-4">Nenhuma carta atende aos filtros. Ajuste o valor, a parcela ou o prazo.</p>}
      <div className="max-h-[520px] overflow-auto"><table className="w-full text-left text-sm"><thead className="sticky top-0 bg-[var(--surface)]"><tr>{["Selecionar", "Grupo / categoria", "Crédito", "Prazo", "Parcela inicial", "Seguro", "Vagas"].map(t => <th key={t} className="px-3 py-2">{t}</th>)}</tr></thead><tbody>{rows.map(g => {
        const id=String(g.id), insurance=availabilityInsurance(g), checked=selected.includes(id);
        return <tr key={id} className="border-t border-[var(--line)]"><td className="px-3 py-3"><input type="checkbox" aria-label={`Selecionar grupo ${g.grupo} categoria ${g.categ}`} checked={checked} disabled={insurance.status === "SEM_VAGAS" || !checked && selected.length>=5} onChange={() => setSelected(s => checked ? s.filter(v=>v!==id) : [...s,id])} /></td><td className="px-3 py-3">{g.grupo} / {g.categ}<span className="block text-xs text-[var(--muted)]">{g.pct_flex_red ? `Flex ${g.pct_flex_red}%` : "Integral"} · taxa {g.pct_adm}%</span></td><td className="px-3 py-3">{brl(g.vlr_bem)}</td><td className="px-3 py-3">{g.prz_vda} meses</td><td className="px-3 py-3">{brl(monthlyPayment(g,filters.seguro))}</td><td className="px-3 py-3">{insurance.status === "OBRIGATORIO" ? "Obrigatório incluído" : filters.seguro ? "Incluído" : "Sem seguro inicial"}</td><td className="px-3 py-3">{g.qt_vagas ?? "A confirmar"}</td></tr>;
      })}</tbody></table></div></div>}
    {!!chosen.length && <div className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5"><h2 className="font-semibold">3. Conferência e PDF</h2><p className="mt-2">{chosen.length} carta(s) · crédito {brl(chosen.reduce((s,g)=>s+Number(g.vlr_bem??0),0))} · parcela inicial {brl(chosen.reduce((s,g)=>s+Number(monthlyPayment(g,filters.seguro)??0),0))}</p>
      <div className="my-4 grid gap-4 sm:grid-cols-3"><NumberField label="Lance próprio total (R$)" value={filters.lanceProprio} onChange={v => setFilters(f=>({...f,lanceProprio:v}))}/><NumberField label="Lance FIPE (R$) — carta individual" value={filters.lanceFipe} onChange={v=>setFilters(f=>({...f,lanceFipe:v}))}/><NumberField label="Lance embutido (%)" value={filters.embutido} max={30} onChange={v=>setFilters(f=>({...f,embutido:v}))}/></div>
      <p className="text-xs text-[var(--muted)]">FIPE se aplica aos segmentos móveis elegíveis, em grupos iniciados por 3, com limite de 60% do crédito. Lance próprio é distribuído em centavos pelo valor de referência das cartas; embutido respeita o limite de cada carta.</p>
      {details.map(d => <div key={d.g.id} className="mt-3 rounded-xl bg-[var(--surface-muted)] p-3 text-sm">Grupo {d.g.grupo} · crédito líquido {brl(d.lance.creditoLiquidoLiberado)}{d.after != null && <> · parcela pós-contemplação estimada {brl(d.after)}</>}</div>)}
      <p className="my-3 text-xs text-[var(--muted)]">Parcela pós-contemplação é estimativa para a próxima assembleia, com redução de parcela pelo lance. Crédito e parcelas seguem os índices e regras da administradora. A proposta não garante contemplação nem reserva vaga.</p>
      {reason && <p className="my-3 text-sm text-amber-800">{reason}</p>}
      {!opportunity && <p className="my-3 text-sm text-amber-800">Escolha a oportunidade no início da página para emitir e registrar a proposta.</p>}
      <button className={buttonClass} disabled={busy || !!reason || !opportunity || !canWrite} onClick={()=>void issue()}>{busy ? "Salvando e gerando PDF…" : "Salvar proposta e baixar PDF"}</button>
      <a className="ml-4 text-sm underline" target="_blank" rel="noopener noreferrer" href="https://www.consorcioservopa.com.br/vendas/grupos">Abrir vendas Servopa</a>
    </div>}
    <div className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5"><h2 className="font-semibold">Propostas registradas</h2><p className="mt-2 text-sm text-[var(--muted)]">Histórico das últimas 30 versões visíveis neste CRM. O PDF histórico preserva os dados da emissão.</p>{!history.length && <p className="mt-3 text-sm">Nenhuma proposta registrada neste módulo.</p>}{history.map(p=><div key={p.id} className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--line)] pt-3 text-sm"><div><strong>{p.nome_cliente}</strong> · versão {p.versao}<p className="text-xs text-[var(--muted)]">{new Date(p.criado_em).toLocaleString("pt-BR")}</p></div><button className="underline" onClick={()=>void downloadProposalPdf(p).catch(()=>setError("Não foi possível baixar o PDF histórico."))}>Baixar PDF</button></div>)}</div>
  </section>;
}
function NumberField({ label, value, max, onChange }: { label: string; value: number; max?: number; onChange: (value: number)=>void }) {
  return <label className="text-sm">{label}<input type="number" min="0" max={max} step="0.01" className={inputClass} value={value || ""} placeholder="0" onChange={e=>onChange(Number(e.target.value))}/></label>;
}
