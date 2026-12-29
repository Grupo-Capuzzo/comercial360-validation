/* eslint-disable @typescript-eslint/no-explicit-any */
// Pedidos públicos e orçamentos internos compartilham o Kanban do módulo.
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { after } from "next/server";
import {
  abort, flash, g, get, getConnection, jsonify, makeResponse, montarPublico, post,
  q, q1, redirect, render_template, request, run, sendFile,
} from "../../core/flask";
import { lerArquivo, salvarArquivo } from "../../core/arquivos";
import * as portal from "../portal";
import * as d from "../financas/dados";
import { cnpj_valido, cpf_valido } from "../financas/consulta_doc";
import { NOME_ETAPA, statusKanbanValido } from "./etapas";
import { ANDARES, MATERIAIS, OBRAS, URGENCIAS, dataBr, isoDate, jsonArray, temAndarObrigatorio } from "./solicitacao-format";
import { assinaturaSolicitacao, limiteDuplicidade24h, solicitacaoDuplicadaEm24h } from "./deduplicacao";
import * as gmail from "../../base/gmail_integration";

const URGENCIA_NOME: Record<string, string> = { baixa: "Baixa", normal: "Normal", alta: "Alta", critica: "Crítica" };
const ETAPAS_PUBLICAS = ["recebido", "analise", "cotando", "preparando", "disponivel", "encerrado"];
const ETAPA_NOME: Record<string, string> = {
  recebido: "Recebido", analise: "Em análise", cotando: "Cotando",
  preparando: "Preparando resposta", disponivel: "Disponível para visualizar", encerrado: "Encerrado",
};
const STATUS_INTERNOS = ["triagem", "em_analise", "cotando", "preparando_resposta", "encerrado"];
const EMPRESAS = ["ethernexus", "grao", "worldgym"];
const EMPRESA_NOME: Record<string, string> = { ethernexus: "Ether Nexus", grao: "Grão", worldgym: "World Gym" };
const MAX_ARQUIVO = 15 * 1024 * 1024;
const MAX_ENVIO_ARQUIVOS = 48 * 1024 * 1024;
const TIPOS_PROPOSTA: Record<string, string> = {
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};
const submissions = new Map<string, number[]>();

const agora = () => new Date().toISOString().slice(0, 19).replace("T", " ");
function hojeSP() {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date()).map((x) => [x.type, x.value]));
  return String(p.year) + "-" + String(p.month) + "-" + String(p.day);
}
const dHash = (v: string) => createHash("sha256").update(v).digest("hex");
const tokenSecret = () => process.env.ERP_PUBLIC_TOKEN_SECRET || process.env.ERP_SESSION_SECRET || "";
function tokenDoIdentificador(id: string) {
  const secret = tokenSecret();
  if (!secret) throw new Error("ERP_PUBLIC_TOKEN_SECRET/ERP_SESSION_SECRET não configurado.");
  return createHmac("sha256", secret).update("orcamentos-publicos:v1:").update(id).digest("hex");
}
function linkAcompanhamento(id: string) {
  const base = process.env.ERP_PUBLIC_URL;
  if (!base) throw new Error("ERP_PUBLIC_URL não configurada.");
  const url = new URL(base);
  const local = ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
  if (url.username || url.password || (url.protocol !== "https:" && !(local && url.protocol === "http:"))) throw new Error("ERP_PUBLIC_URL inválida.");
  return url.origin + "/auth/contrato/orcamentos/acompanhar#" + tokenDoIdentificador(id);
}
function respostaPrivada(v: any) {
  const r = makeResponse(v);
  r.headers.set("Cache-Control", "private, no-store, max-age=0");
  r.headers.set("Referrer-Policy", "no-referrer");
  r.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  r.headers.set("X-Content-Type-Options", "nosniff");
  return r;
}
function agendarFila() {
  try { after(() => processarFila(2)); }
  catch { /* a fila já está persistida; o worker agendado pode processá-la */ }
}
function jsonPrivado(v: any, status = 200) {
  const r = makeResponse(jsonify(v));
  r.status = status;
  r.headers.set("Cache-Control", "private, no-store, max-age=0");
  r.headers.set("Referrer-Policy", "no-referrer");
  r.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  r.headers.set("X-Content-Type-Options", "nosniff");
  return r;
}
function montarTokenEHash() {
  const id = randomBytes(32).toString("hex");
  const token = tokenDoIdentificador(id);
  return { id, token, hash: dHash(token) };
}
export function normalizarTelefone(v: string) {
  let n = String(v || "").replace(/\D/g, "");
  if (n.length === 10 || n.length === 11) n = "55" + n;
  if (!/^55\d{10,11}$/.test(n)) return "";
  return n;
}
function limiterOk(ip: string) {
  const key = dHash((tokenSecret() || "public-form") + ":" + (ip || "desconhecido"));
  const now = Date.now(), windowMs = 60 * 60 * 1000;
  const alive = (submissions.get(key) ?? []).filter((t) => now - t < windowMs);
  if (alive.length >= 4) { submissions.set(key, alive); return false; }
  alive.push(now); submissions.set(key, alive);
  if (submissions.size > 5000) {
    for (const [k, l] of submissions) if (!l.some((t) => now - t < windowMs)) submissions.delete(k);
  }
  return true;
}
function getForm(name: string) { return String(request().form.get(name) ?? "").trim(); }
async function formPage(error = "") {
  let lojas_recomendadas: Array<{ nome: string; rotulo: string }> = [];
  try {
    const rows = await q("SELECT nome, aliases FROM orc_lojas_recomendadas WHERE ativo IS TRUE ORDER BY ordem, nome");
    lojas_recomendadas = rows.flatMap((row: any) => {
      const nome = String(row.nome || "").trim();
      if (!nome) return [];
      const aliases = Array.isArray(row.aliases) ? row.aliases : [];
      return [
        { nome, rotulo: nome },
        ...aliases.map((alias: any) => String(alias || "").trim()).filter((alias: string) => !!alias).map((rotulo: string) => ({ nome, rotulo })),
      ];
    });
  } catch (e) {
    console.error("[orcamentos-publicos] Não foi possível carregar lojas recomendadas.", e);
  }
  return respostaPrivada(render_template("orcamentos/publico/solicitar.html", {
    erro: error, materiais: MATERIAIS, andares: ANDARES,
    obras: OBRAS, lojas_recomendadas,
  }));
}
function addEvent(c: any, id: number, autor: number | null, tipo: string, texto: string, compartilhado: boolean) {
  return c.execute("INSERT INTO orc_pub_eventos (solicitacao_id, autor_id, tipo, texto, compartilhado, criado_em) VALUES (?, ?, ?, ?, ?, ?)",
    [id, autor, tipo, texto, compartilhado, agora()]);
}
async function enqueue(c: any, loteId: number, solicitacaoId: number | null, channel: string, evento: string, destination: string, key: string) {
  // Sem ON CONFLICT: orc_pub_notificacoes é view no banco novo. A chave de idempotência continua única na tabela.
  if ((await c.execute("SELECT 1 FROM orc_pub_notificacoes WHERE idempotencia_key = ?", [key])).fetchone()) return;
  await c.execute(
    "INSERT INTO orc_pub_notificacoes (lote_id, solicitacao_id, canal, evento, destinatario, payload, estado, idempotencia_key, tentativas, proxima_tentativa_em, criado_em, atualizado_em) " +
    "VALUES (?, ?, ?, ?, ?, ?, 'pendente', ?, 0, ?, ?, ?)",
    [loteId, solicitacaoId, channel, evento, destination, {}, key, agora(), agora(), agora()]);
}

function etapaPublicaDoKanban(status: string, publicada = false): string {
  if (["entrada"].includes(status)) return "recebido";
  if (["solicitar", "analise"].includes(status)) return "analise";
  if (["solicitado", "aguardando"].includes(status)) return "cotando";
  if (["recebido", "ajuste"].includes(status)) return "preparando";
  if (status === "aprovado") return publicada ? "disponivel" : "preparando";
  if (status === "lancado") return publicada ? "disponivel" : "encerrado";
  return "recebido";
}

/** External submissions are displayed as cards in the same Kanban as internal budgets. */
export async function listarSolicitacoesKanban(slugs: string[], busca = "", prioridade = "", responsavel: number | null = null, incluirOutraObra = false, mostrarArquivadas = false) {
  if (responsavel) return [];
  const escopo = [...new Set(slugs.filter((slug) => EMPRESAS.includes(slug)))];
  if (!escopo.length) return [];
  const p: any[] = [...escopo];
  let sql = `SELECT s.*, l.contato_nome, l.contato_email, l.contato_telefone,
      (SELECT COUNT(*) FROM orc_pub_anexos a WHERE a.solicitacao_id = s.id) AS n_anexos
    FROM orc_pub_solicitacoes s
    JOIN orc_pub_lotes l ON l.id = s.lote_id
    WHERE (s.empresa_slug IN (${escopo.map(() => "?").join(",")}) OR (s.empresa_slug IS NULL AND s.obra = 'outro'))`;
  sql += mostrarArquivadas ? " AND s.arquivado_em IS NOT NULL" : " AND s.arquivado_em IS NULL";
  if (prioridade && URGENCIAS.includes(prioridade)) { sql += " AND s.urgencia = ?"; p.push(prioridade); }
  if (busca) {
    sql += " AND (s.itens_quantidades ILIKE ? OR s.obra_outro ILIKE ? OR s.observacoes ILIKE ? OR l.contato_nome ILIKE ?)";
    p.push(...Array(4).fill(`%${busca}%`));
  }
  sql += " ORDER BY CASE WHEN s.prazo_desejado < ? THEN 0 ELSE 1 END, s.prazo_desejado ASC, CASE s.urgencia WHEN 'critica' THEN 0 WHEN 'alta' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, s.id DESC";
  p.push(hojeSP());
  const rows = await q(sql, p);
  return rows.filter((s: any) => incluirOutraObra || s.empresa_slug).map((s: any) => {
    const status = statusKanbanValido(s.kanban_status) ? s.kanban_status : "entrada";
    const obraNome = s.obra === "outro" ? `Outra obra · ${s.obra_outro}` : (EMPRESA_NOME[s.obra] || s.obra);
    const resumo = String(s.itens_quantidades || "").replace(/\s+/g, " ").trim().slice(0, 110);
    const prioridadeKey = URGENCIAS.includes(s.urgencia) ? s.urgencia : "normal";
    const prioridadeInfo: Record<string, [string, string]> = {
      baixa: ["Baixa", "#7a8a99"], normal: ["Normal", "#d4a017"],
      alta: ["Alta", "#e07b39"], critica: ["Crítica", "#d9534f"],
    };
    return {
      ...s,
      origem: "externa",
      status,
      prazo: isoDate(s.prazo_desejado),
      prioridade: prioridadeKey,
      prio_nome: prioridadeInfo[prioridadeKey][0],
      prio_cor: prioridadeInfo[prioridadeKey][1],
      titulo: `${s.contato_nome} · ${obraNome}`,
      resumo,
      obra_nome: obraNome,
      tipo: "Pedido de cliente",
      n_anexos: Number(s.n_anexos || 0),
      n_cot: 0, n_itens: 0, n_etapas: 0, resp_nome: "", menor: null, vencedora: null,
      sit: s.prazo_desejado ? (isoDate(s.prazo_desejado) < hojeSP() ? "atrasado" : isoDate(s.prazo_desejado) === hojeSP() ? "hoje" : "no_prazo") : "sem",
    };
  });
}

