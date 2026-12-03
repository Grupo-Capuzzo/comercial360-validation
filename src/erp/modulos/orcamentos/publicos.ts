/* eslint-disable @typescript-eslint/no-explicit-any */
// Ciclo externo do solicitante. Os orçamentos internos permanecem separados.
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { after } from "next/server";
import {
  abort, g, get, getConnection, jsonify, makeResponse, montarPublico, post,
  q, q1, render_template, request, run, sendFile,
} from "../../core/flask";
import { lerArquivo, salvarArquivo } from "../../core/arquivos";
import * as portal from "../portal";
import * as d from "../financas/dados";
import { send_gmail_message } from "../../base/gmail_integration";

const MATERIAIS = ["Hidráulico", "Elétrico", "Alvenaria/Construção", "Pintura", "Revestimento/Acabamento", "Climatização", "Esquadrias", "Iluminação", "Ferramentas", "Outro"];
const ANDARES = ["Subsolo", "Térreo", "1º andar", "2º andar", "3º andar", "4º andar", "5º andar"];
const URGENCIAS = ["baixa", "normal", "alta", "critica"];
const URGENCIA_NOME: Record<string, string> = { baixa: "Baixa", normal: "Normal", alta: "Alta", critica: "Crítica" };
const ETAPAS_PUBLICAS = ["recebido", "analise", "cotando", "preparando", "disponivel", "encerrado"];
const ETAPA_NOME: Record<string, string> = {
  recebido: "Recebido", analise: "Em análise", cotando: "Cotando",
  preparando: "Preparando resposta", disponivel: "Disponível para visualizar", encerrado: "Encerrado",
};
const STATUS_INTERNOS = ["triagem", "em_analise", "cotando", "preparando_resposta", "encerrado"];
const STATUS_NOME: Record<string, string> = {
  triagem: "Triagem", em_analise: "Em análise", cotando: "Cotando",
  preparando_resposta: "Preparando resposta", encerrado: "Encerrado",
};
const EMPRESAS = ["ethernexus", "grao", "worldgym"];
const EMPRESA_NOME: Record<string, string> = { ethernexus: "Ether Nexus", grao: "Grão", worldgym: "World Gym" };
const MAX_ARQUIVO = 15 * 1024 * 1024;
const MAX_ENVIO_ARQUIVOS = 48 * 1024 * 1024;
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
function normalizarTelefone(v: string) {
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
function formPage(error = "") {
  return respostaPrivada(render_template("orcamentos/publico/solicitar.html", {
    erro: error, materiais: MATERIAIS, andares: ANDARES,
    obras: [["ethernexus", "Ether Nexus"], ["grao", "Grão"], ["worldgym", "World Gym"], ["outro", "Outro"]],
  }));
}
function addEvent(c: any, id: number, autor: number | null, tipo: string, texto: string, compartilhado: boolean) {
  return c.execute("INSERT INTO orc_pub_eventos (solicitacao_id, autor_id, tipo, texto, compartilhado, criado_em) VALUES (?, ?, ?, ?, ?, ?)",
    [id, autor, tipo, texto, compartilhado, agora()]);
}
async function enqueue(c: any, loteId: number, solicitacaoId: number | null, channel: string, evento: string, destination: string, key: string) {
  await c.execute(
    "INSERT INTO orc_pub_notificacoes (lote_id, solicitacao_id, canal, evento, destinatario, payload, estado, idempotencia_key, tentativas, proxima_tentativa_em, criado_em, atualizado_em) " +
    "VALUES (?, ?, ?, ?, ?, ?, 'pendente', ?, 0, ?, ?, ?) ON CONFLICT (idempotencia_key) DO NOTHING",
    [loteId, solicitacaoId, channel, evento, destination, {}, key, agora(), agora(), agora()]);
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
      const obraOutro = String(form.get("obra_outro_" + i) || "").trim();
      const itens = String(form.get("itens_" + i) || "").trim();
      const materiais = form.getlist("material_" + i).filter((x) => MATERIAIS.includes(x));
      const materialOutro = String(form.get("material_outro_" + i) || "").trim();
      const andares = form.getlist("andar_" + i).filter((x) => ANDARES.includes(x));
      const prazo = String(form.get("prazo_" + i) || "").trim();
      const urgencia = String(form.get("urgencia_" + i) || "");
      const dataISO = /^\d{4}-\d{2}-\d{2}$/.test(prazo) ? new Date(prazo + "T00:00:00Z") : null;
      const parseData = !!dataISO && !Number.isNaN(dataISO.getTime()) && dataISO.toISOString().slice(0, 10) === prazo;
      if (!["ethernexus", "grao", "worldgym", "outro"].includes(obra) ||
          (obra === "outro" && !obraOutro) || !itens || !materiais.length ||
          (materiais.includes("Outro") && !materialOutro) || (obra === "ethernexus" && !andares.length) ||
          !parseData || !URGENCIAS.includes(urgencia)) {
        return formPage("Revise os campos obrigatórios de cada solicitação.");
      }
      const anexos = (request().files.get("anexo_" + i) ?? []).filter((a: any) => a.filename && a.size > 0);
      if (anexos.some((a: any) => a.size > MAX_ARQUIVO)) return formPage("Cada arquivo deve ter no máximo 15 MB.");
      pedidos.push({
        obra, obraOutro, itens, materiais, materialOutro, andares, prazo, urgencia,
        prazoExplicacao: String(form.get("prazo_explicacao_" + i) || "").trim(),
        loja: String(form.get("loja_" + i) || "").trim(),
        observacoes: String(form.get("observacoes_" + i) || "").trim(),
        anexos,
      });
    }
    const totalBytes = pedidos.reduce((s, p) => s + p.anexos.reduce((n: number, a: any) => n + a.size, 0), 0);
    if (totalBytes > MAX_ENVIO_ARQUIVOS) return formPage("Os arquivos deste envio ultrapassam a capacidade técnica de 48 MB.");
    let tokenData: ReturnType<typeof montarTokenEHash>;
    let trackingUrl = "";
    try { tokenData = montarTokenEHash(); trackingUrl = linkAcompanhamento(tokenData.id); }
    catch { return formPage("O serviço de acompanhamento ainda não está configurado. Tente novamente mais tarde."); }
    const c = await getConnection();
    let loteId = 0;
    try {
      const lot = await c.execute(
        "INSERT INTO orc_pub_lotes (token_id, token_hash, contato_nome, contato_telefone, contato_email, whatsapp_opt_in, whatsapp_opt_in_em, whatsapp_opt_in_versao, criado_em, ip_hash, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [tokenData.id, tokenData.hash, nome, telefone, email, whatsappOptIn, whatsappOptIn ? agora() : null, whatsappOptIn ? "orcamentos-publicos-v1" : "", agora(), dHash((tokenSecret() || "ip") + ":" + request().remote_addr), request().user_agent.slice(0, 300)]);
      loteId = Number(lot.lastrowid);
      for (const p of pedidos) {
        const empresa = p.obra === "outro" ? null : p.obra;
        const ins = await c.execute(
          "INSERT INTO orc_pub_solicitacoes (lote_id, obra, obra_outro, itens_quantidades, materiais, material_outro, andares, prazo_desejado, prazo_explicacao, urgencia, loja_recomendada, observacoes, status_interno, etapa_publica, empresa_slug, criado_em, atualizado_em) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'triagem', 'recebido', ?, ?, ?)",
          [loteId, p.obra, p.obraOutro, p.itens, p.materiais, p.materialOutro, p.andares, p.prazo, p.prazoExplicacao, p.urgencia, p.loja, p.observacoes, empresa, agora(), agora()]);
        const id = Number(ins.lastrowid);
        await addEvent(c, id, null, "etapa", "Recebido", true);
        for (const a of p.anexos) {
          const path = "orcamentos-publicos/" + id + "/" + randomUUID();
          const bytes = a.read();
          await c.execute("INSERT INTO erp_arquivos (caminho, conteudo, tipo, tamanho) VALUES (?, ?, ?, ?)", [path, Buffer.from(bytes), a.mimetype || "application/octet-stream", bytes.length]);
          await c.execute(
            "INSERT INTO orc_pub_anexos (solicitacao_id, caminho, nome, tipo, tamanho, compartilhado, criado_em) VALUES (?, ?, ?, ?, ?, false, ?)",
            [id, path, String(a.filename).slice(0, 200), a.mimetype || "application/octet-stream", a.size, agora()]);
        }
        await enqueue(c, loteId, id, "email", "recebido", email, "lote:" + loteId + ":recebido:email");
        if (whatsappOptIn) await enqueue(c, loteId, id, "whatsapp", "recebido", telefone, "lote:" + loteId + ":recebido:whatsapp");
      }
      await c.commit();
    } catch (e) {
      await c.rollback();
      throw e;
    } finally { await c.close(); }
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
    const lot = await q1("SELECT id, whatsapp_opt_out_em FROM orc_pub_lotes WHERE token_hash = ?", [dHash(token)]);
    if (!lot) return jsonPrivado({ erro: "Link inválido ou expirado." }, 404);
    const solicitacoes = await q(
      "SELECT id, obra, obra_outro, prazo_desejado, urgencia, etapa_publica, resposta_publicada_texto, resposta_publicada_em FROM orc_pub_solicitacoes WHERE lote_id = ? ORDER BY id",
      [lot.id]);
    const out = [];
    for (const s of solicitacoes) {
      const [eventos, arquivos] = await Promise.all([
        q("SELECT e.tipo, e.texto, e.criado_em FROM orc_pub_eventos e JOIN orc_pub_solicitacoes s ON s.id = e.solicitacao_id WHERE e.solicitacao_id = ? AND e.compartilhado = true AND (e.tipo = 'etapa' OR (e.tipo = 'nota' AND s.resposta_publicada_em IS NOT NULL AND e.criado_em <= s.resposta_publicada_em)) ORDER BY e.id", [s.id]),
        s.resposta_publicada_em ? q("SELECT id, nome, tipo, tamanho FROM orc_pub_anexos WHERE solicitacao_id = ? AND compartilhado = true AND compartilhado_em IS NOT NULL AND compartilhado_em <= ? ORDER BY id", [s.id, s.resposta_publicada_em]) : Promise.resolve([]),
      ]);
      out.push({
        obra: s.obra === "outro" ? s.obra_outro : EMPRESA_NOME[s.obra] || s.obra,
        prazo: s.prazo_desejado, urgencia: URGENCIA_NOME[s.urgencia] || s.urgencia,
        etapa: ETAPA_NOME[s.etapa_publica] || "Recebido", eventos,
        resposta: s.resposta_publicada_em ? s.resposta_publicada_texto : "",
        arquivos: arquivos.map((a: any) => ({ id: Number(a.id), nome: a.nome, tipo: a.tipo, tamanho: Number(a.tamanho) })),
      });
    }
    return jsonPrivado({ solicitacoes: out, whatsapp_ativo: !lot.whatsapp_opt_out_em });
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
      "SELECT a.caminho, a.nome, a.tipo FROM orc_pub_anexos a JOIN orc_pub_solicitacoes s ON s.id = a.solicitacao_id WHERE a.id = ? AND a.compartilhado = true AND a.compartilhado_em IS NOT NULL AND a.compartilhado_em <= s.resposta_publicada_em AND s.lote_id = ? AND s.resposta_publicada_em IS NOT NULL",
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
    const u = exigirAcessoFila();
    const layout = await contextoFila(u);
    const a = request().args;
    let sql = "SELECT s.*, l.contato_nome, l.contato_email, l.contato_telefone FROM orc_pub_solicitacoes s JOIN orc_pub_lotes l ON l.id = s.lote_id WHERE 1=1";
    const p: any[] = [];
    const obra = String(a.get("obra") || ""), etapa = String(a.get("etapa") || ""), urgencia = String(a.get("urgencia") || ""), responsavel = a.get("responsavel", null, "int");
    if (["ethernexus", "grao", "worldgym", "outro"].includes(obra)) { sql += " AND s.obra = ?"; p.push(obra); }
    if (STATUS_INTERNOS.includes(etapa)) { sql += " AND s.status_interno = ?"; p.push(etapa); }
    if (URGENCIAS.includes(urgencia)) { sql += " AND s.urgencia = ?"; p.push(urgencia); }
    if (responsavel) { sql += " AND s.responsavel_id = ?"; p.push(responsavel); }
    sql += " ORDER BY CASE WHEN s.prazo_desejado < ? THEN 0 ELSE 1 END, s.prazo_desejado ASC, CASE s.urgencia WHEN 'critica' THEN 0 WHEN 'alta' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, s.id DESC";
    p.push(hojeSP());
    const rows = await q(sql, p);
    const visiveis = [];
    for (const row of rows) if (await podeVerSolicitacao(u, row)) visiveis.push(row);
    const usuarios = await q("SELECT id, nome FROM portal_usuarios WHERE ativo = 1 ORDER BY nome");
    return render_template("orcamentos/solicitacoes.html", {
      ...layout,
      rows: visiveis, usuarios, filtros: { obra, etapa, urgencia, responsavel },
      empresa_nome: EMPRESA_NOME, status_nome: STATUS_NOME, urgencia_nome: URGENCIA_NOME,
    });
  });
  get("orc_pub.detalhe", "/orcamentos/solicitacoes/<int:sid>", async (sid: number) => {
    const u = exigirAcessoFila();
    const layout = await contextoFila(u);
    const s = await obterSolicitacao(sid);
    if (!(await podeVerSolicitacao(u, s))) abort(403);
    const [eventos, arquivos, usuarios, orcamentos] = await Promise.all([
      q("SELECT e.*, u.nome AS autor FROM orc_pub_eventos e LEFT JOIN portal_usuarios u ON u.id = e.autor_id WHERE e.solicitacao_id = ? ORDER BY e.id DESC", [sid]),
      q("SELECT id, nome, tipo, tamanho, compartilhado, criado_em FROM orc_pub_anexos WHERE solicitacao_id = ? ORDER BY id DESC", [sid]),
      q("SELECT id, nome FROM portal_usuarios WHERE ativo = 1 ORDER BY nome"),
      s.empresa_slug ? q("SELECT id, titulo, status FROM orc_orcamentos WHERE empresa_slug = ? ORDER BY id DESC LIMIT 200", [s.empresa_slug]) : Promise.resolve([]),
    ]);
    const lot = await q1("SELECT contato_nome, contato_email, contato_telefone, whatsapp_opt_in, whatsapp_opt_in_em, whatsapp_opt_out_em FROM orc_pub_lotes WHERE id = ?", [s.lote_id]);
    return render_template("orcamentos/solicitacao.html", {
      ...layout,
      s: { ...s, ...(lot || {}) }, eventos, arquivos, usuarios, orcamentos,
      empresas: EMPRESA_NOME, status_nome: STATUS_NOME, etapas_nome: ETAPA_NOME, urgencia_nome: URGENCIA_NOME,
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
    const total = files.reduce((n: number, a: any) => n + a.size, 0);
    if (total > MAX_ENVIO_ARQUIVOS || files.some((a: any) => a.size > MAX_ARQUIVO)) abort(413, "Limite técnico de arquivos excedido.");
    for (const a of files) {
      const path = "orcamentos-publicos/" + sid + "/" + randomUUID();
      await salvarArquivo(path, a.read(), a.mimetype || "application/octet-stream");
      await run("INSERT INTO orc_pub_anexos (solicitacao_id, caminho, nome, tipo, tamanho, compartilhado, autor_id, criado_em) VALUES (?, ?, ?, ?, ?, false, ?, ?)",
        [sid, path, String(a.filename).slice(0, 200), a.mimetype || "application/octet-stream", a.size, u.id, agora()]);
    }
    return redirectDetalhe(sid);
  });
  post("orc_pub.compartilhar_arquivo", "/orcamentos/solicitacoes/<int:sid>/arquivo/<int:aid>/compartilhar", async (sid: number, aid: number) => {
    const u = exigirAcessoFila(); portal.checar_csrf();
    const s = await obterSolicitacao(sid);
    if (!(await podeVerSolicitacao(u, s))) abort(403);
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
    const orc = oid ? await q1("SELECT id FROM orc_orcamentos WHERE id = ? AND empresa_slug = ?", [oid, s.empresa_slug]) : null;
    if (!orc) abort(404);
    await run("UPDATE orc_pub_solicitacoes SET orcamento_id = ?, status_interno = 'cotando', atualizado_em = ? WHERE id = ?", [oid, agora(), sid]);
    await run("INSERT INTO orc_pub_eventos (solicitacao_id, autor_id, tipo, texto, compartilhado, criado_em) VALUES (?, ?, 'interno', ?, false, ?)",
      [sid, u.id, "Solicitação vinculada ao orçamento interno #" + oid + ".", agora()]);
    return redirectDetalhe(sid);
  });
  post("orc_pub.criar_orcamento", "/orcamentos/solicitacoes/<int:sid>/criar-orcamento", async (sid: number) => {
    const u = exigirAcessoFila(); portal.checar_csrf();
    const s = await obterSolicitacao(sid);
    if (!(await podeVerSolicitacao(u, s))) abort(403);
    if (!s.empresa_slug) abort(400, "Atribua a solicitação a uma empresa antes de criar o orçamento.");
    if (!u.admin && !(await portal.pode_ver_modulo(u, s.empresa_slug, "orcamentos"))) abort(403);
    if (s.orcamento_id) return redirectDetalhe(sid);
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
  post("orc_pub.publicar", "/orcamentos/solicitacoes/<int:sid>/publicar", async (sid: number) => {
    const u = exigirAcessoFila(); portal.checar_csrf();
    const s = await obterSolicitacao(sid);
    if (!(await podeVerSolicitacao(u, s))) abort(403);
    const texto = getForm("resposta");
    if (!texto) abort(400, "Escreva a resposta ao solicitante.");
    if (!s.empresa_slug) abort(400, "Atribua a solicitação a uma empresa antes de publicar a resposta.");
    const lote = await q1("SELECT l.id, l.contato_email, l.contato_telefone, l.whatsapp_opt_in, l.whatsapp_opt_out_em FROM orc_pub_solicitacoes s JOIN orc_pub_lotes l ON l.id = s.lote_id WHERE s.id = ?", [sid]);
    if (!lote) abort(404);
    const c = await getConnection();
    try {
      const publication = await c.execute("INSERT INTO orc_pub_eventos (solicitacao_id, autor_id, tipo, texto, compartilhado, criado_em) VALUES (?, ?, 'publicacao', 'Resposta disponibilizada.', false, ?)",
        [sid, u.id, agora()]);
      const eventId = Number(publication.lastrowid);
      await c.execute("UPDATE orc_pub_solicitacoes SET resposta_publicada_texto = ?, resposta_publicada_em = ?, etapa_publica = 'disponivel', status_interno = 'preparando_resposta', atualizado_em = ? WHERE id = ?",
        [texto, agora(), agora(), sid]);
      await c.execute("INSERT INTO orc_pub_eventos (solicitacao_id, autor_id, tipo, texto, compartilhado, criado_em) VALUES (?, ?, 'etapa', 'Disponível para visualizar', true, ?)",
        [sid, u.id, agora()]);
      await enqueue(c, Number(lote.id), sid, "email", "resposta", lote.contato_email, "publicacao:" + eventId + ":email");
      if (lote.whatsapp_opt_in && !lote.whatsapp_opt_out_em) await enqueue(c, Number(lote.id), sid, "whatsapp", "resposta", lote.contato_telefone, "publicacao:" + eventId + ":whatsapp");
      await c.commit();
    } catch (e) {
      await c.rollback();
      throw e;
    } finally { await c.close(); }
    agendarFila();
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

function redirectDetalhe(sid: number) {
  const r = makeResponse("");
  r.status = 303;
  r.headers.set("Location", "/erp/orcamentos/solicitacoes/" + sid);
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
      empresa, t: empresa.tema_full, modulos: portal.modulos_da_empresa(empresa), orc_ativo: "solicitacoes",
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
export async function processarFila(max = 10) {
  let enviados = 0, falhas = 0;
  for (let i = 0; i < Math.min(Math.max(max, 1), 50); i++) {
    const requeueBefore = new Date(Date.now() - 15 * 60 * 1000).toISOString().slice(0, 19).replace("T", " ");
    const job = await q1(
      "WITH alvo AS (SELECT id FROM orc_pub_notificacoes WHERE tentativas < 8 AND ((estado IN ('pendente','falha') AND proxima_tentativa_em <= ?) OR (estado = 'enviando' AND atualizado_em <= ?)) ORDER BY criado_em, id FOR UPDATE SKIP LOCKED LIMIT 1) " +
      "UPDATE orc_pub_notificacoes n SET estado = 'enviando', tentativas = n.tentativas + 1, atualizado_em = ? FROM alvo WHERE n.id = alvo.id RETURNING n.*",
      [agora(), requeueBefore, agora()]);
    if (!job) break;
    try {
      const lot = await q1("SELECT token_id, contato_nome, whatsapp_opt_out_em FROM orc_pub_lotes WHERE id = ?", [job.lote_id]);
      if (!lot) throw new Error("lote indisponível");
      if (job.canal === "whatsapp" && lot.whatsapp_opt_out_em) {
        await run("UPDATE orc_pub_notificacoes SET estado = 'ignorado', atualizado_em = ? WHERE id = ?", [agora(), job.id]);
        continue;
      }
      const link = linkAcompanhamento(lot.token_id);
      const subject = job.evento === "resposta" ? "Sua resposta de orçamento está disponível" : "Recebemos sua solicitação de orçamento";
      const text = job.evento === "resposta"
        ? "Olá " + lot.contato_nome + ", a equipe disponibilizou uma resposta para sua solicitação. Acesse o acompanhamento privado: " + link + " Para parar avisos por WhatsApp, use o controle dessa página."
        : "Olá " + lot.contato_nome + ", recebemos sua solicitação de orçamento. Acompanhe o andamento pelo link privado: " + link + " Para parar avisos por WhatsApp, use o controle dessa página.";
      if (job.canal === "email") await send_gmail_message(job.destinatario, subject, text);
      else await enviarWhatsApp(job.destinatario, job.evento, lot.contato_nome, link);
      await run("UPDATE orc_pub_notificacoes SET estado = 'enviado', erro = NULL, enviado_em = ?, atualizado_em = ? WHERE id = ?", [agora(), agora(), job.id]);
      enviados++;
    } catch (e: any) {
      const attempt = Number(job.tentativas || 1);
      const delayMinutes = Math.min(60, Math.pow(2, Math.max(attempt - 1, 0)));
      const raw = String(e?.message || "");
      const msg = raw.includes("não configurada") ? "Provedor de notificação não configurado."
        : /HTTP \d+/.test(raw) ? raw.match(/HTTP \d+/)?.[0] + " retornado pelo provedor."
        : "Falha do provedor de notificação.";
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
