/* eslint-disable @typescript-eslint/no-explicit-any */
// Orçamentos (Grão e Ether Nexus): pedido de compra/serviço → cotações com fornecedores → análise → aprovação
import { createHash, randomUUID } from "node:crypto";
// → lançamento da cotação vencedora no contas a pagar do Finanças da empresa.
// Quadro no estilo do Notion (Entrada … Aprovado → Lançado no contas a pagar), com prioridade e prazo.
// Fornecedores = cadastro de clientes/fornecedores do Finanças (financas_pessoas), com os mesmos dados.
import {
  PyDate, abort, flash, g, get, getConnection, jsonify, post, q, q1, redirect, render_template, request, route, run, sendFile, url_for,
} from "../../core/flask";
import { apagarArquivo, lerArquivo, salvarArquivo } from "../../core/arquivos";
import * as portal from "../portal";
import * as d from "../financas/dados";
import { cnpj_valido, cpf_valido } from "../financas/consulta_doc";
import { ETAPAS, NOME_ETAPA, PRIORIDADES, PRIO } from "./etapas";
import { listarSolicitacoesKanban, normalizarTelefone } from "./publicos";
import { assinaturaSolicitacao, limiteDuplicidade24h, solicitacaoDuplicadaEm24h } from "./deduplicacao";
import { ANDARES, MATERIAIS, OBRAS, URGENCIAS, jsonArray, temAndarObrigatorio } from "./solicitacao-format";
import ExcelJS from "exceljs";

// ───────────── Itens (lista da engenharia, por etapa da obra) e mapa de cotação ─────────────
// Inspirado no "mapa de cotação" dos sistemas de suprimentos de obra (Sienge) e no "bid leveling" do Procore:
// a lista de itens é a mesma para todos os fornecedores, cada um informa o preço unitário, e o sistema compara
// item a item (menor preço destacado) e no total.
function num_br(v: any): number {
  let t = String(v ?? "").trim().replace(/[R$\s]/g, "");
  if (!t) return NaN;
  if (t.includes(",")) t = t.replace(/\./g, "").replace(",", ".");
  return Number(t);
}
function celula(v: any): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "object") { if ("result" in v) return celula((v as any).result); if ("text" in v) return String((v as any).text); if ("richText" in v) return (v as any).richText.map((r: any) => r.text).join(""); }
  return String(v).trim();
}
/** Linhas de uma planilha colada (Excel/Sheets: tabulação) ou CSV. */
export function linhas_coladas(texto: string): string[][] {
  const ls = String(texto || "").replace(/\r/g, "").split("\n").filter((l) => l.trim());
  const sep = ls.some((l) => l.includes("\t")) ? "\t" : ls.some((l) => l.includes(";")) ? ";" : ",";
  return ls.map((l) => l.split(sep).map((c) => c.trim().replace(/^"|"$/g, "")));
}
export async function linhas_xlsx(buf: Uint8Array): Promise<string[][]> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(buf) as any);
  const ws = wb.worksheets[0];
  const out: string[][] = [];
  ws?.eachRow({ includeEmpty: false }, (row) => { const v = (row.values as any[]).slice(1).map(celula); if (v.some((x) => x)) out.push(v); });
  return out;
}
/** Converte as linhas em itens: reconhece o cabeçalho (Etapa, Descrição, Unidade, Quantidade, Obs) e
 *  linhas de título de etapa (só texto, sem quantidade) como subtópicos. */
export function itens_das_linhas(linhas: string[][], etapa_padrao = "") {
  if (!linhas.length) return [];
  const h = linhas[0].map((c) => c.toLowerCase());
  const acha = (re: RegExp) => h.findIndex((c) => re.test(c));
  let ix = { etapa: acha(/etapa|fase|grupo|ambiente|local|disciplina/), desc: acha(/descri|^item|material|produto|insumo|servi/), un: acha(/^un|unid|medida/), qtd: acha(/qt|quant/), obs: acha(/obs|nota|espec/) };
  let corpo = linhas;
  if (ix.desc >= 0 && (ix.qtd >= 0 || ix.un >= 0)) corpo = linhas.slice(1);
  else {
    const n = Math.max(...linhas.map((l) => l.length));
    ix = n >= 4 ? { etapa: 0, desc: 1, un: 2, qtd: 3, obs: 4 } : n === 3 ? { etapa: -1, desc: 0, un: 1, qtd: 2, obs: -1 } : n === 2 ? { etapa: -1, desc: 0, un: -1, qtd: 1, obs: -1 } : { etapa: -1, desc: 0, un: -1, qtd: -1, obs: -1 };
  }
  const itens: any[] = [];
  let atual = etapa_padrao;
  for (const l of corpo) {
    const cheias = l.filter((c) => c.trim());
    if (cheias.length === 1 && isNaN(num_br(cheias[0]))) { atual = corta(cheias[0].trim(), 120); continue; } // título de etapa
    const g = (i: number) => (i >= 0 ? (l[i] ?? "").trim() : "");
    const desc = g(ix.desc), un = g(ix.un), qs = g(ix.qtd), et = g(ix.etapa);
    if (et) atual = et;
    if (!desc) continue;
    const q = num_br(qs);
    itens.push({ etapa: corta(atual, 120), descricao: corta(desc, 300), unidade: corta(un, 20), quantidade: isNaN(q) || q <= 0 ? 1 : q, obs: corta(g(ix.obs), 300) });
  }
  return itens;
}


export { ETAPAS, NOME_ETAPA, PRIORIDADES, PRIO } from "./etapas";
const FINAIS = ["aprovado", "lancado", "cancelado"];
const OBRA_NOME: Record<string, string> = Object.fromEntries(OBRAS as readonly (readonly [string, string])[]);

function agora() { return PyDate.now().isoformat("T").slice(0, 19); }
function hoje() { return PyDate.today().isoformat(); }
function corta(s: any, n: number) { return [...String(s ?? "")].slice(0, n).join(""); }
function u(): any { const x = g().portal_user; if (!x) abort(403); return x; }