export function registrar() {
  montarPublico("/orcamentos-publicos", "/auth/contrato/orcamentos");
  portal.ROTAS_PUBLICAS.push("/orcamentos-publicos", "/orcamentos-publicos/");

  get("orc_pub.formulario", "/orcamentos-publicos/", async () => formPage());
  get("orc_pub.formulario_sem_barra", "/orcamentos-publicos", async () => formPage());
  post("orc_pub.enviar", "/orcamentos-publicos/enviar", async () => {
    const form = request().form;
    if (getForm("website") || !/^\d{10,13}$/.test(getForm("form_started")) ||
        Date.now() - Number(getForm("form_started")) < 1800 || Date.now() - Number(getForm("form_started")) > 2 * 60 * 60 * 1000) {
      return formPage("Não foi possível validar o envio. Recarregue o formulário e tente novamente.");
    }
    if (!limiterOk(request().remote_addr)) return formPage("Muitos envios em sequência. Aguarde um pouco e tente novamente.");
    const nome = getForm("contato_nome").slice(0, 160);
    const email = getForm("contato_email").toLowerCase().slice(0, 200);
    const telefone = normalizarTelefone(getForm("contato_telefone"));
    if (!nome || !telefone || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return formPage("Informe nome, telefone válido com DDD e e-mail válido.");
    }
    const whatsappOptIn = getForm("whatsapp_opt_in") === "1";
    const indexes = Array.from(new Set(form.keys().map((k) => /^obra_(\d+)$/.exec(k)?.[1]).filter((x) => x !== undefined))).map(Number).sort((a, b) => a - b);
    if (!indexes.length) return formPage("Adicione ao menos uma solicitação.");
    const pedidos: any[] = [];
    for (const i of indexes) {
      const obra = String(form.get("obra_" + i) || "");
      const obraOutro = obra === "outro" ? String(form.get("obra_outro_" + i) || "").trim() : "";
      const itens = String(form.get("itens_" + i) || "").trim();
      const materiais = Array.from(new Set(form.getlist("material_" + i).filter((x) => MATERIAIS.includes(x))));
      const materialOutro = materiais.includes("Outro") ? String(form.get("material_outro_" + i) || "").trim() : "";
      const andares = obra === "ethernexus" ? Array.from(new Set(form.getlist("andar_" + i).filter((x) => ANDARES.includes(x)))) : [];
      const prazo = String(form.get("prazo_" + i) || "").trim();
      const urgencia = String(form.get("urgencia_" + i) || "");
      const prazoExplicacao = String(form.get("prazo_explicacao_" + i) || "").trim();
      const loja = String(form.get("loja_" + i) || "").trim();
      const observacoes = String(form.get("observacoes_" + i) || "").trim();
      const dataISO = /^\d{4}-\d{2}-\d{2}$/.test(prazo) ? new Date(prazo + "T00:00:00Z") : null;
      const parseData = !!dataISO && !Number.isNaN(dataISO.getTime()) && dataISO.toISOString().slice(0, 10) === prazo;
      if (!["ethernexus", "grao", "worldgym", "outro"].includes(obra) ||
          (obra === "outro" && !obraOutro) || !itens || !materiais.length ||
          (materiais.includes("Outro") && !materialOutro) || !temAndarObrigatorio(obra, andares) ||
          !parseData || !URGENCIAS.includes(urgencia)) {
        return formPage("Revise os campos obrigatórios de cada solicitação.");
      }
      const uploads = (request().files.get("anexo_" + i) ?? []).filter((a: any) => a.filename && a.size > 0);
      if (uploads.some((a: any) => a.size > MAX_ARQUIVO)) return formPage("Cada arquivo deve ter no máximo 15 MB.");
      const anexos = uploads.map((arquivo: any) => {
        const bytes = Buffer.from(arquivo.read());
        const nome = String(arquivo.filename).slice(0, 200);
        const tipo = arquivo.mimetype || "application/octet-stream";
        return { arquivo, bytes, nome, tipo, tamanho: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
      });
      const pedido: any = {
        obra, obraOutro, itens, materiais, materialOutro, andares, prazo, urgencia,
        prazoExplicacao, loja, observacoes, anexos,
      };
      pedido.entradaAssinatura = {
        contato: { nome, telefone, email, whatsapp_opt_in: whatsappOptIn },
        pedido: {
          obra, obra_outro: obraOutro, itens_quantidades: itens, materiais, material_outro: materialOutro, andares,
          prazo_desejado: prazo, prazo_explicacao: prazoExplicacao, urgencia,
          loja_recomendada: loja, observacoes,
        },
        anexos: anexos.map((a) => ({ nome: a.nome, tipo: a.tipo, tamanho: a.tamanho, sha256: a.sha256 })),
      };
      pedido.assinatura = assinaturaSolicitacao(pedido.entradaAssinatura);
      pedidos.push(pedido);
    }
    const hashes = pedidos.map((p) => p.assinatura);
    if (new Set(hashes).size !== hashes.length) return formPage("Este envio contém solicitações idênticas. Remova uma delas e tente novamente.");
    const totalBytes = pedidos.reduce((s, p) => s + p.anexos.reduce((n: number, a: any) => n + a.tamanho, 0), 0);
    if (totalBytes > MAX_ENVIO_ARQUIVOS) return formPage("Os arquivos deste envio ultrapassam a capacidade técnica de 48 MB.");
    let tokenData: ReturnType<typeof montarTokenEHash>;
    let trackingUrl = "";
    try { tokenData = montarTokenEHash(); trackingUrl = linkAcompanhamento(tokenData.id); }
    catch { return formPage("O serviço de acompanhamento ainda não está configurado. Tente novamente mais tarde."); }
    const c = await getConnection();
    let loteId = 0;
    let duplicada = false;
    try {
      const lot = await c.execute(
        "INSERT INTO orc_pub_lotes (token_id, token_hash, contato_nome, contato_telefone, contato_email, whatsapp_opt_in, whatsapp_opt_in_em, whatsapp_opt_in_versao, criado_em, ip_hash, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [tokenData.id, tokenData.hash, nome, telefone, email, whatsappOptIn, whatsappOptIn ? agora() : null, whatsappOptIn ? "orcamentos-publicos-v1" : "", agora(), dHash((tokenSecret() || "ip") + ":" + request().remote_addr), request().user_agent.slice(0, 300)]);
      loteId = Number(lot.lastrowid);
      duplicada = await solicitacaoDuplicadaEm24h(c, pedidos.map((p) => ({ hash: p.assinatura, entrada: p.entradaAssinatura })), limiteDuplicidade24h());
      if (duplicada) {
        await c.rollback();
      } else {
        for (const p of pedidos) {
          const empresa = p.obra === "outro" ? null : p.obra;
          const ins = await c.execute(
            "INSERT INTO orc_pub_solicitacoes (lote_id, obra, obra_outro, itens_quantidades, materiais, material_outro, andares, prazo_desejado, prazo_explicacao, urgencia, loja_recomendada, observacoes, solicitacao_hash, status_interno, etapa_publica, kanban_status, empresa_slug, criado_em, atualizado_em) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'triagem', 'recebido', 'entrada', ?, ?, ?)",
            [loteId, p.obra, p.obraOutro, p.itens, p.materiais, p.materialOutro, p.andares, p.prazo, p.prazoExplicacao, p.urgencia, p.loja, p.observacoes, p.assinatura, empresa, agora(), agora()]);
          const id = Number(ins.lastrowid);
          await addEvent(c, id, null, "etapa", "Entrada", true);
          for (const a of p.anexos) {
            const path = "orcamentos-publicos/" + id + "/" + randomUUID();
            await c.execute("INSERT INTO erp_arquivos (caminho, conteudo, tipo, tamanho) VALUES (?, ?, ?, ?)", [path, a.bytes, a.tipo, a.tamanho]);
            await c.execute(
              "INSERT INTO orc_pub_anexos (solicitacao_id, caminho, nome, tipo, tamanho, compartilhado, criado_em) VALUES (?, ?, ?, ?, ?, false, ?)",
              [id, path, a.nome, a.tipo, a.tamanho, agora()]);
          }
          if (whatsappOptIn) await enqueue(c, loteId, id, "whatsapp", "recebido", telefone, "lote:" + loteId + ":recebido:whatsapp");
        }
        await enqueue(c, loteId, null, "email", "recebido", email, "lote:" + loteId + ":recebido:email");
        await c.commit();
      }
    } catch (e) {
      await c.rollback();
      throw e;
    } finally { await c.close(); }
    if (duplicada) return formPage("Este mesmo pedido já foi recebido nas últimas 24 horas.");
    // A fila é gravada antes do envio. Falhas ficam disponíveis para repetição pelo worker.
    agendarFila();
    return respostaPrivada(render_template("orcamentos/publico/confirmacao.html", {
      nome, tracking_url: trackingUrl,
    }));
  });

  get("orc_pub.acompanhar", "/orcamentos-publicos/acompanhar", async () =>
    respostaPrivada(render_template("orcamentos/publico/acompanhar.html", {})));
  post("orc_pub.dados", "/orcamentos-publicos/acompanhar/dados", async () => {
    const body = request().json;
    const token = String(body?.token || "");
    if (!/^[0-9a-f]{64}$/i.test(token)) return jsonPrivado({ erro: "Link inválido ou expirado." }, 404);
    const lot = await q1("SELECT id, whatsapp_opt_in, whatsapp_opt_out_em FROM orc_pub_lotes WHERE token_hash = ?", [dHash(token)]);
    if (!lot) return jsonPrivado({ erro: "Link inválido ou expirado." }, 404);
    const solicitacoes = await q(
      "SELECT id, lote_id, empresa_slug, orcamento_id, obra, obra_outro, prazo_desejado, urgencia, kanban_status, etapa_publica, resposta_publicada_texto, resposta_publicada_em, cotacao_escolhida_id FROM orc_pub_solicitacoes WHERE lote_id = ? ORDER BY id",
      [lot.id]);
    const out = [];
    for (const s of solicitacoes) {
      const [eventos, arquivos, cotacoes, comentarios, orcamento] = await Promise.all([
        q("SELECT e.tipo, e.texto, e.criado_em FROM orc_pub_eventos e WHERE e.solicitacao_id = ? AND e.compartilhado = true AND (e.tipo = 'etapa' OR (e.tipo = 'nota' AND e.autor_id IS NOT NULL AND e.criado_em <= ?)) ORDER BY e.id", [s.id, s.resposta_publicada_em]),
        s.resposta_publicada_em ? q("SELECT id, nome, tipo, tamanho FROM orc_pub_anexos WHERE solicitacao_id = ? AND cotacao_id IS NULL AND compartilhado = true AND compartilhado_em IS NOT NULL AND compartilhado_em <= ? ORDER BY id", [s.id, s.resposta_publicada_em]) : Promise.resolve([]),
        s.orcamento_id ? q(
          "SELECT c.id, c.valor, c.frete, c.obs, c.compartilhada_em, p.nome AS fornecedor_nome, " +
          "(SELECT COUNT(*) FROM orc_cotacoes c2 WHERE c2.orcamento_id = c.orcamento_id AND c2.id <= c.id) AS numero FROM orc_cotacoes c " +
          "JOIN financas_pessoas p ON p.id = c.pessoa_id AND p.empresa_slug = ? " +
          "WHERE c.orcamento_id = ? AND c.compartilhada_em IS NOT NULL ORDER BY c.id",
          [s.empresa_slug, s.orcamento_id]) : Promise.resolve([]),
        q("SELECT texto, criado_em FROM orc_pub_eventos WHERE solicitacao_id = ? AND tipo = 'nota' AND autor_id IS NULL ORDER BY id", [s.id]),
        s.orcamento_id ? q1("SELECT status FROM orc_orcamentos WHERE id = ? AND empresa_slug = ?", [s.orcamento_id, s.empresa_slug]) : Promise.resolve(null),
      ]);
      const anexosCotacao = cotacoes.length ? await q(
        "SELECT a.id, a.nome, a.tipo, a.tamanho, a.cotacao_id FROM orc_pub_anexos a " +
        "JOIN orc_cotacoes c ON c.id = a.cotacao_id AND c.orcamento_id = ? " +
        "JOIN financas_pessoas p ON p.id = c.pessoa_id AND p.empresa_slug = ? " +
        "WHERE a.solicitacao_id = ? AND a.compartilhado = true AND a.compartilhado_em IS NOT NULL " +
        "AND a.compartilhado_em <= c.compartilhada_em ORDER BY a.id",
        [s.orcamento_id, s.empresa_slug, s.id]) : [];
      const propostas = cotacoes.map((c: any) => ({
        id: Number(c.id), numero: Number(c.numero), fornecedor: c.fornecedor_nome,
        valor: d.moeda(Number(c.valor) + Number(c.frete)), comentario: c.obs || "",
        arquivos: anexosCotacao.filter((a: any) => Number(a.cotacao_id) === Number(c.id))
          .map((a: any) => ({ id: Number(a.id), nome: a.nome, tipo: a.tipo, tamanho: Number(a.tamanho) })),
      }));
      out.push({
        id: Number(s.id),
        obra: s.obra === "outro" ? s.obra_outro : EMPRESA_NOME[s.obra] || s.obra,
        prazo: dataBr(s.prazo_desejado), urgencia: URGENCIA_NOME[s.urgencia] || s.urgencia,
        etapa: NOME_ETAPA[s.kanban_status] || ETAPA_NOME[s.etapa_publica] || "Entrada", eventos, propostas,
        cotacao_escolhida_id: s.cotacao_escolhida_id ? Number(s.cotacao_escolhida_id) : null,
        escolha_bloqueada: orcamento?.status === "lancado", comentarios,
        resposta: s.resposta_publicada_em ? s.resposta_publicada_texto : "",
        arquivos: arquivos.map((a: any) => ({ id: Number(a.id), nome: a.nome, tipo: a.tipo, tamanho: Number(a.tamanho) })),
      });
    }
    return jsonPrivado({ solicitacoes: out, whatsapp_ativo: Boolean(lot.whatsapp_opt_in && !lot.whatsapp_opt_out_em) });
  });
  post("orc_pub.escolher_proposta", "/orcamentos-publicos/acompanhar/escolher", async () => {
    const token = String(request().json?.token || "");
    const sid = Number(request().json?.solicitacao_id), cotacaoId = Number(request().json?.cotacao_id);
    if (!/^[0-9a-f]{64}$/i.test(token) || !Number.isSafeInteger(sid) || !Number.isSafeInteger(cotacaoId)) return jsonPrivado({ erro: "Pedido ou link inválido." }, 400);
    const lot = await q1("SELECT id FROM orc_pub_lotes WHERE token_hash = ?", [dHash(token)]);
    const ref = lot ? await q1("SELECT orcamento_id FROM orc_pub_solicitacoes WHERE id = ? AND lote_id = ?", [sid, lot.id]) : null;
    if (!lot || !ref?.orcamento_id) return jsonPrivado({ erro: "Não foi possível localizar este pedido." }, 404);
    const c = await getConnection();
    try {
      const orc = (await c.execute("SELECT id, empresa_slug, status FROM orc_orcamentos WHERE id = ? FOR UPDATE", [ref.orcamento_id])).fetchone();
      const s = (await c.execute("SELECT id, lote_id, empresa_slug, orcamento_id, kanban_status, cotacao_escolhida_id FROM orc_pub_solicitacoes WHERE id = ? AND lote_id = ? FOR UPDATE", [sid, lot.id])).fetchone();
      if (!orc || !s || Number(s.orcamento_id) !== Number(orc.id) || s.empresa_slug !== orc.empresa_slug) {
        await c.rollback();
        return jsonPrivado({ erro: "Não foi possível localizar este pedido." }, 404);
      }
      if (orc.status === "lancado" || s.kanban_status === "lancado") {
        await c.rollback();
        return jsonPrivado({ erro: "A escolha foi bloqueada porque o pedido já foi lançado no contas a pagar." }, 409);
      }
      const quote = (await c.execute(
        "SELECT c.id, c.pessoa_id, p.nome FROM orc_cotacoes c JOIN financas_pessoas p ON p.id = c.pessoa_id AND p.empresa_slug = ? " +
        "WHERE c.id = ? AND c.orcamento_id = ? AND c.compartilhada_em IS NOT NULL",
        [s.empresa_slug, cotacaoId, s.orcamento_id])).fetchone();
      if (!quote) {
        await c.rollback();
        return jsonPrivado({ erro: "Esta proposta não está disponível para escolha." }, 404);
      }
      if (Number(s.cotacao_escolhida_id || 0) !== cotacaoId) {
        const numero = Number((await c.execute("SELECT COUNT(*) AS n FROM orc_cotacoes WHERE orcamento_id = ? AND id <= ?", [s.orcamento_id, cotacaoId])).fetchone()?.n || 1);
        await c.execute("UPDATE orc_pub_solicitacoes SET cotacao_escolhida_id = ?, kanban_status = 'aprovado', status_interno = 'preparando_resposta', etapa_publica = 'disponivel', atualizado_em = ? WHERE id = ?",
          [cotacaoId, agora(), sid]);
        await c.execute("UPDATE orc_orcamentos SET cotacao_vencedora_id = ?, status = 'aprovado', aprovado_em = ?, obs_aprovacao = ? WHERE id = ?",
          [cotacaoId, agora(), "Escolha confirmada pelo solicitante no acompanhamento privado.", orc.id]);
        await addEvent(c, sid, null, "etapa", `Proposta ${numero} escolhida: ${quote.nome}`, true);
      }
      await c.commit();
      return jsonPrivado({ ok: true, mensagem: "Sua escolha foi registrada." });
    } catch (e) {
      await c.rollback();
      throw e;
    } finally { await c.close(); }
  });
  post("orc_pub.comentar_publicamente", "/orcamentos-publicos/acompanhar/comentar", async () => {
    const token = String(request().json?.token || "");
    const sid = Number(request().json?.solicitacao_id);
    const texto = String(request().json?.texto || "").trim();
    if (!/^[0-9a-f]{64}$/i.test(token) || !Number.isSafeInteger(sid) || !texto) return jsonPrivado({ erro: "Escreva uma mensagem para enviar." }, 400);
    if (texto.length > 4000) return jsonPrivado({ erro: "A mensagem pode ter até 4.000 caracteres." }, 400);
    const lot = await q1("SELECT id FROM orc_pub_lotes WHERE token_hash = ?", [dHash(token)]);
    if (!lot) return jsonPrivado({ erro: "Link inválido ou expirado." }, 404);
    const c = await getConnection();
    try {
      const s = (await c.execute("SELECT id, lote_id, orcamento_id FROM orc_pub_solicitacoes WHERE id = ? AND lote_id = ? FOR UPDATE", [sid, lot.id])).fetchone();
      if (!s?.orcamento_id) { await c.rollback(); return jsonPrivado({ erro: "Não foi possível localizar este pedido." }, 404); }
      const publicado = (await c.execute("SELECT 1 AS ok FROM orc_cotacoes WHERE orcamento_id = ? AND compartilhada_em IS NOT NULL LIMIT 1", [s.orcamento_id])).fetchone();
      if (!publicado) { await c.rollback(); return jsonPrivado({ erro: "A equipe ainda não disponibilizou propostas para este pedido." }, 409); }
      const limite = (await c.execute("SELECT COUNT(*) AS n FROM orc_pub_eventos WHERE solicitacao_id = ? AND autor_id IS NULL AND tipo = 'nota' AND criado_em >= ?", [sid, new Date(Date.now() - 60 * 60 * 1000).toISOString().slice(0, 19).replace("T", " ")])).fetchone();
      if (Number(limite?.n || 0) >= 5) { await c.rollback(); return jsonPrivado({ erro: "Você enviou várias mensagens em pouco tempo. Tente novamente mais tarde." }, 429); }
      await addEvent(c, sid, null, "nota", texto, true);
      await c.commit();
      return jsonPrivado({ ok: true, mensagem: "Mensagem enviada à equipe." });
    } catch (e) {
      await c.rollback();
      throw e;
    } finally { await c.close(); }
  });
  post("orc_pub.whatsapp_optout", "/orcamentos-publicos/acompanhar/whatsapp-optout", async () => {
    const token = String(request().json?.token || "");
    if (!/^[0-9a-f]{64}$/i.test(token)) return jsonPrivado({ erro: "Link inválido ou expirado." }, 404);
    const lot = await q1("SELECT id FROM orc_pub_lotes WHERE token_hash = ?", [dHash(token)]);
    if (!lot) return jsonPrivado({ erro: "Link inválido ou expirado." }, 404);
    const when = agora();
    await run("UPDATE orc_pub_lotes SET whatsapp_opt_out_em = COALESCE(whatsapp_opt_out_em, ?) WHERE id = ?", [when, lot.id]);
    await run("UPDATE orc_pub_notificacoes SET estado = 'ignorado', atualizado_em = ? WHERE lote_id = ? AND canal = 'whatsapp' AND estado IN ('pendente','falha')", [when, lot.id]);
    return jsonPrivado({ ok: true, whatsapp_ativo: false });
  });
  post("orc_pub.arquivo_publico", "/orcamentos-publicos/acompanhar/arquivo", async () => {
    const body = request().json;
    const token = String(body?.token || ""), fileId = Number(body?.arquivo_id);
    if (!/^[0-9a-f]{64}$/i.test(token) || !Number.isSafeInteger(fileId)) abort(404);
    const lot = await q1("SELECT id FROM orc_pub_lotes WHERE token_hash = ?", [dHash(token)]);
    if (!lot) abort(404);
    const file = await q1(
      "SELECT a.caminho, a.nome, a.tipo FROM orc_pub_anexos a " +
      "JOIN orc_pub_solicitacoes s ON s.id = a.solicitacao_id " +
      "LEFT JOIN orc_cotacoes c ON c.id = a.cotacao_id AND c.orcamento_id = s.orcamento_id " +
      "LEFT JOIN financas_pessoas p ON p.id = c.pessoa_id AND p.empresa_slug = s.empresa_slug " +
      "WHERE a.id = ? AND a.compartilhado = true AND a.compartilhado_em IS NOT NULL AND s.lote_id = ? AND " +
      "((a.cotacao_id IS NULL AND s.resposta_publicada_em IS NOT NULL AND a.compartilhado_em <= s.resposta_publicada_em) OR " +
      "(a.cotacao_id IS NOT NULL AND c.id IS NOT NULL AND p.id IS NOT NULL AND c.compartilhada_em IS NOT NULL AND a.compartilhado_em <= c.compartilhada_em))",
      [fileId, lot.id]);
    if (!file) abort(404);
    const bytes = await lerArquivo(file.caminho);
    if (!bytes) abort(404);
    const r = makeResponse(sendFile(bytes, { download_name: file.nome, mimetype: file.tipo || "application/octet-stream" }));
    r.headers.set("Cache-Control", "private, no-store, max-age=0");
    r.headers.set("Referrer-Policy", "no-referrer");
    r.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
    r.headers.set("X-Content-Type-Options", "nosniff");
    return r;
  });

  get("orc_pub.fila", "/orcamentos/solicitacoes", async () => {
    exigirAcessoFila();
    return redirect("/erp/orcamentos/geral");
  });
  get("orc_pub.detalhe", "/orcamentos/solicitacoes/<int:sid>", async (sid: number) => {
    const u = exigirAcessoFila();
    const layout = await contextoFila(u);
    const s = await obterSolicitacao(sid);
    if (!(await podeVerSolicitacao(u, s))) abort(403);
    const [arquivos, lot, comentarios_cliente] = await Promise.all([
      q("SELECT id, cotacao_id, nome, tipo, tamanho, compartilhado, criado_em, autor_id FROM orc_pub_anexos WHERE solicitacao_id = ? ORDER BY id DESC", [sid]),
      q1("SELECT contato_nome, contato_email, contato_telefone, whatsapp_opt_in, whatsapp_opt_in_em, whatsapp_opt_out_em FROM orc_pub_lotes WHERE id = ?", [s.lote_id]),
      q("SELECT texto, criado_em FROM orc_pub_eventos WHERE solicitacao_id = ? AND tipo = 'nota' AND autor_id IS NULL ORDER BY id DESC LIMIT 50", [sid]),
    ]);
    const empresasPermitidas = [];
    for (const slug of EMPRESAS) {
      if (u.admin || await portal.pode_ver_modulo(u, slug, "orcamentos")) empresasPermitidas.push(slug);
    }
    const [orcamento, cotacoes, fornecedores] = s.empresa_slug && s.orcamento_id ? await Promise.all([
      q1("SELECT id, status, cotacao_vencedora_id, lancamento_ids FROM orc_orcamentos WHERE id = ? AND empresa_slug = ?", [s.orcamento_id, s.empresa_slug]),
      q("SELECT c.*, p.nome AS fornecedor_nome, p.nome_fantasia AS fornecedor_nome_fantasia, p.ativo AS fornecedor_ativo FROM orc_cotacoes c LEFT JOIN financas_pessoas p ON p.id = c.pessoa_id WHERE c.orcamento_id = ? ORDER BY c.id", [s.orcamento_id]),
      q("SELECT id, nome, nome_fantasia FROM financas_pessoas WHERE empresa_slug = ? AND ativo = 1 AND tipo IN ('fornecedor', 'ambos') ORDER BY nome", [s.empresa_slug]),
    ]) : [null, [], []];
    const podeCadastrarFornecedor = Boolean(s.empresa_slug && (u.admin || await portal.pode_ver_modulo(u, s.empresa_slug, "financas")));
    const args = request().args;
    return render_template("orcamentos/solicitacao.html", {
      ...layout,
      s: {
        ...s, ...(lot || {}), materiais: jsonArray(s.materiais), andares: jsonArray(s.andares),
        prazo_desejado_br: dataBr(s.prazo_desejado), etapa_nome: NOME_ETAPA[s.kanban_status] || "Entrada",
        obra_nome: s.obra === "outro" ? "Outra obra · " + s.obra_outro : (EMPRESA_NOME[s.obra] || s.obra),
      },
      arquivos_solicitante: arquivos.filter((a: any) => !a.autor_id),
      arquivos_proposta: arquivos.filter((a: any) => Boolean(a.autor_id)),
      comentarios_cliente, empresas_permitidas: empresasPermitidas, empresas_nomes: EMPRESA_NOME, orcamento, cotacoes, fornecedores,
      selecionada: s.cotacao_escolhida_id ? Number(s.cotacao_escolhida_id) : null,
      selecao_bloqueada: orcamento?.status === "lancado",
      pode_cadastrar_fornecedor: podeCadastrarFornecedor,
      proposta_salva: Number(args.get("salva", null, "int") || 0),
      editar_proposta: Number(args.get("editar", null, "int") || 0),
      abrir_nova_proposta: args.get("nova") === "1",
      proposta_moeda: d.moeda, proposta_valor_campo: d.valor_campo,
      urgencia_nome: URGENCIA_NOME,
    });
  });
  get("orc_pub.arquivo_interno", "/orcamentos/solicitacoes/<int:sid>/arquivo/<int:aid>", async (sid: number, aid: number) => {
    const u = exigirAcessoFila();
    const s = await obterSolicitacao(sid);
    if (!(await podeVerSolicitacao(u, s))) abort(403);
    const file = await q1("SELECT caminho, nome, tipo FROM orc_pub_anexos WHERE id = ? AND solicitacao_id = ?", [aid, sid]);
    if (!file) abort(404);
    const bytes = await lerArquivo(file.caminho);
    if (!bytes) abort(404);
    return sendFile(bytes, { download_name: file.nome, mimetype: file.tipo || "application/octet-stream" });
  });
  post("orc_pub.atribuir", "/orcamentos/solicitacoes/<int:sid>/atribuir", async (sid: number) => {
    const u = exigirAcessoFila(); portal.checar_csrf();
    const s = await obterSolicitacao(sid);
    if (!(await podeVerSolicitacao(u, s))) abort(403);
    const slug = getForm("empresa_slug");
    const responsavel = request().form.get("responsavel_id", null, "int");
    if (!EMPRESAS.includes(slug) || (s.obra !== "outro" && slug !== s.obra)) abort(400, "Empresa inválida para esta obra.");
    if (s.empresa_slug && s.empresa_slug !== slug) {
      flash("A empresa desta solicitação já foi definida e não pode ser trocada depois do vínculo financeiro.", "erro");
      return redirectDetalhe(sid);
    }
    if (!u.admin && !(await portal.pode_ver_modulo(u, slug, "orcamentos"))) abort(403);
    await run("UPDATE orc_pub_solicitacoes SET empresa_slug = ?, responsavel_id = ?, atualizado_em = ? WHERE id = ?", [slug, responsavel || null, agora(), sid]);
    await run("INSERT INTO orc_pub_eventos (solicitacao_id, autor_id, tipo, texto, compartilhado, criado_em) VALUES (?, ?, 'interno', ?, false, ?)",
      [sid, u.id, "Responsável e empresa atribuídos para triagem interna.", agora()]);
    return redirectDetalhe(sid);
  });
  post("orc_pub.status", "/orcamentos/solicitacoes/<int:sid>/status", async (sid: number) => {
    const u = exigirAcessoFila(); portal.checar_csrf();
    const s = await obterSolicitacao(sid);
    if (!(await podeVerSolicitacao(u, s))) abort(403);
    const status = getForm("status_interno"), etapa = getForm("etapa_publica");
    if (!STATUS_INTERNOS.includes(status) || !ETAPAS_PUBLICAS.includes(etapa)) abort(400);
    if (status === "cotando" && (!s.empresa_slug || !s.orcamento_id)) abort(400, "Vincule um orçamento interno antes de iniciar a cotação.");
    if (etapa === "disponivel" && !s.resposta_publicada_em) abort(400, "Publique uma resposta antes de liberar esta etapa.");
    await run("UPDATE orc_pub_solicitacoes SET status_interno = ?, etapa_publica = ?, atualizado_em = ? WHERE id = ?", [status, etapa, agora(), sid]);
    await run("INSERT INTO orc_pub_eventos (solicitacao_id, autor_id, tipo, texto, compartilhado, criado_em) VALUES (?, ?, 'etapa', ?, true, ?)",
      [sid, u.id, ETAPA_NOME[etapa], agora()]);
    return redirectDetalhe(sid);
  });
  post("orc_pub.mover_kanban", "/orcamentos/solicitacoes/<int:sid>/etapa-kanban", async (sid: number) => {
    const u = exigirAcessoFila(); portal.checar_csrf();
    const s = await obterSolicitacao(sid);
    if (!(await podeVerSolicitacao(u, s))) abort(403);
    const status = String(request().form.get("status") || "");
    if (!statusKanbanValido(status) || status === "lancado") return jsonify({ ok: false, msg: "Etapa inválida." });
    const statusInterno: Record<string, string> = {
      entrada: "triagem", solicitar: "em_analise", solicitado: "cotando", aguardando: "cotando",
      recebido: "preparando_resposta", analise: "em_analise", ajuste: "em_analise", aprovado: "preparando_resposta",
    };
    const c = await getConnection();
    try {
      const orc = s.orcamento_id ? (await c.execute("SELECT id, status FROM orc_orcamentos WHERE id = ? FOR UPDATE", [s.orcamento_id])).fetchone() : null;
      const atual = (await c.execute("SELECT id, orcamento_id, kanban_status, cotacao_escolhida_id FROM orc_pub_solicitacoes WHERE id = ? FOR UPDATE", [sid])).fetchone();
      if (!atual || (s.orcamento_id && (!orc || Number(atual.orcamento_id) !== Number(orc.id)))) {
        await c.rollback();
        return jsonify({ ok: false, msg: "O orçamento vinculado não está disponível." });
      }
      if (orc?.status === "lancado" || atual.kanban_status === "lancado") {
        await c.rollback();
        return jsonify({ ok: false, msg: "Pedido já lançado no contas a pagar." });
      }
      if (status === "aprovado" && !atual.cotacao_escolhida_id) {
        await c.rollback();
        return jsonify({ ok: false, msg: "A aprovação depende da escolha do cliente pelo link privado." });
      }
      await c.execute("UPDATE orc_pub_solicitacoes SET kanban_status = ?, status_interno = ?, etapa_publica = ?, atualizado_em = ? WHERE id = ?",
        [status, statusInterno[status] || "triagem", etapaPublicaDoKanban(status, Boolean(s.resposta_publicada_em)), agora(), sid]);
      if (orc) await c.execute("UPDATE orc_orcamentos SET status = ?, aprovado_em = CASE WHEN ? = 'aprovado' THEN ? ELSE aprovado_em END, atualizado_em = ? WHERE id = ?",
        [status, status, agora(), agora(), orc.id]);
      await addEvent(c, sid, u.id, "etapa", NOME_ETAPA[status] || status, true);
      await c.commit();
    } catch (e) {
      await c.rollback();
      throw e;
    } finally { await c.close(); }
    return jsonify({ ok: true });
  });
  post("orc_pub.arquivar", "/orcamentos/solicitacoes/<int:sid>/arquivar", async (sid: number) => {
    const u = exigirAcessoFila(); portal.checar_csrf();
    const s = await obterSolicitacao(sid);
    if (!(await podeVerSolicitacao(u, s))) abort(403);
    const restaurar = getForm("acao") === "restaurar";
    await run("UPDATE orc_pub_solicitacoes SET arquivado_em = ?, atualizado_em = ? WHERE id = ?", [restaurar ? null : agora(), agora(), sid]);
    flash(restaurar ? "Solicitação restaurada no Kanban." : "Solicitação arquivada. Você pode restaurá-la na área de arquivados.", "ok");
    return redirect("/erp/orcamentos/geral");
  });

  post("orc_pub.nota", "/orcamentos/solicitacoes/<int:sid>/nota", async (sid: number) => {
    const u = exigirAcessoFila(); portal.checar_csrf();
    const s = await obterSolicitacao(sid);
    if (!(await podeVerSolicitacao(u, s))) abort(403);
    const texto = getForm("texto");
    if (!texto) return redirectDetalhe(sid);
    await run("INSERT INTO orc_pub_eventos (solicitacao_id, autor_id, tipo, texto, compartilhado, criado_em) VALUES (?, ?, 'nota', ?, ?, ?)",
      [sid, u.id, texto, getForm("compartilhado") === "1", agora()]);
    return redirectDetalhe(sid);
  });
  post("orc_pub.anexar", "/orcamentos/solicitacoes/<int:sid>/arquivos", async (sid: number) => {
    const u = exigirAcessoFila(); portal.checar_csrf();
    const s = await obterSolicitacao(sid);
    if (!(await podeVerSolicitacao(u, s))) abort(403);
    const files = (request().files.get("arquivos") || []).filter((a: any) => a.filename && a.size > 0);
    if (!files.length) { flash("Selecione ao menos um arquivo de proposta.", "erro"); return redirectDetalhe(sid); }
    const invalidos = files.filter((a: any) => !TIPOS_PROPOSTA[String(a.filename).split(".").pop()?.toLowerCase() || ""]);
    if (invalidos.length) { flash("Use arquivos PDF, Word (.doc/.docx) ou Excel (.xls/.xlsx).", "erro"); return redirectDetalhe(sid); }
    const total = files.reduce((n: number, a: any) => n + a.size, 0);
    if (total > MAX_ENVIO_ARQUIVOS || files.some((a: any) => a.size > MAX_ARQUIVO)) {
      flash("Cada arquivo pode ter até 15 MB e o envio até 48 MB no total.", "erro");
      return redirectDetalhe(sid);
    }
    for (const a of files) {
      const path = "orcamentos-publicos/" + sid + "/" + randomUUID();
      const ext = String(a.filename).split(".").pop()?.toLowerCase() || "";
      const tipo = TIPOS_PROPOSTA[ext];
      await salvarArquivo(path, a.read(), tipo);
      await run("INSERT INTO orc_pub_anexos (solicitacao_id, caminho, nome, tipo, tamanho, compartilhado, autor_id, criado_em) VALUES (?, ?, ?, ?, ?, false, ?, ?)",
        [sid, path, String(a.filename).slice(0, 200), tipo, a.size, u.id, agora()]);
    }
    return redirectDetalhe(sid);
  });
  post("orc_pub.compartilhar_arquivo", "/orcamentos/solicitacoes/<int:sid>/arquivo/<int:aid>/compartilhar", async (sid: number, aid: number) => {
    const u = exigirAcessoFila(); portal.checar_csrf();
    const s = await obterSolicitacao(sid);
    if (!(await podeVerSolicitacao(u, s))) abort(403);
    const arquivo = await q1("SELECT cotacao_id FROM orc_pub_anexos WHERE id = ? AND solicitacao_id = ?", [aid, sid]);
    if (!arquivo) abort(404);
    if (arquivo.cotacao_id) {
      flash("Arquivos de proposta só podem ser disponibilizados junto com a proposta correspondente.", "erro");
      return redirectDetalhe(sid);
    }
    const compartilhado = getForm("compartilhado") === "1";
    await run("UPDATE orc_pub_anexos SET compartilhado = ?, compartilhado_em = ? WHERE id = ? AND solicitacao_id = ?", [compartilhado, compartilhado ? agora() : null, aid, sid]);
    return redirectDetalhe(sid);
  });
  post("orc_pub.linkar_orcamento", "/orcamentos/solicitacoes/<int:sid>/vincular-orcamento", async (sid: number) => {
    const u = exigirAcessoFila(); portal.checar_csrf();
    const s = await obterSolicitacao(sid);
    if (!(await podeVerSolicitacao(u, s))) abort(403);
    if (!s.empresa_slug) abort(400, "Atribua a obra a uma empresa antes de vincular.");
    const oid = request().form.get("orcamento_id", null, "int");
    if (!u.admin && !(await portal.pode_ver_modulo(u, s.empresa_slug, "orcamentos"))) abort(403);
    if (!oid) abort(404);
    const c = await getConnection();
    try {
      const orc = (await c.execute("SELECT id FROM orc_orcamentos WHERE id = ? AND empresa_slug = ? FOR UPDATE", [oid, s.empresa_slug])).fetchone();
      const atual = (await c.execute("SELECT id, orcamento_id, kanban_status FROM orc_pub_solicitacoes WHERE id = ? FOR UPDATE", [sid])).fetchone();
      if (!orc || !atual) { await c.rollback(); abort(404); }
      if (atual.kanban_status === "lancado" || (atual.orcamento_id && Number(atual.orcamento_id) !== Number(oid))) {
        await c.rollback();
        flash("Este pedido já está vinculado a outro orçamento ou foi encerrado.", "erro");
        return redirectDetalhe(sid);
      }
      await c.execute("UPDATE orc_pub_solicitacoes SET orcamento_id = ?, status_interno = 'cotando', atualizado_em = ? WHERE id = ?", [oid, agora(), sid]);
      await c.execute("INSERT INTO orc_pub_eventos (solicitacao_id, autor_id, tipo, texto, compartilhado, criado_em) VALUES (?, ?, 'interno', ?, false, ?)",
        [sid, u.id, "Solicitação vinculada ao orçamento interno #" + oid + ".", agora()]);
      await c.commit();
    } catch (e) {
      await c.rollback();
      throw e;
    } finally { await c.close(); }
    return redirectDetalhe(sid);
  });
  post("orc_pub.criar_orcamento", "/orcamentos/solicitacoes/<int:sid>/criar-orcamento", async (sid: number) => {
    const u = exigirAcessoFila(); portal.checar_csrf();
    const s = await obterSolicitacao(sid);
    if (!(await podeVerSolicitacao(u, s))) abort(403);
    if (!s.empresa_slug) abort(400, "Atribua a solicitação a uma empresa antes de criar o orçamento.");
    if (!u.admin && !(await portal.pode_ver_modulo(u, s.empresa_slug, "orcamentos"))) abort(403);
    await d.garantir_padroes(s.empresa_slug);
    const mats = Array.isArray(s.materiais) ? s.materiais.join(", ") : String(s.materiais || "");
    const floors = Array.isArray(s.andares) ? s.andares.join(", ") : String(s.andares || "");
    const descricao = [
      "Solicitação externa #" + sid,
      "Itens e quantidades:", s.itens_quantidades,
      "Materiais: " + mats + (s.material_outro ? " — " + s.material_outro : ""),
      floors ? "Andares: " + floors : "",
      s.prazo_explicacao ? "Explicação do prazo: " + s.prazo_explicacao : "",
      s.loja_recomendada ? "Loja recomendada: " + s.loja_recomendada : "",
      s.observacoes ? "Observações: " + s.observacoes : "",
    ].filter(Boolean).join("\n");
    const resumo = String(s.itens_quantidades || "").replace(/\s+/g, " ").trim().slice(0, 140);
    const titulo = (EMPRESA_NOME[s.empresa_slug] + " — " + (resumo || "Solicitação externa #" + sid)).slice(0, 200);
    const prioridade = URGENCIA_NOME[s.urgencia] ? s.urgencia : "normal";
    const responsavel = Number(s.responsavel_id || u.id);
    const c = await getConnection();
    try {
      const atual = (await c.execute("SELECT id, empresa_slug, orcamento_id, kanban_status FROM orc_pub_solicitacoes WHERE id = ? FOR UPDATE", [sid])).fetchone();
      if (!atual || atual.empresa_slug !== s.empresa_slug) { await c.rollback(); abort(404); }
      if (atual.orcamento_id) { await c.commit(); return redirectDetalhe(sid); }
      if (atual.kanban_status === "lancado") { await c.rollback(); flash("O pedido já foi encerrado.", "erro"); return redirectDetalhe(sid); }
      const inserted = await c.execute(
        "INSERT INTO orc_orcamentos (empresa_slug, titulo, descricao, tipo, prioridade, prazo, status, responsavel_id, criado_por, criado_em, atualizado_em) VALUES (?, ?, ?, 'Solicitação externa', ?, ?, 'entrada', ?, ?, ?, ?)",
        [s.empresa_slug, titulo, descricao, prioridade, s.prazo_desejado, responsavel, u.id, agora(), agora()]);
      const oid = Number(inserted.lastrowid);
      await c.execute("UPDATE orc_pub_solicitacoes SET orcamento_id = ?, status_interno = 'cotando', atualizado_em = ? WHERE id = ?", [oid, agora(), sid]);
      await c.execute("INSERT INTO orc_pub_eventos (solicitacao_id, autor_id, tipo, texto, compartilhado, criado_em) VALUES (?, ?, 'interno', ?, false, ?)",
        [sid, u.id, "Orçamento interno #" + oid + " criado e vinculado. A descrição foi copiada para revisão e estruturação de itens.", agora()]);
      await c.commit();
    } catch (e) {
      await c.rollback();
      throw e;
    } finally { await c.close(); }
    return redirectDetalhe(sid);
  });
  post("orc_pub.criar_fornecedor_rapido", "/orcamentos/solicitacoes/<int:sid>/fornecedores/criar-rapido", async (sid: number) => {
    const u = exigirAcessoFila(); portal.checar_csrf();
    const s = await obterSolicitacao(sid);
    if (!(await podeVerSolicitacao(u, s))) abort(403);
    if (!s.empresa_slug || !s.orcamento_id) return jsonPrivado({ ok: false, mensagem: "Vincule a obra e crie o orçamento interno antes de cadastrar um fornecedor." }, 400);
    if (!u.admin && !(await portal.pode_ver_modulo(u, s.empresa_slug, "financas"))) return jsonPrivado({ ok: false, mensagem: "Seu usuário precisa de acesso ao módulo Financeiro desta obra para cadastrar fornecedores." }, 403);

    const form = request().form;
    const nome = String(form.get("nome") || "").trim().slice(0, 160);
    const nomeFantasia = String(form.get("nome_fantasia") || "").trim().slice(0, 160);
    const documento = String(form.get("documento") || "").replace(/\D/g, "").slice(0, 14);
    const email = String(form.get("email") || "").trim().slice(0, 160).toLowerCase();
    const telefone = String(form.get("telefone") || "").trim().slice(0, 40);
    const usarExistenteId = Number(form.get("usar_existente_id") || 0);
    const confirmarNomeDuplicado = String(form.get("confirmar_nome_duplicado") || "") === "1";
    if (!nome) return jsonPrivado({ ok: false, mensagem: "Informe o nome do fornecedor." }, 400);
    if (documento && !((documento.length === 11 && cpf_valido(documento)) || (documento.length === 14 && cnpj_valido(documento)))) {
      return jsonPrivado({ ok: false, mensagem: "CPF/CNPJ inválido. Confira os dígitos ou deixe o campo vazio." }, 400);
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return jsonPrivado({ ok: false, mensagem: "Confira o formato do e-mail." }, 400);

    const nomeNormalizado = (v: string) => v.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim().toLocaleLowerCase("pt-BR");
    const rotuloFornecedor = (p: any) => [String(p.nome || ""), String(p.nome_fantasia || "")]
      .filter((v, i, a) => !!v && (i === 0 || nomeNormalizado(v) !== nomeNormalizado(a[0])))
      .join(" · ");
    const formatoFornecedor = (p: any, criado = false) => ({
      id: Number(p.id), nome: String(p.nome || ""), nome_fantasia: String(p.nome_fantasia || ""),
      rotulo: rotuloFornecedor(p), criado,
    });
    const c = await getConnection();
    try {
      const orc = (await c.execute("SELECT id FROM orc_orcamentos WHERE id = ? AND empresa_slug = ?", [s.orcamento_id, s.empresa_slug])).fetchone();
      if (!orc) { await c.rollback(); return jsonPrivado({ ok: false, mensagem: "O orçamento interno vinculado não está disponível." }, 404); }

      let existente: any = null;
      if (usarExistenteId) {
        existente = (await c.execute(
          "SELECT id, nome, nome_fantasia, documento, tipo, ativo FROM financas_pessoas WHERE id = ? AND empresa_slug = ? FOR UPDATE",
          [usarExistenteId, s.empresa_slug])).fetchone();
        const corresponde = existente && (documento
          ? String(existente.documento || "").replace(/\D/g, "") === documento
          : nomeNormalizado(String(existente.nome || "")) === nomeNormalizado(nome));
        if (!corresponde) {
          await c.rollback();
          return jsonPrivado({ ok: false, mensagem: "O cadastro selecionado não corresponde a este nome ou documento. Feche e tente novamente." }, 409);
        }
        if (Number(existente.ativo) !== 1) {
          await c.rollback();
          return jsonPrivado({ ok: false, mensagem: "Este cadastro está inativo. Ative-o no cadastro financeiro antes de usá-lo na proposta." }, 409);
        }
        if (existente.tipo === "cliente") {
          await c.execute("UPDATE financas_pessoas SET tipo = 'ambos' WHERE id = ? AND empresa_slug = ?", [existente.id, s.empresa_slug]);
          existente.tipo = "ambos";
        }
        const fantasiaAlternativa = nomeFantasia || (documento && nomeNormalizado(nome) !== nomeNormalizado(String(existente.nome || "")) ? nome : "");
        if (fantasiaAlternativa && !String(existente.nome_fantasia || "").trim()) {
          await c.execute("UPDATE financas_pessoas SET nome_fantasia = ? WHERE id = ? AND empresa_slug = ?", [fantasiaAlternativa, existente.id, s.empresa_slug]);
          existente.nome_fantasia = fantasiaAlternativa;
        }
        await c.commit();
        return jsonPrivado({ ok: true, fornecedor: formatoFornecedor(existente) });
      }

      if (documento) {
        existente = (await c.execute(
          "SELECT id, nome, nome_fantasia, documento, tipo, ativo FROM financas_pessoas WHERE empresa_slug = ? AND documento = ? ORDER BY id LIMIT 1 FOR UPDATE",
          [s.empresa_slug, documento])).fetchone();
        if (existente) {
          await c.rollback();
          const ativo = Number(existente.ativo) === 1;
          return jsonPrivado({
            ok: false, motivo: "documento", fornecedor: ativo ? formatoFornecedor(existente) : null,
            mensagem: ativo
              ? (existente.tipo === "cliente" ? "Este CPF/CNPJ já está na base como cliente. Se usar o cadastro existente, ele será marcado também como fornecedor." : "Este CPF/CNPJ já está cadastrado. Você pode usar o cadastro existente para evitar duplicidade.")
              : "Este CPF/CNPJ já está cadastrado, mas o registro está inativo. Ative-o no cadastro financeiro antes de usar.",
          }, 409);
        }
      } else {
        existente = (await c.execute(
          "SELECT id, nome, nome_fantasia, documento, tipo, ativo FROM financas_pessoas WHERE empresa_slug = ? AND lower(trim(nome)) = lower(?) ORDER BY id LIMIT 1 FOR UPDATE",
          [s.empresa_slug, nome])).fetchone();
        if (existente && !confirmarNomeDuplicado) {
          await c.rollback();
          return jsonPrivado({
            ok: false, motivo: "nome", fornecedor: Number(existente.ativo) === 1 ? formatoFornecedor(existente) : null,
            mensagem: Number(existente.ativo) === 1
              ? "Já existe um cadastro com este nome. Você pode usá-lo ou confirmar que deseja criar outro fornecedor com o mesmo nome."
              : "Já existe um cadastro inativo com este nome. Confira o cadastro financeiro antes de criar outro.",
          }, 409);
        }
        if (existente && Number(existente.ativo) !== 1) {
          await c.rollback();
          return jsonPrivado({ ok: false, mensagem: "Já existe um cadastro inativo com este nome. Confira o cadastro financeiro antes de criar outro." }, 409);
        }
      }

      const inserido = await c.execute(
        "INSERT INTO financas_pessoas (empresa_slug, tipo, nome, nome_fantasia, documento, email, telefone, ativo, criado_em) " +
        "VALUES (?, 'fornecedor', ?, ?, ?, ?, ?, 1, ?)",
        [s.empresa_slug, nome, nomeFantasia, documento, email, telefone, d.agora_iso()]);
      const novo = { id: Number(inserido.lastrowid), nome, nome_fantasia: nomeFantasia };
      await c.commit();
      return jsonPrivado({ ok: true, fornecedor: formatoFornecedor(novo, true) });
    } catch (e) {
      await c.rollback();
      throw e;
    } finally { await c.close(); }
  });
  post("orc_pub.salvar_proposta", "/orcamentos/solicitacoes/<int:sid>/propostas/salvar", async (sid: number) => {
    const u = exigirAcessoFila(); portal.checar_csrf();
    const s = await obterSolicitacao(sid);
    if (!(await podeVerSolicitacao(u, s))) abort(403);
    if (!s.empresa_slug || !s.orcamento_id) {
      flash("Atribua a obra e crie o orçamento interno antes de cadastrar propostas.", "erro");
      return redirectDetalhe(sid);
    }
    const fornecedorId = request().form.get("fornecedor_id", null, "int");
    const valor = d.para_centavos(getForm("valor"));
    const observacoes = getForm("condicoes");
    const cotacaoId = request().form.get("cotacao_id", null, "int");
    if (!fornecedorId || valor === null || valor <= 0) {
      flash("Selecione um fornecedor cadastrado e informe um valor maior que zero.", "erro");
      return redirectDetalhe(sid);
    }
    const files = (request().files.get("arquivos") || []).filter((a: any) => a.filename && a.size > 0);
    const invalidos = files.filter((a: any) => !TIPOS_PROPOSTA[String(a.filename).split(".").pop()?.toLowerCase() || ""]);
    const totalBytes = files.reduce((n: number, a: any) => n + a.size, 0);
    if (invalidos.length) {
      flash("Use arquivos PDF, Word (.doc/.docx) ou Excel (.xls/.xlsx).", "erro");
      return redirectDetalhe(sid);
    }
    if (files.some((a: any) => a.size > MAX_ARQUIVO) || totalBytes > MAX_ENVIO_ARQUIVOS) {
      flash("Cada arquivo pode ter até 15 MB e o conjunto enviado de uma vez até 48 MB.", "erro");
      return redirectDetalhe(sid);
    }
    const anexos = files.map((a: any) => ({
      nome: String(a.filename).slice(0, 200),
      tipo: TIPOS_PROPOSTA[String(a.filename).split(".").pop()?.toLowerCase() || ""],
      bytes: Buffer.from(a.read()),
    }));
    const c = await getConnection();
    try {
      const orc = (await c.execute("SELECT id, status FROM orc_orcamentos WHERE id = ? AND empresa_slug = ? FOR UPDATE", [s.orcamento_id, s.empresa_slug])).fetchone();
      const atual = (await c.execute("SELECT id, empresa_slug, orcamento_id, kanban_status, cotacao_escolhida_id FROM orc_pub_solicitacoes WHERE id = ? FOR UPDATE", [sid])).fetchone();
      if (!orc || !atual || atual.orcamento_id !== Number(s.orcamento_id) || atual.empresa_slug !== s.empresa_slug) {
        await c.rollback();
        flash("O orçamento vinculado não está disponível para esta solicitação.", "erro");
        return redirectDetalhe(sid);
      }
      if (orc.status === "lancado" || atual.kanban_status === "lancado") {
        await c.rollback();
        flash("Este pedido já foi lançado no contas a pagar; as propostas estão bloqueadas.", "erro");
        return redirectDetalhe(sid);
      }
      if (atual.cotacao_escolhida_id) {
        await c.rollback();
        flash("O cliente já escolheu uma proposta. Peça que ele altere a escolha pelo link antes de editar as opções.", "erro");
        return redirectDetalhe(sid);
      }
      const fornecedor = (await c.execute(
        "SELECT id FROM financas_pessoas WHERE id = ? AND empresa_slug = ? AND ativo = 1 AND tipo IN ('fornecedor', 'ambos')",
        [fornecedorId, s.empresa_slug])).fetchone();
      if (!fornecedor) {
        await c.rollback();
        flash("O fornecedor não está ativo no cadastro financeiro desta obra.", "erro");
        return redirectDetalhe(sid);
      }
      const total = Number((await c.execute("SELECT COUNT(*) AS n FROM orc_cotacoes WHERE orcamento_id = ?", [s.orcamento_id])).fetchone()?.n || 0);
      let id = Number(cotacaoId || 0);
      if (id) {
        const existente = (await c.execute("SELECT id, compartilhada_em FROM orc_cotacoes WHERE id = ? AND orcamento_id = ?", [id, s.orcamento_id])).fetchone();
        if (!existente) {
          await c.rollback();
          flash("A proposta selecionada não pertence a este pedido.", "erro");
          return redirectDetalhe(sid);
        }
        await c.execute("UPDATE orc_cotacoes SET pessoa_id = ?, valor = ?, frete = 0, obs = ?, compartilhada_em = NULL WHERE id = ? AND orcamento_id = ?",
          [fornecedorId, valor, observacoes, id, s.orcamento_id]);
        await c.execute("UPDATE orc_pub_anexos SET compartilhado = false, compartilhado_em = NULL WHERE solicitacao_id = ? AND cotacao_id = ?", [sid, id]);
      } else {
        if (total >= 4) {
          await c.rollback();
          flash("Cada pedido pode ter até quatro propostas. Edite uma existente para substituir os dados.", "erro");
          return redirectDetalhe(sid);
        }
        const inserted = await c.execute(
          "INSERT INTO orc_cotacoes (orcamento_id, pessoa_id, valor, frete, prazo_entrega, validade, forma_pagamento, parcelas, primeiro_venc, intervalo_dias, obs, criado_por, criado_em, compartilhada_em) " +
          "VALUES (?, ?, ?, 0, '', '', '', 1, '', 30, ?, ?, ?, NULL)",
          [s.orcamento_id, fornecedorId, valor, observacoes, u.id, agora()]);
        id = Number(inserted.lastrowid);
      }
      for (const a of anexos) {
        const path = "orcamentos-publicos/" + sid + "/propostas/" + randomUUID();
        await c.execute("INSERT INTO erp_arquivos (caminho, conteudo, tipo, tamanho) VALUES (?, ?, ?, ?)", [path, a.bytes, a.tipo, a.bytes.length]);
        await c.execute(
          "INSERT INTO orc_pub_anexos (solicitacao_id, cotacao_id, caminho, nome, tipo, tamanho, compartilhado, criado_em) VALUES (?, ?, ?, ?, ?, ?, false, ?)",
          [sid, id, path, a.nome, a.tipo, a.bytes.length, agora()]);
      }
      await c.commit();
      flash("Proposta salva. Ela só ficará visível ao cliente depois de ser disponibilizada.", "ok");
      return redirectDetalhe(sid, "?salva=" + id + "#proposta-" + id);
    } catch (e) {
      await c.rollback();
      throw e;
    } finally { await c.close(); }
  });
  post("orc_pub.remover_arquivo_proposta", "/orcamentos/solicitacoes/<int:sid>/propostas/<int:cid>/arquivo/<int:aid>/remover", async (sid: number, cid: number, aid: number) => {
    const u = exigirAcessoFila(); portal.checar_csrf();
    const s = await obterSolicitacao(sid);
    if (!(await podeVerSolicitacao(u, s))) abort(403);
    if (!s.empresa_slug || !s.orcamento_id || (!u.admin && !(await portal.pode_ver_modulo(u, s.empresa_slug, "orcamentos")))) abort(403);
    const c = await getConnection();
    let estavaPublicado = false;
    try {
      const orc = (await c.execute("SELECT id, status FROM orc_orcamentos WHERE id = ? AND empresa_slug = ? FOR UPDATE", [s.orcamento_id, s.empresa_slug])).fetchone();
      const atual = (await c.execute("SELECT id, orcamento_id, kanban_status, cotacao_escolhida_id FROM orc_pub_solicitacoes WHERE id = ? FOR UPDATE", [sid])).fetchone();
      const cotacao = (await c.execute("SELECT id, compartilhada_em FROM orc_cotacoes WHERE id = ? AND orcamento_id = ?", [cid, s.orcamento_id])).fetchone();
      const arquivo = (await c.execute("SELECT caminho FROM orc_pub_anexos WHERE id = ? AND solicitacao_id = ? AND cotacao_id = ?", [aid, sid, cid])).fetchone();
      if (!orc || !atual || !cotacao || !arquivo || Number(atual.orcamento_id) !== Number(orc.id)) {
        await c.rollback();
        abort(404);
      }
      if (orc.status === "lancado" || atual.kanban_status === "lancado" || Number(atual.cotacao_escolhida_id || 0) === cid) {
        await c.rollback();
        flash("Não é possível remover anexos depois que a proposta foi escolhida ou lançada.", "erro");
        return redirectDetalhe(sid);
      }
      estavaPublicado = Boolean(cotacao.compartilhada_em);
      if (estavaPublicado) {
        await c.execute("UPDATE orc_cotacoes SET compartilhada_em = NULL WHERE id = ?", [cid]);
        await c.execute("UPDATE orc_pub_anexos SET compartilhado = false, compartilhado_em = NULL WHERE solicitacao_id = ? AND cotacao_id = ?", [sid, cid]);
      }
      await c.execute("DELETE FROM erp_arquivos WHERE caminho = ?", [arquivo.caminho]);
      await c.commit();
    } catch (e) {
      await c.rollback();
      throw e;
    } finally { await c.close(); }
    flash(estavaPublicado ? "Arquivo removido. A proposta foi retirada do acompanhamento e precisa ser disponibilizada novamente." : "Arquivo removido da proposta.", "ok");
    return redirectDetalhe(sid);
  });
  post("orc_pub.publicar", "/orcamentos/solicitacoes/<int:sid>/publicar", async (sid: number) => {
    const u = exigirAcessoFila(); portal.checar_csrf();
    const s = await obterSolicitacao(sid);
    if (!(await podeVerSolicitacao(u, s))) abort(403);
    const texto = getForm("resposta");
    const ids = Array.from(new Set(request().form.getlist("proposta_ids").map((x: any) => Number(x)).filter((x: number) => Number.isSafeInteger(x) && x > 0)));
    if (ids.length > 4) {
      flash("Selecione no máximo quatro propostas por pedido.", "erro");
      return redirectDetalhe(sid);
    }
    if (!s.empresa_slug || !s.orcamento_id || (!ids.length && !texto)) {
      flash("Crie o orçamento interno e selecione ao menos uma proposta para disponibilizar ao cliente.", "erro");
      return redirectDetalhe(sid);
    }
    const c = await getConnection();
    let enviarAviso = false;
    const publicadoEm = agora();
    try {
      const orc = (await c.execute("SELECT id, status FROM orc_orcamentos WHERE id = ? AND empresa_slug = ? FOR UPDATE", [s.orcamento_id, s.empresa_slug])).fetchone();
      const atual = (await c.execute("SELECT id, lote_id, orcamento_id, kanban_status, cotacao_escolhida_id FROM orc_pub_solicitacoes WHERE id = ? FOR UPDATE", [sid])).fetchone();
      if (!orc || !atual || atual.lote_id !== Number(s.lote_id) || atual.orcamento_id !== Number(s.orcamento_id)) {
        await c.rollback();
        flash("O orçamento vinculado não está disponível para publicação.", "erro");
        return redirectDetalhe(sid);
      }
      if (orc.status === "lancado" || atual.kanban_status === "lancado" || atual.cotacao_escolhida_id) {
        await c.rollback();
        flash("Este pedido já foi escolhido ou lançado; não é possível alterar as propostas publicadas.", "erro");
        return redirectDetalhe(sid);
      }
      const drafts = ids.length ? (await c.execute(
        "SELECT c.id FROM orc_cotacoes c JOIN financas_pessoas p ON p.id = c.pessoa_id AND p.empresa_slug = ? " +
        "WHERE c.orcamento_id = ? AND c.valor > 0 AND c.compartilhada_em IS NULL AND c.id IN (" + ids.map(() => "?").join(",") + ")",
        [s.empresa_slug, s.orcamento_id, ...ids])).rows : [];
      if (ids.length && drafts.length !== ids.length) {
        await c.rollback();
        flash("Uma das propostas não existe neste pedido ou já foi disponibilizada.", "erro");
        return redirectDetalhe(sid);
      }
      if (!ids.length && texto === String(s.resposta_publicada_texto || "")) {
        await c.rollback();
        flash("Selecione uma nova proposta ou escreva uma atualização para o cliente.", "erro");
        return redirectDetalhe(sid);
      }
      const lote = (await c.execute("SELECT id, contato_telefone, contato_email, whatsapp_opt_in, whatsapp_opt_out_em FROM orc_pub_lotes WHERE id = ?", [s.lote_id])).fetchone();
      if (!lote) { await c.rollback(); abort(404); }
      for (const id of ids) {
        await c.execute(
          "UPDATE orc_cotacoes SET compartilhada_em = ? WHERE id = ? AND orcamento_id = ?",
          [publicadoEm, id, s.orcamento_id]);
        await c.execute(
          "UPDATE orc_pub_anexos SET compartilhado = true, compartilhado_em = ? WHERE solicitacao_id = ? AND cotacao_id = ?",
          [publicadoEm, sid, id]);
      }
      const event = await c.execute("INSERT INTO orc_pub_eventos (solicitacao_id, autor_id, tipo, texto, compartilhado, criado_em) VALUES (?, ?, 'publicacao', 'Propostas disponibilizadas.', false, ?)",
        [sid, u.id, publicadoEm]);
      const eventId = Number(event.lastrowid);
      await c.execute("UPDATE orc_pub_solicitacoes SET resposta_publicada_texto = ?, resposta_publicada_em = ?, etapa_publica = ?, status_interno = 'preparando_resposta', atualizado_em = ? WHERE id = ?",
        [texto, publicadoEm, etapaPublicaDoKanban(String(atual.kanban_status || "entrada"), true), publicadoEm, sid]);
      if (texto && texto !== String(s.resposta_publicada_texto || "")) await c.execute(
        "INSERT INTO orc_pub_eventos (solicitacao_id, autor_id, tipo, texto, compartilhado, criado_em) VALUES (?, ?, 'nota', ?, true, ?)",
        [sid, u.id, texto, publicadoEm]);
      await addEvent(c, sid, u.id, "etapa", ids.length ? "Novas propostas disponibilizadas" : "Atualização da resposta", true);
      if (lote.whatsapp_opt_in && !lote.whatsapp_opt_out_em) await enqueue(c, Number(lote.id), sid, "whatsapp", "resposta", lote.contato_telefone, "publicacao:" + eventId + ":whatsapp");
      await enqueue(c, Number(lote.id), sid, "email", "resposta", lote.contato_email, "publicacao:" + eventId + ":email");
      enviarAviso = true;
      await c.commit();
    } catch (e) {
      await c.rollback();
      throw e;
    } finally { await c.close(); }
    if (enviarAviso) agendarFila();
    if (enviarAviso) flash("Propostas disponibilizadas; o aviso ao cliente foi colocado na fila.", "ok");
    return redirectDetalhe(sid);
  });
  post("orc_pub.processar", "/orcamentos-publicos/worker", async () => {
    const secret = process.env.ERP_ORCAMENTOS_WORKER_SECRET || "";
    const authorization = request().headers.get("authorization") || "";
    const supplied = Buffer.from(authorization.replace(/^Bearer\s+/i, ""));
    const expected = Buffer.from(secret);
    if (!secret || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) abort(403);
    return jsonPrivado(await processarFila(20));
  });
}

function redirectDetalhe(sid: number, sufixo = "") {
  const r = makeResponse("");
  r.status = 303;
  r.headers.set("Location", "/erp/orcamentos/solicitacoes/" + sid + sufixo);
  return r;
}
function exigirAcessoFila() {
  const u = g().portal_user;
  if (!u) abort(403);
  if (u.admin) return u;
  return u;
}
async function podeVerSolicitacao(u: any, s: any) {
  if (u?.admin) return true;
  if (!s.empresa_slug) {
    for (const slug of EMPRESAS) if (await portal.pode_ver_modulo(u, slug, "orcamentos")) return true;
    return false;
  }
  return portal.pode_ver_modulo(u, s.empresa_slug, "orcamentos");
}
async function contextoFila(u: any) {
  const lista = await portal.empresas_com_status();
  for (const slug of EMPRESAS) {
    if (!u.admin && !(await portal.pode_ver_modulo(u, slug, "orcamentos"))) continue;
    const empresa = lista.find((e: any) => e.slug === slug);
    if (empresa) return {
      empresa, t: empresa.tema_full, modulos: portal.modulos_da_empresa(empresa), orc_ativo: "quadro",
    };
  }
  abort(403);
}
async function obterSolicitacao(id: number) {
  const s = await q1("SELECT s.*, l.id AS lote_id, l.contato_nome, l.contato_email, l.contato_telefone FROM orc_pub_solicitacoes s JOIN orc_pub_lotes l ON l.id = s.lote_id WHERE s.id = ?", [id]);
  if (!s) abort(404);
  return s;
}

/** Durable worker endpoint: rows are claimed atomically and can be retried after failures. */
export function mensagemEmailOrcamento(evento: string, nome: string, link: string) {
  const pronto = evento === "resposta";
  return {
    assunto: pronto ? "Seu orçamento está pronto para consulta" : "Recebemos sua solicitação de orçamento",
    corpo: pronto
      ? "Olá " + nome + ",\n\nA resposta ao seu pedido de orçamento está disponível para consulta neste link:\n" + link + "\n\nAtenciosamente,\nGrupo Capuzzo"
      : "Olá " + nome + ",\n\nRecebemos sua solicitação de orçamento. Você pode acompanhar o andamento pelo link abaixo:\n" + link + "\n\nAtenciosamente,\nGrupo Capuzzo",
  };
}

/** Durable worker endpoint: rows are claimed atomically and can be retried after failures. */
export async function processarFila(max = 10) {
  let enviados = 0, falhas = 0;
  for (let i = 0; i < Math.min(Math.max(max, 1), 50); i++) {
    const requeueBefore = new Date(Date.now() - 15 * 60 * 1000).toISOString().slice(0, 19).replace("T", " ");
    const job = await q1(
      "WITH alvo AS (SELECT id FROM orc_pub_notificacoes WHERE canal IN ('whatsapp','email') AND tentativas < 8 AND ((estado IN ('pendente','falha') AND proxima_tentativa_em <= ?) OR (estado = 'enviando' AND atualizado_em <= ?)) ORDER BY criado_em, id FOR UPDATE SKIP LOCKED LIMIT 1) " +
      "UPDATE orc_pub_notificacoes n SET estado = 'enviando', tentativas = n.tentativas + 1, atualizado_em = ? FROM alvo WHERE n.id = alvo.id RETURNING n.*",
      [agora(), requeueBefore, agora()]);
    if (!job) break;
    try {
      const lot = await q1("SELECT token_id, contato_nome, contato_email, whatsapp_opt_in, whatsapp_opt_out_em FROM orc_pub_lotes WHERE id = ?", [job.lote_id]);
      if (!lot) throw new Error("lote indisponível");
      const link = linkAcompanhamento(lot.token_id);
      if (job.canal === "email") {
        const mensagem = mensagemEmailOrcamento(job.evento, lot.contato_nome, link);
        await gmail.send_gmail_message(job.destinatario || lot.contato_email, mensagem.assunto, mensagem.corpo);
      } else {
        if (!lot.whatsapp_opt_in || lot.whatsapp_opt_out_em) {
          await run("UPDATE orc_pub_notificacoes SET estado = 'ignorado', erro = NULL, atualizado_em = ? WHERE id = ?", [agora(), job.id]);
          continue;
        }
        await enviarWhatsApp(job.destinatario, job.evento, lot.contato_nome, link);
      }
      await run("UPDATE orc_pub_notificacoes SET estado = 'enviado', erro = NULL, enviado_em = ?, atualizado_em = ? WHERE id = ?", [agora(), agora(), job.id]);
      enviados++;
    } catch {
      const attempt = Number(job.tentativas || 1);
      const delayMinutes = Math.min(60, Math.pow(2, Math.max(attempt - 1, 0)));
      const msg = job.canal === "email"
        ? "Falha ao enviar e-mail. Verifique a conexão do Gmail."
        : "Falha ao enviar a atualização por WhatsApp.";
      await run("UPDATE orc_pub_notificacoes SET estado = 'falha', erro = ?, proxima_tentativa_em = ?, atualizado_em = ? WHERE id = ?",
        [msg, new Date(Date.now() + delayMinutes * 60000).toISOString().slice(0, 19).replace("T", " "), agora(), job.id]);
      falhas++;
    }
  }
  return { enviados, falhas };
}
async function enviarWhatsApp(to: string, evento: string, nome: string, link: string) {
  const access = process.env.WHATSAPP_ACCESS_TOKEN || "";
  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID || "";
  const version = process.env.WHATSAPP_GRAPH_API_VERSION || "v27.0";
  const template = evento === "resposta" ? process.env.WHATSAPP_TEMPLATE_ORCAMENTO_RESPOSTA : process.env.WHATSAPP_TEMPLATE_ORCAMENTO_RECEBIDO;
  const language = process.env.WHATSAPP_TEMPLATE_LANGUAGE || "pt_BR";
  if (!access || !phoneId || !template) throw new Error("WhatsApp Cloud API não configurada.");
  const resp = await fetch("https://graph.facebook.com/" + version + "/" + phoneId + "/messages", {
    method: "POST",
    headers: { Authorization: "Bearer " + access, "Content-Type": "application/json" },
    body: JSON.stringify({
      messaging_product: "whatsapp", to, type: "template",
      template: { name: template, language: { code: language }, components: [{ type: "body", parameters: [{ type: "text", text: nome }, { type: "text", text: link }] }] },
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (!resp.ok) throw new Error("WhatsApp Cloud API retornou HTTP " + resp.status + ".");
}
