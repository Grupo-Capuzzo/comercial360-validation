/* eslint-disable @typescript-eslint/no-explicit-any */
import { createHash } from "node:crypto";

function texto(v: unknown): string {
  return String(v ?? "").replace(/\r\n?/g, "\n").trim();
}

function textoLista(v: unknown): string[] {
  return Array.from(new Set(Array.isArray(v) ? v.map(texto).filter(Boolean) : [])).sort();
}

function data(v: unknown): string {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10);
  return texto(v).slice(0, 10);
}

export function assinaturaSolicitacao(input: any): string {
  const contato = input.contato || {};
  const pedido = input.pedido || {};
  const anexos = (Array.isArray(input.anexos) ? input.anexos : [])
    .map((a: any) => ({
      nome: texto(a.nome),
      tipo: texto(a.tipo).toLowerCase(),
      tamanho: Number(a.tamanho || 0),
      conteudo: texto(a.sha256).toLowerCase(),
    }))
    .sort((a: any, b: any) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  const forma = {
    contato: {
      nome: texto(contato.nome),
      telefone: String(contato.telefone || "").replace(/\D/g, ""),
      email: texto(contato.email).toLowerCase(),
      whatsapp_opt_in: Boolean(contato.whatsapp_opt_in),
    },
    pedido: {
      obra: texto(pedido.obra),
      obra_outro: texto(pedido.obra_outro),
      itens_quantidades: texto(pedido.itens_quantidades),
      materiais: textoLista(pedido.materiais),
      material_outro: texto(pedido.material_outro),
      andares: textoLista(pedido.andares),
      prazo_desejado: texto(pedido.prazo_desejado),
      prazo_explicacao: texto(pedido.prazo_explicacao),
      urgencia: texto(pedido.urgencia),
      loja_recomendada: texto(pedido.loja_recomendada),
      observacoes: texto(pedido.observacoes),
      anexos,
    },
  };
  return createHash("sha256").update(JSON.stringify(forma)).digest("hex");
}

/** Must run inside a transaction; advisory locks make simultaneous retries deterministic. */
type TentativaDuplicidade = { hash: string; entrada?: any };

async function assinaturaAnexos(conn: any, origem: "publica" | "interna", id: number) {
  const query = origem === "publica"
    ? "SELECT a.nome, a.tipo, a.tamanho, f.conteudo FROM orc_pub_anexos a JOIN erp_arquivos f ON f.caminho = a.caminho WHERE a.solicitacao_id = ? ORDER BY a.id"
    : "SELECT a.nome, a.tipo, a.tamanho, f.conteudo FROM orc_anexos a JOIN erp_arquivos f ON f.caminho = a.caminho WHERE a.orcamento_id = ? AND a.cotacao_id IS NULL ORDER BY a.id";
  const rows = (await conn.execute(query, [id])).rows;
  return rows.map((a: any) => ({
    nome: a.nome,
    tipo: a.tipo,
    tamanho: a.tamanho,
    sha256: createHash("sha256").update(Buffer.from(a.conteudo)).digest("hex"),
  }));
}

function entradaPublica(row: any, anexos: any[]) {
  return {
    contato: { nome: row.contato_nome, telefone: row.contato_telefone, email: row.contato_email, whatsapp_opt_in: row.whatsapp_opt_in },
    pedido: {
      obra: row.obra, obra_outro: row.obra_outro, itens_quantidades: row.itens_quantidades,
      materiais: row.materiais, material_outro: row.material_outro, andares: row.andares,
      prazo_desejado: data(row.prazo_desejado), prazo_explicacao: row.prazo_explicacao,
      urgencia: row.urgencia, loja_recomendada: row.loja_recomendada, observacoes: row.observacoes,
    },
    anexos,
  };
}

function entradaInterna(row: any, anexos: any[]) {
  return {
    contato: { nome: row.contato_nome, telefone: row.contato_telefone, email: row.contato_email, whatsapp_opt_in: row.whatsapp_opt_in },
    pedido: {
      obra: row.obra, obra_outro: row.obra_outro, itens_quantidades: row.itens_quantidades,
      materiais: row.materiais, material_outro: row.material_outro, andares: row.andares,
      prazo_desejado: data(row.prazo_desejado), prazo_explicacao: row.prazo_explicacao,
      urgencia: row.urgencia, loja_recomendada: row.loja_recomendada, observacoes: row.observacoes,
    },
    anexos,
  };
}

/** Covers requests saved before hashes were introduced, so recent duplicates remain protected after rollout. */
async function existeLegadaExata(conn: any, tentativa: TentativaDuplicidade, desde: string): Promise<boolean> {
  const entrada = tentativa.entrada;
  if (!entrada?.contato) return false;
  const nome = texto(entrada.contato.nome).toLowerCase();
  const telefone = String(entrada.contato.telefone || "").replace(/\D/g, "");
  const email = texto(entrada.contato.email).toLowerCase();
  const publicas = await conn.execute(
    "SELECT s.*, l.contato_nome, l.contato_telefone, l.contato_email, l.whatsapp_opt_in FROM orc_pub_solicitacoes s " +
    "JOIN orc_pub_lotes l ON l.id = s.lote_id WHERE s.solicitacao_hash IS NULL AND s.criado_em >= ? " +
    "AND lower(trim(l.contato_nome)) = ? AND regexp_replace(l.contato_telefone, '[^0-9]', '', 'g') = ? AND lower(trim(l.contato_email)) = ?",
    [desde, nome, telefone, email],
  );
  for (const row of publicas.rows) {
    const anexos = await assinaturaAnexos(conn, "publica", Number(row.id));
    if (assinaturaSolicitacao(entradaPublica(row, anexos)) === tentativa.hash) return true;
  }

  const internas = await conn.execute(
    "SELECT * FROM orc_solicitacoes_internas WHERE solicitacao_hash IS NULL AND criado_em >= ? " +
    "AND lower(trim(contato_nome)) = ? AND regexp_replace(contato_telefone, '[^0-9]', '', 'g') = ? AND lower(trim(contato_email)) = ?",
    [desde, nome, telefone, email],
  );
  for (const row of internas.rows) {
    const anexos = await assinaturaAnexos(conn, "interna", Number(row.orcamento_id));
    if (assinaturaSolicitacao(entradaInterna(row, anexos)) === tentativa.hash) return true;
  }
  return false;
}

export async function solicitacaoDuplicadaEm24h(conn: any, tentativas: TentativaDuplicidade[], desde: string): Promise<boolean> {
  const unicas = new Map<string, TentativaDuplicidade>();
  for (const tentativa of tentativas) unicas.set(tentativa.hash, tentativa);
  for (const hash of [...unicas.keys()].sort()) {
    await conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))", [hash]);
    const found = await conn.execute(
      "SELECT 1 AS duplicada FROM orc_pub_solicitacoes WHERE solicitacao_hash = ? AND criado_em >= ? " +
      "UNION ALL SELECT 1 AS duplicada FROM orc_solicitacoes_internas WHERE solicitacao_hash = ? AND criado_em >= ? LIMIT 1",
      [hash, desde, hash, desde],
    );
    if (found.rows.length) return true;
    if (await existeLegadaExata(conn, unicas.get(hash)!, desde)) return true;
  }
  return false;
}

export function limiteDuplicidade24h(): string {
  return new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 19).replace("T", " ");
}