async function empresa(slug: string) {
  const base = portal.EMPRESAS_POR_SLUG[slug];
  if (!base || !(base.modulos ?? []).some((m: any) => m.id === "orcamentos")) abort(404);
  if (!(await portal.pode_ver_modulo(u(), slug, "orcamentos"))) abort(403);
  const e = (await portal.empresas_com_status()).find((x: any) => x.slug === slug)!;
  if (e.status === "inativo" && !u().admin) abort(403);
  return e;
}
async function empresasOrcamentosVisiveis() {
  const usuario = u();
  const todas = await portal.empresas_com_status();
  const visiveis = [];
  for (const slug of ["ethernexus", "grao", "worldgym"]) {
    const base = portal.EMPRESAS_POR_SLUG[slug];
    if (!base || !(base.modulos ?? []).some((m: any) => m.id === "orcamentos")) continue;
    if (!(await portal.pode_ver_modulo(usuario, slug, "orcamentos"))) continue;
    const e = todas.find((x: any) => x.slug === slug);
    if (e && (e.status !== "inativo" || usuario.admin)) visiveis.push(e);
  }
  if (!visiveis.length) abort(403);
  return visiveis;
}
async function renderQuadro(slugs: string[], empresaAtiva: any, empresasAcessiveis: any[], busca: string, prio: string, resp: number | null, incluirOutraObra: boolean, visaoGeral: boolean, filtroEmpresa: string, mostrarArquivadas = false) {
  await Promise.all(slugs.map((slug) => d.garantir_padroes(slug)));
  const [listasInternas, solicitacoes] = await Promise.all([
    Promise.all(slugs.map((slug) => listar(slug, busca, prio, resp, false, mostrarArquivadas))),
    listarSolicitacoesKanban(slugs, busca, prio, resp, incluirOutraObra, mostrarArquivadas),
  ]);
  const internas = listasInternas.flat();
  const pedidoInternoIds = internas.map((o: any) => Number(o.id)).filter((id: number) => Number.isSafeInteger(id) && id > 0);
  const pedidosInternos = pedidoInternoIds.length
    ? await q("SELECT orcamento_id, obra, obra_outro FROM orc_solicitacoes_internas WHERE orcamento_id IN (" + pedidoInternoIds.map(() => "?").join(",") + ")", pedidoInternoIds)
    : [];
  const pedidoInternoPorOrcamento = new Map(pedidosInternos.map((r: any) => [Number(r.orcamento_id), r]));
  for (const o of internas) {
    const pedido: any = pedidoInternoPorOrcamento.get(Number(o.id));
    if (pedido) o.obra_nome = pedido.obra === "outro" ? "Outra obra · " + pedido.obra_outro : (OBRA_NOME[pedido.obra] || pedido.obra);
  }
  const vinculados = new Set(solicitacoes.map((s: any) => Number(s.orcamento_id)).filter((id: number) => Number.isSafeInteger(id) && id > 0));
  const itensInternos = internas.filter((o) => !vinculados.has(Number(o.id))).map((o) => ({
    ...o, origem: "interna", obra_nome: o.obra_nome || empresasAcessiveis.find((e: any) => e.slug === o.empresa_slug)?.nome || o.empresa_slug,
    href: url_for("orcamentos.ver", { slug: o.empresa_slug, oid: o.id }),
    acao: url_for("orcamentos.etapa", { slug: o.empresa_slug, oid: o.id }),
    arquivar_acao: url_for("orcamentos.excluir", { slug: o.empresa_slug, oid: o.id }),
  }));
  const itensExternos = solicitacoes.map((s: any) => ({
    ...s,
    href: "/erp/orcamentos/solicitacoes/" + s.id,
    acao: "/erp/orcamentos/solicitacoes/" + s.id + "/etapa-kanban", arquivar_acao: "/erp/orcamentos/solicitacoes/" + s.id + "/arquivar",
  }));
  const lista = [...itensInternos, ...itensExternos];
  const ordemPrio: Record<string, number> = { critica: 0, alta: 1, normal: 2, baixa: 3 };
  lista.sort((a: any, b: any) => {
    const pa = a.prazo || "9999-12-31", pb = b.prazo || "9999-12-31";
    return pa.localeCompare(pb) || (ordemPrio[a.prioridade] ?? 4) - (ordemPrio[b.prioridade] ?? 4) || Number(b.id) - Number(a.id);
  });
  const colunas = ETAPAS.map(([k, n, c]) => ({ id: k, nome: n, cor: c, itens: lista.filter((o: any) => o.status === k) }));
  const kpi = {
    abertos: lista.filter((o: any) => !FINAIS.includes(o.status)).length,
    atrasados: lista.filter((o: any) => o.sit === "atrasado").length,
    aprovados: lista.filter((o: any) => o.status === "aprovado").length,
    lancados_valor: internas.filter((o) => o.status === "lancado").reduce((s, o) => s + (o.vencedora?.total ?? 0), 0),
  };
  const usuarios = await q("SELECT id, nome FROM portal_usuarios WHERE ativo = 1 ORDER BY nome");
  const novoUrls = Object.fromEntries(empresasAcessiveis.map((e: any) => [e.slug, url_for("orcamentos.novo", { slug: e.slug })]));
  return render_template("orcamentos/quadro.html", await ctx(empresaAtiva, "quadro", {
    colunas, busca, prio, resp, usuarios, kpi, visao_geral: visaoGeral,
    empresas_orc: empresasAcessiveis, filtro_empresa: filtroEmpresa, novo_urls: novoUrls, obras_orc: OBRAS, materiais_orc: MATERIAIS, andares_orc: ANDARES, urgencias_orc: URGENCIAS.map((x) => [x, x === "critica" ? "Crítica" : x.charAt(0).toUpperCase() + x.slice(1)]), arquivados: mostrarArquivadas, formulario_url: url_for("orc_pub.formulario", { _external: true }),
  }));
}
function csrf() { portal.checar_csrf(); }

async function orc_ou_404(slug: string, oid: number) {
  const o = await q1("SELECT * FROM orc_orcamentos WHERE id = ? AND empresa_slug = ?", [oid, slug]);
  if (!o) abort(404);
  return o;
}
async function historico(oid: number, texto: string) {
  await run("INSERT INTO orc_historico (orcamento_id, usuario_id, texto, criado_em) VALUES (?, ?, ?, ?)", [oid, u().id, corta(texto, 2000), agora()]);
  await run("UPDATE orc_orcamentos SET atualizado_em = ? WHERE id = ?", [agora(), oid]);
}

function situacao_prazo(o: any) {
  if (!o.prazo) return "sem";
  if (FINAIS.includes(o.status)) return "ok";
  if (o.prazo < hoje()) return "atrasado";
  if (o.prazo === hoje()) return "hoje";
  return "no_prazo";
}

/** Orçamentos da empresa com o resumo das cotações (quantidade, menor valor, vencedora). */
async function listar(slug: string, busca = "", prio = "", resp: number | null = null, mostrar_cancelados = false, mostrarArquivados = false) {
  let sql = "SELECT * FROM orc_orcamentos WHERE empresa_slug = ?";
  const p: any[] = [slug];
  if (!mostrar_cancelados) sql += " AND status <> 'cancelado'";
  sql += mostrarArquivados ? " AND arquivado_em IS NOT NULL" : " AND arquivado_em IS NULL";
  if (busca) { sql += " AND (titulo LIKE ? OR descricao LIKE ? OR tipo LIKE ?)"; p.push(`%${busca}%`, `%${busca}%`, `%${busca}%`); }
  if (prio && PRIO[prio]) { sql += " AND prioridade = ?"; p.push(prio); }
  if (resp) { sql += " AND responsavel_id = ?"; p.push(resp); }
  const lista = await q(sql + " ORDER BY CASE prioridade WHEN 'critica' THEN 0 WHEN 'alta' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, CASE WHEN prazo = '' THEN 1 ELSE 0 END, prazo, id DESC", p);
  const ids = lista.map((o) => o.id);
  const [cots, nomes] = await Promise.all([
    ids.length ? q(`SELECT c.orcamento_id, c.id, c.valor, c.frete, p.nome FROM orc_cotacoes c LEFT JOIN financas_pessoas p ON p.id = c.pessoa_id WHERE c.orcamento_id IN (${ids.map(() => "?").join(",")})`, ids) : Promise.resolve([]),
    q("SELECT id, nome FROM portal_usuarios"),
  ]);
  const cont = new Map<number, any>();
  if (ids.length) {
    const mk = ids.map(() => "?").join(",");
    const [an, it] = await Promise.all([
      q(`SELECT orcamento_id, COUNT(*) AS n FROM orc_anexos WHERE orcamento_id IN (${mk}) GROUP BY orcamento_id`, ids),
      q(`SELECT orcamento_id, COUNT(*) AS n, COUNT(DISTINCT etapa) AS e FROM orc_itens WHERE orcamento_id IN (${mk}) GROUP BY orcamento_id`, ids)]);
    for (const r of an) cont.set(r.orcamento_id, { ...(cont.get(r.orcamento_id) ?? {}), anexos: r.n });
    for (const r of it) cont.set(r.orcamento_id, { ...(cont.get(r.orcamento_id) ?? {}), itens: r.n, etapas: r.e });
  }
  const nm = new Map(nomes.map((r: any) => [r.id, r.nome]));
  for (const o of lista) {
    const cs = cots.filter((c: any) => c.orcamento_id === o.id);
    o.n_cot = cs.length;
    o.menor = cs.length ? Math.min(...cs.map((c: any) => Number(c.valor) + Number(c.frete))) : null;
    const v = cs.find((c: any) => c.id === o.cotacao_vencedora_id);
    o.vencedora = v ? { nome: v.nome, total: Number(v.valor) + Number(v.frete) } : null;
    o.sit = situacao_prazo(o);
    o.prio_nome = PRIO[o.prioridade]?.[0] ?? o.prioridade; o.prio_cor = PRIO[o.prioridade]?.[1] ?? "#999";
    o.resp_nome = o.responsavel_id ? (nm.get(o.responsavel_id) ?? "") : "";
    const c = cont.get(o.id) ?? {}; o.n_anexos = Number(c.anexos || 0); o.n_itens = Number(c.itens || 0); o.n_etapas = Number(c.etapas || 0);
  }
  return lista;
}

/** Fornecedor (cadastro do Finanças): reaproveita pelo CPF/CNPJ ou cria com os mesmos campos do cadastro geral. */
async function salvar_fornecedor(slug: string, f: any): Promise<number> {
  const nome = corta((f.get("f_nome") || "").trim(), 160);
  if (!nome) throw new Error("Informe o nome do fornecedor.");
  const doc = d.so_digitos(f.get("f_documento")).slice(0, 14);
  if (doc && ((doc.length === 11 && !cpf_valido(doc)) || (doc.length === 14 && !cnpj_valido(doc)) || ![11, 14].includes(doc.length))) throw new Error("CPF/CNPJ do fornecedor inválido.");
  const txt = (k: string, n = 120) => corta((f.get("f_" + k) || "").trim(), n);
  const banco = d.so_digitos(f.get("f_banco_codigo")).slice(0, 3);
  const base: Record<string, any> = {
    tipo: "fornecedor", nome, documento: doc, email: txt("email", 160).toLowerCase(), telefone: txt("telefone", 40),
    nome_fantasia: txt("nome_fantasia", 160), cep: txt("cep", 9), logradouro: txt("logradouro", 160), numero: txt("numero", 20),
    complemento: txt("complemento", 80), bairro: txt("bairro", 80), cidade: txt("cidade", 80), uf: txt("uf", 2).toUpperCase(),
    atividade: txt("atividade", 200), situacao_receita: txt("situacao_receita", 40),
    banco_codigo: banco ? banco.padStart(3, "0") : "", banco_nome: banco ? (d.NOME_BANCO[banco.padStart(3, "0")] ?? txt("banco_nome", 80)) : "",
    agencia: d.so_digitos(f.get("f_agencia")).slice(0, 6), agencia_dv: txt("agencia_dv", 2).toUpperCase(),
    conta: d.so_digitos(f.get("f_conta")).slice(0, 15), conta_dv: txt("conta_dv", 2).toUpperCase(),
    conta_tipo: f.get("f_conta_tipo") in d.CONTA_TIPOS ? f.get("f_conta_tipo") : "",
    titular_nome: txt("titular_nome", 160), titular_documento: d.so_digitos(f.get("f_titular_documento")).slice(0, 14),
    pix_tipo: f.get("f_pix_tipo") in d.PIX_TIPOS ? f.get("f_pix_tipo") : "", pix_chave: txt("pix_chave", 120), obs: txt("obs", 1000),
  };
  const ja = doc ? await q1("SELECT id FROM financas_pessoas WHERE empresa_slug = ? AND documento = ?", [slug, doc]) : null;
  const cols = Object.keys(base).filter((k) => base[k] !== "" || k === "nome");
  if (ja) { // completa o cadastro existente com o que veio preenchido
    await run(`UPDATE financas_pessoas SET ${cols.map((c) => c + " = ?").join(", ")} WHERE id = ?`, [...cols.map((c) => base[c]), ja.id]);
    return ja.id;
  }
  return (await run(`INSERT INTO financas_pessoas (${Object.keys(base).join(", ")}, empresa_slug, criado_em) VALUES (${Object.keys(base).map(() => "?").join(", ")}, ?, ?)`,
    [...Object.values(base), slug, d.agora_iso()])).lastrowid!;
}

/** Cotações com preço por item: o valor passa a ser a soma (quantidade × preço unitário). */
async function recalcular_cotacoes(oid: number) {
  for (const c of await q("SELECT id FROM orc_cotacoes WHERE orcamento_id = ?", [oid])) {
    const r = await q1("SELECT COUNT(*) AS n, SUM(p.preco_unit * i.quantidade) AS s FROM orc_precos p JOIN orc_itens i ON i.id = p.item_id WHERE p.cotacao_id = ?", [c.id]);
    if (Number(r?.n || 0) > 0) await run("UPDATE orc_cotacoes SET valor = ? WHERE id = ?", [Math.round(Number(r!.s || 0)), c.id]);
  }
}

async function ctx(e: any, ativo: string, extra: Record<string, any> = {}) {
  return {
    t: e.tema_full, empresa: e, modulos: portal.modulos_da_empresa(e), orc_ativo: ativo, ETAPAS, NOME_ETAPA, PRIORIDADES, PRIO,
    moeda: d.moeda, data_br: d.data_br, hoje_iso: hoje(), valor_campo: d.valor_campo, ...extra,
  };
}

export function registrar() {
  // ── Quadro (kanban) ──
  get("orcamentos.quadro", "/orcamentos/<slug>/", async (slug: string) => {
    const e = await empresa(slug);
    const a = request().args;
    const busca = String(a.get("q") || "").trim(), prio = String(a.get("prio") || ""), resp = a.get("resp", null, "int");
    const empresasAcessiveis = await empresasOrcamentosVisiveis();
    return renderQuadro([slug], e, empresasAcessiveis, busca, prio, resp, false, false, slug, String(a.get("arquivados") || "") === "1");
  });

  // Quadro consolidado: todas as obras e pedidos "Outra obra" na mesma trilha.
  get("orcamentos.geral", "/orcamentos/geral", async () => {
    const empresasAcessiveis = await empresasOrcamentosVisiveis();
    const args = request().args;
    const filtro = String(args.get("empresa") || "todas");
    const empresaSelecionada = filtro === "todas" ? null : empresasAcessiveis.find((e: any) => e.slug === filtro);
    if (filtro !== "todas" && !empresaSelecionada) abort(403);
    const escopo = empresaSelecionada ? [empresaSelecionada] : empresasAcessiveis;
    const empresaAtiva = empresaSelecionada || empresasAcessiveis[0];
    const busca = String(args.get("q") || "").trim();
    const prio = String(args.get("prio") || "");
    const resp = args.get("resp", null, "int");
    return renderQuadro(
      escopo.map((e: any) => e.slug), empresaAtiva, empresasAcessiveis, busca, prio, resp,
      !empresaSelecionada, true, filtro, String(args.get("arquivados") || "") === "1",
    );
  });

  // ── Lista (tabela) ──
  get("orcamentos.lista", "/orcamentos/<slug>/lista", async (slug: string) => {
    const e = await empresa(slug);
    const a = request().args;
    const busca = String(a.get("q") || "").trim(), prio = String(a.get("prio") || ""), st = String(a.get("status") || "");
    let lista = await listar(slug, busca, prio, null, st === "cancelado");
    if (st) lista = lista.filter((o) => o.status === st);
    return render_template("orcamentos/lista.html", await ctx(e, "lista", { lista, busca, prio, st }));
  });

  // Cria um orçamento interno com os mesmos dados do formulário externo.
  post("orcamentos.novo", "/orcamentos/<slug>/novo", async (slug: string) => {
    await empresa(slug);
    csrf();
    const f = request().form;
    const nome = String(f.get("contato_nome") || "").trim().slice(0, 160);
    const email = String(f.get("contato_email") || "").trim().toLowerCase().slice(0, 200);
    const telefone = normalizarTelefone(String(f.get("contato_telefone") || ""));
    const obra = String(f.get("obra") || "");
    const obraOutro = obra === "outro" ? String(f.get("obra_outro") || "").trim() : "";
    const itens = String(f.get("itens_quantidades") || "").trim();
    const materiais = Array.from(new Set(f.getlist("materiais").filter((x) => MATERIAIS.includes(x))));
    const materialOutro = materiais.includes("Outro") ? String(f.get("material_outro") || "").trim() : "";
    const andares = obra === "ethernexus" ? Array.from(new Set(f.getlist("andares").filter((x) => ANDARES.includes(x)))) : [];
    const prazo = String(f.get("prazo_desejado") || "").trim();
    const prazoExplicacao = String(f.get("prazo_explicacao") || "").trim();
    const urgencia = String(f.get("urgencia") || "");
    const loja = String(f.get("loja_recomendada") || "").trim();
    const observacoes = String(f.get("observacoes") || "").trim();
    const whatsappOptIn = f.get("whatsapp_opt_in") === "1";
    const dataISO = /^\d{4}-\d{2}-\d{2}$/.test(prazo) ? new Date(prazo + "T00:00:00Z") : null;
    const parseData = !!dataISO && !Number.isNaN(dataISO.getTime()) && dataISO.toISOString().slice(0, 10) === prazo;
    if (!nome || !telefone || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
        !["ethernexus", "grao", "worldgym", "outro"].includes(obra) || (obra !== "outro" && slug !== obra) ||
        (obra === "outro" && !obraOutro) || !itens || !materiais.length ||
        (materiais.includes("Outro") && !materialOutro) || !temAndarObrigatorio(obra, andares) ||
        !parseData || !URGENCIAS.includes(urgencia)) {
      flash("Revise os campos obrigatórios da solicitação.", "erro");
      return redirect("/erp/orcamentos/geral");
    }
    const uploads = (request().files.get("anexos") || []).filter((a: any) => a.filename && a.size > 0);
    if (uploads.some((a: any) => a.size > 15 * 1024 * 1024)) {
      flash("Cada arquivo pode ter até 15 MB.", "erro");
      return redirect("/erp/orcamentos/geral");
    }
    const anexos = uploads.map((arquivo: any) => {
      const bytes = Buffer.from(arquivo.read());
      const nomeArquivo = String(arquivo.filename).slice(0, 200);
      const tipo = arquivo.mimetype || "application/octet-stream";
      return { bytes, nome: nomeArquivo, tipo, tamanho: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
    });
    if (anexos.reduce((total, a) => total + a.tamanho, 0) > 48 * 1024 * 1024) {
      flash("Os arquivos podem somar até 48 MB por solicitação.", "erro");
      return redirect("/erp/orcamentos/geral");
    }
    const entradaAssinatura = {
      contato: { nome, telefone, email, whatsapp_opt_in: whatsappOptIn },
      pedido: {
        obra, obra_outro: obraOutro, itens_quantidades: itens, materiais, material_outro: materialOutro, andares,
        prazo_desejado: prazo, prazo_explicacao: prazoExplicacao, urgencia,
        loja_recomendada: loja, observacoes,
      },
      anexos,
    };
    const assinatura = assinaturaSolicitacao(entradaAssinatura);
    const st = NOME_ETAPA[f.get("status")] ? String(f.get("status")) : "entrada";
    const titulo = itens.split("\n")[0].trim().slice(0, 200) || "Solicitação de orçamento";
    const now = agora();
    const criadoEm = new Date().toISOString().slice(0, 19).replace("T", " ");
    const c = await getConnection();
    let oid = 0;
    let duplicada = false;
    try {
      const inserted = await c.execute(
        "INSERT INTO orc_orcamentos (empresa_slug, titulo, descricao, tipo, prioridade, prazo, status, responsavel_id, criado_por, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [slug, titulo, itens, materiais.join(", ").slice(0, 80), urgencia, prazo, st, u().id, u().id, now, now]);
      oid = Number(inserted.lastrowid);
      duplicada = await solicitacaoDuplicadaEm24h(c, [{ hash: assinatura, entrada: entradaAssinatura }], limiteDuplicidade24h());
      if (duplicada) {
        await c.rollback();
      } else {
        await c.execute(
          "INSERT INTO orc_solicitacoes_internas (orcamento_id, contato_nome, contato_telefone, contato_email, whatsapp_opt_in, obra, obra_outro, itens_quantidades, materiais, material_outro, andares, prazo_desejado, prazo_explicacao, urgencia, loja_recomendada, observacoes, solicitacao_hash, criado_em) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          [oid, nome, telefone, email, whatsappOptIn, obra, obraOutro, itens, materiais, materialOutro, andares, prazo, prazoExplicacao, urgencia, loja, observacoes, assinatura, criadoEm]);
        for (const a of anexos) {
          const caminho = "orcamentos/" + oid + "/solicitacao-" + randomUUID();
          await c.execute("INSERT INTO erp_arquivos (caminho, conteudo, tipo, tamanho) VALUES (?, ?, ?, ?)", [caminho, a.bytes, a.tipo, a.tamanho]);
          await c.execute("INSERT INTO orc_anexos (orcamento_id, cotacao_id, nome, tipo, tamanho, caminho, usuario_id, criado_em) VALUES (?, NULL, ?, ?, ?, ?, ?, ?)",
            [oid, a.nome, a.tipo, a.tamanho, caminho, u().id, now]);
        }
        await c.commit();
      }
    } catch (e) {
      await c.rollback();
      throw e;
    } finally { await c.close(); }
    if (duplicada) {
      flash("Este mesmo pedido já foi recebido nas últimas 24 horas.", "erro");
      return redirect("/erp/orcamentos/geral");
    }
    await historico(oid, "Solicitação interna criada.");
    flash("Solicitação registrada no Kanban.", "ok");
    return redirect(url_for("orcamentos.ver", { slug, oid }));
  });
  // ── Detalhe ──
  get("orcamentos.ver", "/orcamentos/<slug>/<int:oid>", async (slug: string, oid: number) => {
    const e = await empresa(slug);
    const o = await orc_ou_404(slug, oid);
    const [cots, anexos, hist, usuarios, categorias, centros, contas, fornecedores] = await Promise.all([
      q("SELECT c.*, p.nome, p.nome_fantasia, p.documento, p.email, p.telefone, p.cidade, p.uf, p.banco_codigo, p.banco_nome, p.agencia, p.agencia_dv, p.conta, p.conta_dv, p.pix_tipo, p.pix_chave " +
        "FROM orc_cotacoes c LEFT JOIN financas_pessoas p ON p.id = c.pessoa_id WHERE c.orcamento_id = ? ORDER BY (c.valor + c.frete), c.id", [oid]),
      q("SELECT id, cotacao_id, nome, tamanho, criado_em FROM orc_anexos WHERE orcamento_id = ? ORDER BY id", [oid]),
      q("SELECT h.*, u.nome AS autor FROM orc_historico h LEFT JOIN portal_usuarios u ON u.id = h.usuario_id WHERE h.orcamento_id = ? ORDER BY h.id DESC", [oid]),
      q("SELECT id, nome FROM portal_usuarios WHERE ativo = 1 ORDER BY nome"),
      d.categorias(slug, "despesa"), d.centros(slug), d.contas(slug, true),
      q("SELECT id, nome, documento FROM financas_pessoas WHERE empresa_slug = ? AND ativo = 1 AND tipo IN ('fornecedor', 'ambos') ORDER BY nome", [slug]),
    ]);
    const pedidoInternoRaw = await q1("SELECT * FROM orc_solicitacoes_internas WHERE orcamento_id = ?", [oid]);
    const pedido_interno = pedidoInternoRaw ? {
      ...pedidoInternoRaw,
      obra_nome: pedidoInternoRaw.obra === "outro" ? "Outra obra · " + pedidoInternoRaw.obra_outro : (OBRA_NOME[pedidoInternoRaw.obra] || pedidoInternoRaw.obra),
      materiais: jsonArray(pedidoInternoRaw.materiais),
      andares: jsonArray(pedidoInternoRaw.andares),
      prazo_desejado_br: d.data_br(pedidoInternoRaw.prazo_desejado),
    } : null;
    const menor = cots.length ? Math.min(...cots.map((c: any) => Number(c.valor) + Number(c.frete))) : 0;
    for (const c of cots) {
      c.total = Number(c.valor) + Number(c.frete);
      c.dif = c.total - menor;
      c.anexos = anexos.filter((a: any) => a.cotacao_id === c.id);
      c.vencedora = c.id === o.cotacao_vencedora_id;
    }
    // Itens por etapa e mapa de cotação (preço unitário de cada fornecedor por item)
    const itens = await q("SELECT * FROM orc_itens WHERE orcamento_id = ? ORDER BY ordem, id", [oid]);
    const precos = itens.length && cots.length ? await q(`SELECT * FROM orc_precos WHERE cotacao_id IN (${cots.map(() => "?").join(",")})`, cots.map((c: any) => c.id)) : [];
    const pm = new Map(precos.map((p: any) => [`${p.cotacao_id}_${p.item_id}`, Number(p.preco_unit)]));
    const etapas: any[] = [];
    let melhor_comb = 0, itens_cotados = 0;
    for (const it of itens) {
      it.precos = cots.map((c: any) => { const p = pm.get(`${c.id}_${it.id}`); return p ? { unit: p, total: Math.round(p * Number(it.quantidade)) } : null; });
      const vals = it.precos.filter(Boolean).map((p: any) => p.total);
      it.min = vals.length ? Math.min(...vals) : null;
      if (it.min !== null) { melhor_comb += it.min; itens_cotados++; }
      let e = etapas.find((x) => x.nome === it.etapa);
      if (!e) etapas.push(e = { nome: it.etapa, itens: [], subtot: cots.map(() => 0) });
      e.itens.push(it);
      it.precos.forEach((p: any, i: number) => { if (p) e.subtot[i] += p.total; });
    }
    const mapa = { etapas, melhor_comb, itens_cotados, tem_precos: precos.length > 0,
      totais: cots.map((c: any) => itens.reduce((s2: number, it: any) => s2 + (pm.has(`${c.id}_${it.id}`) ? Math.round(pm.get(`${c.id}_${it.id}`)! * Number(it.quantidade)) : 0), 0)),
      completos: cots.map((c: any) => itens.every((it: any) => pm.has(`${c.id}_${it.id}`))) };
    const inteiras = mapa.totais.filter((v: number, i: number) => v > 0 && mapa.completos[i]);
    (mapa as any).melhor_inteira = inteiras.length ? Math.min(...inteiras) : 0;
    o.sit = situacao_prazo(o);
    const lancs = o.lancamento_ids ? await q(`SELECT id, descricao, valor, vencimento FROM financas_lancamentos WHERE id IN (${String(o.lancamento_ids).split(",").filter(Boolean).map(() => "?").join(",") || "0"})`,
      String(o.lancamento_ids).split(",").filter(Boolean).map(Number)) : [];
    return render_template("orcamentos/orcamento.html", await ctx(e, "quadro", {
      o, pedido_interno, cots, menor, anexos: anexos.filter((a: any) => !a.cotacao_id),
      arquivos: anexos.map((a: any) => ({ ...a, fornecedor: a.cotacao_id ? (cots.find((c: any) => c.id === a.cotacao_id)?.nome ?? "") : "" })).reverse(), itens, mapa, n_etapas_nomes: [...new Set(itens.map((i: any) => i.etapa).filter(Boolean))], hist, usuarios, categorias, centros, contas, fornecedores, lancs,
      venc: cots.find((c: any) => c.vencedora) ?? null, FORMAS: d.FORMAS, BANCOS: d.BANCOS, CONTA_TIPOS: d.CONTA_TIPOS, PIX_TIPOS: d.PIX_TIPOS,
    }));
  });

  // ── Editar dados do orçamento / mudar etapa ──
  post("orcamentos.salvar", "/orcamentos/<slug>/<int:oid>/salvar", async (slug: string, oid: number) => {
    await empresa(slug);
    csrf();
    const o = await orc_ou_404(slug, oid);
    const f = request().form;
    const titulo = corta((f.get("titulo") || "").trim(), 200) || o.titulo;
    const prio = PRIO[f.get("prioridade")] ? f.get("prioridade") : o.prioridade;
    const prazo = f.has("prazo") ? (d.data_valida(f.get("prazo"), "") || "") : o.prazo;
    const resp = f.get("responsavel_id", null, "int") || o.responsavel_id;
    const mud: string[] = [];
    if (titulo !== o.titulo) mud.push("título");
    if (prio !== o.prioridade) mud.push(`prioridade ${PRIO[prio][0]}`);
    if (prazo !== o.prazo) mud.push(prazo ? `prazo ${d.data_br(prazo)}` : "sem prazo");
    if (resp !== o.responsavel_id) mud.push("responsável");
    await run("UPDATE orc_orcamentos SET titulo = ?, descricao = ?, tipo = ?, prioridade = ?, prazo = ?, responsavel_id = ? WHERE id = ?",
      [titulo, corta((f.get("descricao") ?? o.descricao).trim(), 5000), corta((f.get("tipo") ?? o.tipo).trim(), 80), prio, prazo, resp, oid]);
    if (mud.length) await historico(oid, `Alterado: ${mud.join(", ")}`);
    flash("Orçamento atualizado.", "ok");
    return redirect(url_for("orcamentos.ver", { slug, oid }));
  });

  post("orcamentos.etapa", "/orcamentos/<slug>/<int:oid>/etapa", async (slug: string, oid: number) => {
    await empresa(slug);
    csrf();
    const o = await orc_ou_404(slug, oid);
    const novo = String(request().form.get("status") || "");
    const fetch_ = request().headers.get("x-requested-with") === "fetch";
    const erro = (m: string) => fetch_ ? jsonify({ ok: false, msg: m }) : (flash(m, "erro"), redirect(url_for("orcamentos.ver", { slug, oid })));
    if (!NOME_ETAPA[novo] && novo !== "cancelado") return erro("Etapa inválida.");
    if (o.status === "lancado") return erro("Este orçamento já foi lançado no contas a pagar.");
    if (novo === "lancado") return erro("Use “Gerar contas a pagar” dentro do orçamento para lançar.");
    const pedidoExterno = await q1("SELECT cotacao_escolhida_id FROM orc_pub_solicitacoes WHERE orcamento_id = ?", [oid]);
    if (pedidoExterno && novo === "aprovado" && !pedidoExterno.cotacao_escolhida_id) return erro("O cliente precisa escolher uma proposta pelo link antes da aprovação.");
    if (novo === "aprovado" && !o.cotacao_vencedora_id) return erro("Escolha a cotação vencedora antes de aprovar.");
    await run("UPDATE orc_orcamentos SET status = ?, aprovado_em = CASE WHEN ? = 'aprovado' THEN ? ELSE aprovado_em END WHERE id = ?", [novo, novo, agora(), oid]);
    await historico(oid, `Etapa: ${NOME_ETAPA[o.status] ?? o.status} → ${NOME_ETAPA[novo] ?? "Cancelado"}`);
    if (fetch_) return jsonify({ ok: true });
    return redirect(url_for("orcamentos.ver", { slug, oid }));
  });

  // ── Cotações ──
  post("orcamentos.cotacao", "/orcamentos/<slug>/<int:oid>/cotacao", async (slug: string, oid: number) => {
    await empresa(slug);
    csrf();
    const o = await orc_ou_404(slug, oid);
    const f = request().form;
    const volta = url_for("orcamentos.ver", { slug, oid }) + "#cotacoes";
    if (o.status === "lancado") { flash("Orçamento já lançado: não dá para alterar as cotações.", "erro"); return redirect(volta); }
    if (await q1("SELECT 1 AS x FROM orc_pub_solicitacoes WHERE orcamento_id = ?", [oid])) {
      flash("Este orçamento pertence a uma solicitação externa. Gerencie as propostas no detalhe do pedido para preservar o que o cliente vê.", "erro");
      return redirect(volta);
    }
    let pid: number | null = null;
    try {
      pid = f.get("pessoa_id") === "novo" ? await salvar_fornecedor(slug, f) : await q1("SELECT id FROM financas_pessoas WHERE id = ? AND empresa_slug = ?", [f.get("pessoa_id", null, "int"), slug]).then((r) => r?.id ?? null);
    } catch (ex: any) { flash(ex.message, "erro"); return redirect(volta); }
    if (!pid) { flash("Escolha ou cadastre o fornecedor.", "erro"); return redirect(volta); }
    const valor = d.para_centavos(f.get("valor")) || 0;
    if (valor <= 0) { flash("Informe o valor da cotação.", "erro"); return redirect(volta); }
    const cid = f.get("id", null, "int");
    const campos = [pid, valor, d.para_centavos(f.get("frete")) || 0, corta((f.get("prazo_entrega") || "").trim(), 80), d.data_valida(f.get("validade"), "") || "",
      d.FORMAS.includes(f.get("forma_pagamento")) ? f.get("forma_pagamento") : "", Math.max(1, Math.min(120, f.get("parcelas", 1, "int") || 1)),
      d.data_valida(f.get("primeiro_venc"), "") || "", Math.max(1, Math.min(365, f.get("intervalo_dias", 30, "int") || 30)), corta((f.get("obs") || "").trim(), 2000)];
    let cotid = cid;
    if (cid && await q1("SELECT 1 AS x FROM orc_cotacoes WHERE id = ? AND orcamento_id = ?", [cid, oid])) {
      await run("UPDATE orc_cotacoes SET pessoa_id = ?, valor = ?, frete = ?, prazo_entrega = ?, validade = ?, forma_pagamento = ?, parcelas = ?, primeiro_venc = ?, intervalo_dias = ?, obs = ? WHERE id = ?", [...campos, cid]);
      await historico(oid, `Cotação alterada: ${(await q1("SELECT nome FROM financas_pessoas WHERE id = ?", [pid]))?.nome} · ${d.moeda(valor)}`);
    } else {
      cotid = (await run("INSERT INTO orc_cotacoes (orcamento_id, pessoa_id, valor, frete, prazo_entrega, validade, forma_pagamento, parcelas, primeiro_venc, intervalo_dias, obs, criado_por, criado_em) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", [oid, ...campos, u().id, agora()])).lastrowid!;
      await historico(oid, `Cotação recebida: ${(await q1("SELECT nome FROM financas_pessoas WHERE id = ?", [pid]))?.nome} · ${d.moeda(valor)}`);
      if (["entrada", "solicitar", "solicitado", "aguardando"].includes(o.status)) await run("UPDATE orc_orcamentos SET status = 'recebido' WHERE id = ?", [oid]);
    }
    for (const a of (request().files.get("anexos") ?? []).filter((x: any) => x && x.filename && x.size > 0 && x.size <= 15 * 1024 * 1024)) {
      const caminho = `orcamentos/${oid}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      await salvarArquivo(caminho, a.read(), a.mimetype || "application/octet-stream");
      await run("INSERT INTO orc_anexos (orcamento_id, cotacao_id, nome, tipo, tamanho, caminho, usuario_id, criado_em) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        [oid, cotid, corta(a.filename, 200), a.mimetype || "", a.size, caminho, u().id, agora()]);
    }
    flash("Cotação salva.", "ok");
    return redirect(volta);
  });

  post("orcamentos.cotacao_acao", "/orcamentos/<slug>/<int:oid>/cotacao/<int:cid>/<any(vencedora, excluir):acao>", async (slug: string, oid: number, cid: number, acao: string) => {
    await empresa(slug);
    csrf();
    const o = await orc_ou_404(slug, oid);
    const c = await q1("SELECT c.*, p.nome FROM orc_cotacoes c LEFT JOIN financas_pessoas p ON p.id = c.pessoa_id WHERE c.id = ? AND c.orcamento_id = ?", [cid, oid]);
    const volta = url_for("orcamentos.ver", { slug, oid }) + "#cotacoes";
    if (!c) abort(404);
    if (o.status === "lancado") { flash("Orçamento já lançado no contas a pagar.", "erro"); return redirect(volta); }
    if (await q1("SELECT 1 AS x FROM orc_pub_solicitacoes WHERE orcamento_id = ?", [oid])) {
      flash("A escolha de proposta de um pedido externo deve ser registrada pelo cliente no link privado.", "erro");
      return redirect(volta);
    }
    if (acao === "excluir") {
      await run("DELETE FROM orc_anexos WHERE cotacao_id = ?", [cid]);
      await run("DELETE FROM orc_cotacoes WHERE id = ?", [cid]);
      if (o.cotacao_vencedora_id === cid) await run("UPDATE orc_orcamentos SET cotacao_vencedora_id = NULL WHERE id = ?", [oid]);
      await historico(oid, `Cotação excluída: ${c.nome}`);
      flash("Cotação excluída.", "ok");
    } else {
      await run("UPDATE orc_orcamentos SET cotacao_vencedora_id = ?, status = 'aprovado', aprovado_em = ?, obs_aprovacao = ? WHERE id = ?",
        [cid, agora(), corta((request().form.get("motivo") || "").trim(), 1000), oid]);
      await historico(oid, `Aprovado: ${c.nome} · ${d.moeda(Number(c.valor) + Number(c.frete))}${request().form.get("motivo") ? ` — ${request().form.get("motivo")}` : ""}`);
      flash(`Cotação de ${c.nome} aprovada. Agora gere o lançamento no contas a pagar.`, "ok");
      return redirect(url_for("orcamentos.ver", { slug, oid }) + "#lancar");
    }
    return redirect(volta);
  });

  // ── Gerar contas a pagar com a cotação vencedora ──
  post("orcamentos.lancar", "/orcamentos/<slug>/<int:oid>/lancar", async (slug: string, oid: number) => {
    await empresa(slug);
    csrf();
    const volta = url_for("orcamentos.ver", { slug, oid }) + "#lancar";
    const f = request().form;
    const n = Math.max(1, Math.min(120, f.get("parcelas", 1, "int") || 1));
    const intervalo = Math.max(1, Math.min(365, f.get("intervalo_dias", 30, "int") || 30));
    const primeiro = d.data_valida(f.get("primeiro_venc"), "");
    if (!primeiro) { flash("Informe o vencimento da 1ª parcela.", "erro"); return redirect(volta); }
    const tx = await getConnection();
    let total = 0;
    try {
      const o = (await tx.execute("SELECT * FROM orc_orcamentos WHERE id = ? AND empresa_slug = ? FOR UPDATE", [oid, slug])).fetchone();
      if (!o) { await tx.rollback(); abort(404); }
      if (o.status === "lancado") {
        await tx.rollback();
        flash("Este orçamento já foi lançado.", "erro");
        return redirect(volta);
      }
      if (o.status !== "aprovado") {
        await tx.rollback();
        flash("O orçamento precisa estar na etapa Aprovado antes de gerar o contas a pagar.", "erro");
        return redirect(volta);
      }
      const pedidoExterno = (await tx.execute("SELECT id, cotacao_escolhida_id FROM orc_pub_solicitacoes WHERE orcamento_id = ? FOR UPDATE", [oid])).fetchone();
      if (pedidoExterno && (!pedidoExterno.cotacao_escolhida_id || Number(pedidoExterno.cotacao_escolhida_id) !== Number(o.cotacao_vencedora_id))) {
        await tx.rollback();
        flash("A cotação precisa ser a escolhida pelo cliente no link de acompanhamento.", "erro");
        return redirect(volta);
      }
      const quote = o.cotacao_vencedora_id ? (await tx.execute("SELECT * FROM orc_cotacoes WHERE id = ? AND orcamento_id = ?", [o.cotacao_vencedora_id, oid])).fetchone() : null;
      if (!quote) {
        await tx.rollback();
        flash("Escolha a cotação vencedora antes.", "erro");
        return redirect(volta);
      }
      const fornecedor = (await tx.execute("SELECT id FROM financas_pessoas WHERE id = ? AND empresa_slug = ?", [quote.pessoa_id, slug])).fetchone();
      if (!fornecedor) {
        await tx.rollback();
        flash("O fornecedor da cotação não está cadastrado para esta obra.", "erro");
        return redirect(volta);
      }
      total = d.para_centavos(f.get("valor")) || (Number(quote.valor) + Number(quote.frete));
      if (total <= 0) {
        await tx.rollback();
        flash("O valor do lançamento precisa ser maior que zero.", "erro");
        return redirect(volta);
      }
      const cat = (await tx.execute("SELECT id FROM financas_categorias WHERE id = ? AND empresa_slug = ? AND tipo = 'despesa'", [f.get("categoria_id", null, "int"), slug])).fetchone();
      const centro = (await tx.execute("SELECT id FROM financas_centros WHERE id = ? AND empresa_slug = ?", [f.get("centro_id", null, "int"), slug])).fetchone();
      const conta = (await tx.execute("SELECT id FROM financas_contas WHERE id = ? AND empresa_slug = ?", [f.get("conta_id", null, "int"), slug])).fetchone();
      const desc = corta((f.get("descricao") || `Orçamento #${oid} — ${o.titulo}`).trim(), 200);
      const base = Math.floor(total / n);
      const grupo = n > 1 ? `orc${oid}` : "";
      const ids: number[] = [];
      const a = d.agora_iso();
      for (let i = 0; i < n; i++) {
        const venc = intervalo === 30 ? d.somar_meses(primeiro, i).isoformat() : PyDate.fromisoformat(primeiro).addDays(intervalo * i).isoformat();
        const valor = base + (i === 0 ? total - base * n : 0);
        const inserted = await tx.execute(
          "INSERT INTO financas_lancamentos (empresa_slug, tipo, descricao, pessoa_id, categoria_id, centro_id, conta_id, valor, competencia, vencimento, previsao, " +
          "forma_pagamento, documento, obs, parcela, parcelas, grupo, criado_por, criado_em, atualizado_em) VALUES (?, 'pagar', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          [slug, n > 1 ? `${desc} (${i + 1}/${n})` : desc, quote.pessoa_id, cat?.id ?? null, centro?.id ?? null, conta?.id ?? null, valor, venc, venc, venc,
            quote.forma_pagamento || "", `ORC-${oid}`, `Gerado pelo orçamento #${oid} (cotação aprovada).`, i + 1, n, grupo, u().id, a, a]);
        if (inserted.lastrowid) ids.push(Number(inserted.lastrowid));
      }
      await tx.execute("UPDATE orc_orcamentos SET status = 'lancado', lancado_em = ?, lancamento_ids = ?, atualizado_em = ? WHERE id = ?", [agora(), ids.join(","), agora(), oid]);
      await tx.execute("INSERT INTO orc_historico (orcamento_id, usuario_id, texto, criado_em) VALUES (?, ?, ?, ?)",
        [oid, u().id, corta(`Lançado no contas a pagar: ${n} parcela(s), total ${d.moeda(total)}`, 2000), agora()]);
      if (pedidoExterno) {
        await tx.execute("UPDATE orc_pub_solicitacoes SET kanban_status = 'lancado', status_interno = 'encerrado', etapa_publica = 'encerrado', atualizado_em = ? WHERE id = ?", [agora(), pedidoExterno.id]);
        await tx.execute("INSERT INTO orc_pub_eventos (solicitacao_id, autor_id, tipo, texto, compartilhado, criado_em) VALUES (?, ?, 'etapa', 'Lançado no contas a pagar', true, ?)",
          [pedidoExterno.id, u().id, agora()]);
      }
      await tx.commit();
    } catch (e) {
      await tx.rollback();
      throw e;
    } finally { await tx.close(); }
    flash(`Contas a pagar gerado: ${n} parcela(s) de ${d.moeda(total)} no total.`, "ok");
    return redirect(url_for("orcamentos.ver", { slug, oid }));
  });

  // ── Comentário / anexos do orçamento ──
  post("orcamentos.comentar", "/orcamentos/<slug>/<int:oid>/comentar", async (slug: string, oid: number) => {
    await empresa(slug);
    csrf();
    await orc_ou_404(slug, oid);
    const texto = (request().form.get("texto") || "").trim();
    const arqs = (request().files.get("anexos") ?? []).filter((x: any) => x && x.filename && x.size > 0 && x.size <= 15 * 1024 * 1024);
    for (const a of arqs) {
      const caminho = `orcamentos/${oid}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      await salvarArquivo(caminho, a.read(), a.mimetype || "application/octet-stream");
      await run("INSERT INTO orc_anexos (orcamento_id, cotacao_id, nome, tipo, tamanho, caminho, usuario_id, criado_em) VALUES (?, NULL, ?, ?, ?, ?, ?, ?)",
        [oid, corta(a.filename, 200), a.mimetype || "", a.size, caminho, u().id, agora()]);
    }
    if (texto || arqs.length) await historico(oid, (texto ? texto : "") + (arqs.length ? `${texto ? "\n" : ""}📎 ${arqs.map((a: any) => a.filename).join(", ")}` : ""));
    return redirect(url_for("orcamentos.ver", { slug, oid }) + "#historico");
  });

  get("orcamentos.anexo", "/orcamentos/<slug>/<int:oid>/anexo/<int:aid>", async (slug: string, oid: number, aid: number) => {
    await empresa(slug);
    await orc_ou_404(slug, oid);
    const a = await q1("SELECT * FROM orc_anexos WHERE id = ? AND orcamento_id = ?", [aid, oid]);
    if (!a) abort(404);
    const dados = await lerArquivo(a.caminho);
    if (!dados) abort(404);
    return sendFile(dados, { download_name: a.nome, mimetype: a.tipo || "application/octet-stream", as_attachment: !/^(application\/pdf|image\/)/.test(a.tipo || "") });
  });

  // ── Itens (lista de materiais/serviços por etapa) ──
  post("orcamentos.itens_importar", "/orcamentos/<slug>/<int:oid>/itens/importar", async (slug: string, oid: number) => {
    await empresa(slug);
    csrf();
    const o = await orc_ou_404(slug, oid);
    const volta = url_for("orcamentos.ver", { slug, oid }) + "#itens";
    if (o.status === "lancado") { flash("Orçamento já lançado.", "erro"); return redirect(volta); }
    const f = request().form;
    const etapa = corta((f.get("etapa") || "").trim(), 120);
    let linhas: string[][] = [];
    const arq = request().file("planilha");
    try {
      if (arq && arq.filename && arq.size) {
        const nome = arq.filename.toLowerCase();
        if (nome.endsWith(".xlsx")) linhas = await linhas_xlsx(arq.read());
        else if (nome.endsWith(".csv") || nome.endsWith(".txt")) linhas = linhas_coladas(Buffer.from(arq.read()).toString("utf8"));
        else { flash("Envie a planilha em .xlsx ou .csv (ou cole as linhas do Excel).", "erro"); return redirect(volta); }
        // a planilha também fica nos arquivos do orçamento
        const caminho = `orcamentos/${oid}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        await salvarArquivo(caminho, arq.read(), arq.mimetype || "application/octet-stream");
        await run("INSERT INTO orc_anexos (orcamento_id, cotacao_id, nome, tipo, tamanho, caminho, usuario_id, criado_em) VALUES (?, NULL, ?, ?, ?, ?, ?, ?)",
          [oid, corta(arq.filename, 200), arq.mimetype || "", arq.size, caminho, u().id, agora()]);
      } else linhas = linhas_coladas(f.get("colar") || "");
    } catch (ex: any) { flash(`Não consegui ler a planilha: ${ex?.message ?? ex}`, "erro"); return redirect(volta); }
    const itens = itens_das_linhas(linhas, etapa);
    if (!itens.length) { flash("Nenhum item encontrado. Use colunas Etapa, Descrição, Unidade e Quantidade (ou cole direto do Excel).", "erro"); return redirect(volta); }
    const base = Number((await q1("SELECT COALESCE(MAX(ordem), 0) AS m FROM orc_itens WHERE orcamento_id = ?", [oid]))?.m || 0);
    let i = 0;
    for (const it of itens) await run("INSERT INTO orc_itens (orcamento_id, etapa, descricao, unidade, quantidade, obs, ordem) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [oid, it.etapa, it.descricao, it.unidade, it.quantidade, it.obs, base + ++i]);
    const ets = new Set(itens.map((x) => x.etapa).filter(Boolean));
    await historico(oid, `Lista importada: ${itens.length} item(ns)${ets.size ? ` em ${ets.size} etapa(s)` : ""}`);
    flash(`${itens.length} item(ns) importado(s)${ets.size ? ` em ${ets.size} etapa(s)` : ""}.`, "ok");
    return redirect(volta);
  });

  post("orcamentos.item", "/orcamentos/<slug>/<int:oid>/itens/salvar", async (slug: string, oid: number) => {
    await empresa(slug);
    csrf();
    const o = await orc_ou_404(slug, oid);
    const volta = url_for("orcamentos.ver", { slug, oid }) + "#itens";
    if (o.status === "lancado") return redirect(volta);
    const f = request().form;
    const desc = corta((f.get("descricao") || "").trim(), 300);
    if (!desc) { flash("Informe a descrição do item.", "erro"); return redirect(volta); }
    const qtd = num_br(f.get("quantidade"));
    const vals = [corta((f.get("etapa") || "").trim(), 120), desc, corta((f.get("unidade") || "").trim(), 20), isNaN(qtd) || qtd <= 0 ? 1 : qtd, corta((f.get("obs") || "").trim(), 300)];
    const iid = f.get("id", null, "int");
    if (iid) await run("UPDATE orc_itens SET etapa = ?, descricao = ?, unidade = ?, quantidade = ?, obs = ? WHERE id = ? AND orcamento_id = ?", [...vals, iid, oid]);
    else await run("INSERT INTO orc_itens (orcamento_id, etapa, descricao, unidade, quantidade, obs, ordem) VALUES (?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(ordem), 0) + 1 FROM orc_itens WHERE orcamento_id = ?))", [oid, ...vals, oid]);
    await recalcular_cotacoes(oid);
    return redirect(volta);
  });

  post("orcamentos.item_excluir", "/orcamentos/<slug>/<int:oid>/itens/excluir", async (slug: string, oid: number) => {
    await empresa(slug);
    csrf();
    const o = await orc_ou_404(slug, oid);
    const volta = url_for("orcamentos.ver", { slug, oid }) + "#itens";
    if (o.status === "lancado") return redirect(volta);
    const f = request().form;
    if (f.get("tudo") === "1") { await run("DELETE FROM orc_itens WHERE orcamento_id = ?", [oid]); await historico(oid, "Lista de itens apagada"); }
    else if (f.has("etapa_nome")) { await run("DELETE FROM orc_itens WHERE orcamento_id = ? AND etapa = ?", [oid, f.get("etapa_nome")]); }
    else await run("DELETE FROM orc_itens WHERE id = ? AND orcamento_id = ?", [f.get("id", null, "int"), oid]);
    await recalcular_cotacoes(oid);
    return redirect(volta);
  });

  // ── Mapa de cotação: preços unitários de cada fornecedor por item ──
  post("orcamentos.mapa", "/orcamentos/<slug>/<int:oid>/mapa", async (slug: string, oid: number) => {
    await empresa(slug);
    csrf();
    const o = await orc_ou_404(slug, oid);
    const volta = url_for("orcamentos.ver", { slug, oid }) + "#mapa";
    if (o.status === "lancado") return redirect(volta);
    const f = request().form;
    const cots = await q("SELECT id FROM orc_cotacoes WHERE orcamento_id = ?", [oid]);
    const itens = await q("SELECT id FROM orc_itens WHERE orcamento_id = ?", [oid]);
    let n = 0;
    for (const c of cots) for (const it of itens) {
      const k = `p_${c.id}_${it.id}`;
      if (!f.has(k)) continue;
      const v = d.para_centavos(f.get(k));
      if (v && v > 0) {
        // Sem ON CONFLICT: orc_precos é view no banco novo. Apaga e grava de novo o preço do par.
        await run("DELETE FROM orc_precos WHERE cotacao_id = ? AND item_id = ?", [c.id, it.id]);
        await run("INSERT INTO orc_precos (cotacao_id, item_id, preco_unit) VALUES (?, ?, ?)", [c.id, it.id, v]);
        n++;
      }
      else await run("DELETE FROM orc_precos WHERE cotacao_id = ? AND item_id = ?", [c.id, it.id]);
    }
    await recalcular_cotacoes(oid);
    await historico(oid, `Mapa de cotação atualizado (${n} preço(s))`);
    flash("Preços salvos. O valor de cada cotação foi recalculado pela soma dos itens.", "ok");
    return redirect(volta);
  });

  // ── Arquivos do orçamento (planilhas, cotações recebidas, fotos…) ──
  post("orcamentos.arquivos", "/orcamentos/<slug>/<int:oid>/arquivos", async (slug: string, oid: number) => {
    await empresa(slug);
    csrf();
    await orc_ou_404(slug, oid);
    const arqs = (request().files.get("anexos") ?? []).filter((x: any) => x && x.filename && x.size > 0);
    const grandes = arqs.filter((x: any) => x.size > 25 * 1024 * 1024);
    let n = 0;
    for (const a of arqs.filter((x: any) => x.size <= 25 * 1024 * 1024)) {
      const caminho = `orcamentos/${oid}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      await salvarArquivo(caminho, a.read(), a.mimetype || "application/octet-stream");
      await run("INSERT INTO orc_anexos (orcamento_id, cotacao_id, nome, tipo, tamanho, caminho, usuario_id, criado_em) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        [oid, request().form.get("cotacao_id", null, "int"), corta(a.filename, 200), a.mimetype || "", a.size, caminho, u().id, agora()]);
      n++;
    }
    if (n) await historico(oid, `📎 ${n} arquivo(s) anexado(s)`);
    if (grandes.length) flash(`${grandes.length} arquivo(s) acima de 25 MB não foram enviados.`, "erro");
    if (request().headers.get("x-requested-with") === "fetch") return jsonify({ ok: true, n });
    return redirect(url_for("orcamentos.ver", { slug, oid }) + "#arquivos");
  });

  post("orcamentos.arquivo_excluir", "/orcamentos/<slug>/<int:oid>/arquivo/<int:aid>/excluir", async (slug: string, oid: number, aid: number) => {
    await empresa(slug);
    csrf();
    await orc_ou_404(slug, oid);
    const a = await q1("SELECT * FROM orc_anexos WHERE id = ? AND orcamento_id = ?", [aid, oid]);
    if (a) {
      await apagarArquivo(a.caminho);
      await run("DELETE FROM orc_anexos WHERE id = ?", [aid]);
      await historico(oid, `Arquivo excluído: ${a.nome}`);
    }
    return redirect(url_for("orcamentos.ver", { slug, oid }) + "#arquivos");
  });

  route("orcamentos.excluir", "/orcamentos/<slug>/<int:oid>/excluir", ["POST"], async (slug: string, oid: number) => {
    await empresa(slug);
    csrf();
    await orc_ou_404(slug, oid);
    const restaurar = request().form.get("acao") === "restaurar";
    const marca = restaurar ? null : agora();
    await run("UPDATE orc_orcamentos SET arquivado_em = ? WHERE id = ?", [marca, oid]);
    await historico(oid, restaurar ? "Orçamento restaurado ao Kanban." : "Orçamento arquivado.");
    flash(restaurar ? "Orçamento restaurado no Kanban." : "Orçamento arquivado. Você pode restaurá-lo na área de arquivados.", "ok");
    return redirect("/erp/orcamentos/geral");
  });
}
