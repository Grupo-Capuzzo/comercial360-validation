import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { dataBr, isoDate, jsonArray, temAndarObrigatorio } from "../src/erp/modulos/orcamentos/solicitacao-format.ts";
import { ETAPAS, statusKanbanValido } from "../src/erp/modulos/orcamentos/etapas.ts";
import { assinaturaSolicitacao, solicitacaoDuplicadaEm24h } from "../src/erp/modulos/orcamentos/deduplicacao.ts";

test("um andar qualquer atende à regra da Ether Nexus", () => {
  assert.equal(temAndarObrigatorio("ethernexus", ["1º andar"]), true);
  assert.equal(temAndarObrigatorio("ethernexus", []), false);
  assert.equal(temAndarObrigatorio("grao", []), true);
});

test("JSON de materiais e andares permanece como lista legível", () => {
  assert.deepEqual(jsonArray(["Elétrico", "Hidráulico"]), ["Elétrico", "Hidráulico"]);
  assert.deepEqual(jsonArray('["Subsolo","1º andar"]'), ["Subsolo", "1º andar"]);
  assert.deepEqual(jsonArray("Outro material legado"), ["Outro material legado"]);
});

test("data do banco é apresentada sem deslocar o dia", () => {
  assert.equal(isoDate("2026-12-04T00:00:00.000Z"), "2026-12-04");
  assert.equal(dataBr("2026-12-04"), "04/12/2026");
});

test("bloqueia só a solicitação completa idêntica e ignora a ordem das caixas", () => {
  const base = {
    contato: { nome: "Maria Eduarda", telefone: "5511999996663", email: "maria@example.com", whatsapp_opt_in: false },
    pedido: {
      obra: "ethernexus", obra_outro: "", itens_quantidades: "Cimento — 20 sacos", materiais: ["Elétrico", "Hidráulico"],
      material_outro: "", andares: ["1º andar", "Subsolo"], prazo_desejado: "2026-12-10", prazo_explicacao: "",
      urgencia: "alta", loja_recomendada: "Só Reparos", observacoes: "Entrega pela manhã",
    },
    anexos: [],
  };
  const hash = assinaturaSolicitacao(base);
  assert.equal(assinaturaSolicitacao({ ...base, pedido: { ...base.pedido, materiais: ["Hidráulico", "Elétrico"], andares: ["Subsolo", "1º andar"] } }), hash);
  for (const [campo, valor] of [
    ["itens_quantidades", "Cimento — 21 sacos"], ["prazo_desejado", "2026-12-11"], ["urgencia", "normal"],
    ["loja_recomendada", "Outra loja"], ["observacoes", "Entrega à tarde"], ["obra", "grao"],
  ]) assert.notEqual(assinaturaSolicitacao({ ...base, pedido: { ...base.pedido, [campo]: valor } }), hash);
  assert.notEqual(assinaturaSolicitacao({ ...base, contato: { ...base.contato, email: "outra@example.com" } }), hash);
});

test("protege duplicatas recentes anteriores à criação da assinatura", async () => {
  const entrada = {
    contato: { nome: "Maria Eduarda", telefone: "5511999996663", email: "maria@example.com", whatsapp_opt_in: false },
    pedido: {
      obra: "ethernexus", obra_outro: "", itens_quantidades: "Cimento — 20 sacos", materiais: ["Hidráulico", "Elétrico"],
      material_outro: "", andares: ["Subsolo", "1º andar"], prazo_desejado: "2026-12-10", prazo_explicacao: "",
      urgencia: "alta", loja_recomendada: "Só Reparos", observacoes: "Entrega pela manhã",
    }, anexos: [],
  };
  const legado = {
    id: 42, obra: "ethernexus", obra_outro: "", itens_quantidades: "Cimento — 20 sacos", materiais: ["Elétrico", "Hidráulico"],
    material_outro: "", andares: ["1º andar", "Subsolo"], prazo_desejado: "2026-12-10", prazo_explicacao: "",
    urgencia: "alta", loja_recomendada: "Só Reparos", observacoes: "Entrega pela manhã",
    contato_nome: "Maria Eduarda", contato_telefone: "+55 (11) 99999-6663", contato_email: "maria@example.com", whatsapp_opt_in: false,
  };
  const conn = {
    async execute(sql) {
      if (sql.includes("UNION ALL SELECT 1 AS duplicada")) return { rows: [] };
      if (sql.includes("FROM orc_pub_solicitacoes s")) return { rows: [legado] };
      return { rows: [] };
    },
  };
  assert.equal(await solicitacaoDuplicadaEm24h(conn, [{ hash: assinaturaSolicitacao(entrada), entrada }], "2026-12-02 00:00:00"), true);
  const diferente = { ...entrada, pedido: { ...entrada.pedido, observacoes: "Entrega em horário comercial" } };
  assert.equal(await solicitacaoDuplicadaEm24h(conn, [{ hash: assinaturaSolicitacao(diferente), entrada: diferente }], "2026-12-02 00:00:00"), false);
});

test("quadro e acompanhamento preservam o mesmo conjunto de etapas", () => {
  assert.equal(statusKanbanValido("entrada"), true);
  assert.equal(statusKanbanValido("aprovado"), true);
  assert.equal(statusKanbanValido("etapa-inexistente"), false);
  assert.ok(ETAPAS.some(([status]) => status === "recebido"));
});

test("formulário não exige a caixa Subsolo individualmente", async () => {
  const html = await readFile(new URL("../src/erp/templates/orcamentos/publico/solicitar.html", import.meta.url), "utf8");
  const line = html.split(/\r?\n/).find((item) => item.includes('name="andar___i__"'));
  assert.ok(line);
  assert.doesNotMatch(line, /\brequired\b/);
  assert.match(html, /floors-wrap input'\)\.forEach\(x => x\.required = false\)/);
});

test("link privado mantém o token no endereço para reabrir e atualizar", async () => {
  const html = await readFile(new URL("../src/erp/templates/orcamentos/publico/acompanhar.html", import.meta.url), "utf8");
  assert.match(html, /location\.hash\.slice\(1\)/);
  assert.doesNotMatch(html, /history\.replaceState/);
});

test("acompanhamento lê o consentimento para permitir desativar avisos do WhatsApp", async () => {
  const source = await readFile(new URL("../src/erp/modulos/orcamentos/publicos.ts", import.meta.url), "utf8");
  assert.match(source, /SELECT id, whatsapp_opt_in, whatsapp_opt_out_em FROM orc_pub_lotes WHERE token_hash/);
});

test("confirmação e acompanhamento não expõem mensagens internas de operação", async () => {
  const confirmation = await readFile(new URL("../src/erp/templates/orcamentos/publico/confirmacao.html", import.meta.url), "utf8");
  const tracking = await readFile(new URL("../src/erp/templates/orcamentos/publico/acompanhar.html", import.meta.url), "utf8");
  assert.doesNotMatch(confirmation, /envio de e-mail está em espera|qualquer pessoa que o receba|avisos por WhatsApp deste envio estão desativados/i);
  assert.doesNotMatch(tracking, /avisos por WhatsApp deste envio estão desativados/i);
});

test("e-mail está na fila tanto no recebimento quanto na publicação da resposta", async () => {
  const source = await readFile(new URL("../src/erp/modulos/orcamentos/publicos.ts", import.meta.url), "utf8");
  assert.match(source, /enqueue\(c, loteId, null, "email", "recebido"/);
  assert.match(source, /enqueue\(c, Number\(lote\.id\), sid, "email", "resposta"/);
  assert.match(source, /gmail\.send_gmail_message/);
  assert.doesNotMatch(source, /canal = 'email'.*estado = 'ignorado'/s);
});

test("migração aditiva preenche e valida etapa do Kanban", async () => {
  const sql = await readFile(new URL("../supabase/migrations/20261203140000_erp_orcamentos_kanban.sql", import.meta.url), "utf8");
  const db = new PGlite();
  try {
    await db.exec("CREATE SCHEMA erp");
    await db.exec("CREATE TABLE erp.orc_pub_solicitacoes (id BIGINT PRIMARY KEY, etapa_publica TEXT NOT NULL, resposta_publicada_em TEXT, status_interno TEXT NOT NULL, empresa_slug TEXT, prazo_desejado DATE, urgencia TEXT)");
    await db.exec("INSERT INTO erp.orc_pub_solicitacoes (id, etapa_publica, status_interno) VALUES (1, 'recebido', 'triagem'), (2, 'cotando', 'cotando'), (3, 'disponivel', 'preparando_resposta')");
    await db.exec(sql);
    const rows = await db.query("SELECT id, kanban_status FROM erp.orc_pub_solicitacoes ORDER BY id");
    assert.deepEqual(rows.rows.map((row) => row.kanban_status), ["entrada", "aguardando", "aprovado"]);
    await assert.rejects(db.exec("UPDATE erp.orc_pub_solicitacoes SET kanban_status = 'invalida' WHERE id = 1"));
  } finally {
    await db.close();
  }
});

test("migração cria os dados do formulário interno e o arquivamento reversível", async () => {
  const sql = await readFile(new URL("../supabase/migrations/20261203205746_orcamentos_integridade_e_arquivamento.sql", import.meta.url), "utf8");
  const db = new PGlite();
  try {
    await db.exec("CREATE SCHEMA erp");
    await db.exec("CREATE TABLE erp.orc_pub_solicitacoes (id BIGINT PRIMARY KEY, criado_em TEXT NOT NULL)");
    await db.exec("CREATE TABLE erp.orc_orcamentos (id INTEGER PRIMARY KEY, empresa_slug TEXT NOT NULL, status TEXT NOT NULL, prazo TEXT NOT NULL)");
    await db.exec(sql);
    const columns = await db.query("SELECT column_name FROM information_schema.columns WHERE table_schema = 'erp' AND table_name = 'orc_pub_solicitacoes'");
    assert.ok(columns.rows.some((row) => row.column_name === "solicitacao_hash"));
    assert.ok(columns.rows.some((row) => row.column_name === "arquivado_em"));
    const table = await db.query("SELECT relrowsecurity FROM pg_class WHERE oid = 'erp.orc_solicitacoes_internas'::regclass");
    assert.equal(table.rows[0].relrowsecurity, true);
  } finally {
    await db.close();
  }
});

test("migração liga propostas públicas ao cadastro financeiro e isola cada pedido", async () => {
  const sql = await readFile(new URL("../supabase/migrations/20261211161245_orcamento_propostas_fornecedores.sql", import.meta.url), "utf8");
  const db = new PGlite();
  try {
    await db.exec("CREATE SCHEMA erp");
    await db.exec("CREATE TABLE erp.orc_cotacoes (id INTEGER PRIMARY KEY, orcamento_id INTEGER NOT NULL)");
    await db.exec("CREATE TABLE erp.orc_pub_solicitacoes (id BIGINT PRIMARY KEY, orcamento_id INTEGER)");
    await db.exec("CREATE TABLE erp.orc_pub_anexos (id BIGINT PRIMARY KEY)");
    await db.exec(sql);
    const quoteColumns = await db.query("SELECT column_name FROM information_schema.columns WHERE table_schema = 'erp' AND table_name = 'orc_cotacoes'");
    const requestColumns = await db.query("SELECT column_name FROM information_schema.columns WHERE table_schema = 'erp' AND table_name = 'orc_pub_solicitacoes'");
    const fileColumns = await db.query("SELECT column_name FROM information_schema.columns WHERE table_schema = 'erp' AND table_name = 'orc_pub_anexos'");
    assert.ok(quoteColumns.rows.some((row) => row.column_name === "compartilhada_em"));
    assert.ok(requestColumns.rows.some((row) => row.column_name === "cotacao_escolhida_id"));
    assert.ok(fileColumns.rows.some((row) => row.column_name === "cotacao_id"));
    await db.exec("INSERT INTO erp.orc_cotacoes (id, orcamento_id) VALUES (11, 101)");
    await db.exec("INSERT INTO erp.orc_pub_solicitacoes (id, orcamento_id, cotacao_escolhida_id) VALUES (1, 101, 11), (2, NULL, NULL)");
    await assert.rejects(db.exec("INSERT INTO erp.orc_pub_solicitacoes (id, orcamento_id) VALUES (3, 101)"));
    await assert.rejects(db.exec("INSERT INTO erp.orc_pub_solicitacoes (id, orcamento_id, cotacao_escolhida_id) VALUES (4, 101, 999)"));
    await assert.rejects(db.exec("INSERT INTO erp.orc_pub_anexos (id, cotacao_id) VALUES (5, 999)"));
  } finally {
    await db.close();
  }
});

test("propostas externas preservam fornecedores, arquivos e seleção no link privado", async () => {
  const detail = await readFile(new URL("../src/erp/templates/orcamentos/solicitacao.html", import.meta.url), "utf8");
  const tracking = await readFile(new URL("../src/erp/templates/orcamentos/publico/acompanhar.html", import.meta.url), "utf8");
  const source = await readFile(new URL("../src/erp/modulos/orcamentos/publicos.ts", import.meta.url), "utf8");
  const budgets = await readFile(new URL("../src/erp/modulos/orcamentos/index.ts", import.meta.url), "utf8");
  assert.match(detail, /cotacoes\|length < 4/);
  assert.match(detail, /financas\.cad_pessoas/);
  assert.match(detail, /name="proposta_ids"/);
  assert.match(tracking, /Escolher este orçamento/);
  assert.match(tracking, /api\+'\/comentar'/);
  assert.match(source, /JOIN financas_pessoas p ON p\.id = c\.pessoa_id AND p\.empresa_slug = \?/);
  assert.match(source, /cotacao_id = \?/);
  assert.match(budgets, /cotacao_escolhida_id/);
  assert.match(budgets, /SELECT \* FROM orc_orcamentos WHERE id = \? AND empresa_slug = \? FOR UPDATE/);
});
test("propostas salvas ficam compactas e a próxima só abre quando solicitada", async () => {
  const detail = await readFile(new URL("../src/erp/templates/orcamentos/solicitacao.html", import.meta.url), "utf8");
  const source = await readFile(new URL("../src/erp/modulos/orcamentos/publicos.ts", import.meta.url), "utf8");
  assert.match(detail, /<details class="op-editor"/);
  assert.match(detail, /Salva · interna/);
  assert.match(detail, /Proposta .* salva com sucesso/);
  assert.match(detail, /<details class="op-adicionar"/);
  assert.match(detail, /＋ Adicionar proposta \{\{ numero_nova \}\}/);
  assert.doesNotMatch(detail, /Nova opção/);
  assert.match(source, /\?salva=" \+ id \+ "#proposta-" \+ id/);
});

test("cadastro rápido grava fornecedor no cadastro financeiro e respeita duplicidade e acesso", async () => {
  const detail = await readFile(new URL("../src/erp/templates/orcamentos/solicitacao.html", import.meta.url), "utf8");
  const source = await readFile(new URL("../src/erp/modulos/orcamentos/publicos.ts", import.meta.url), "utf8");
  assert.match(detail, /Cadastrar fornecedor/);
  assert.match(detail, /Nome comercial \(opcional\)/);
  assert.match(detail, /CPF\/CNPJ \(opcional\)/);
  assert.match(detail, /Usar cadastro existente/);
  assert.match(source, /post\("orc_pub\.criar_fornecedor_rapido"/);
  assert.match(source, /portal\.pode_ver_modulo\(u, s\.empresa_slug, "financas"\)/);
  assert.match(source, /INSERT INTO financas_pessoas \(empresa_slug, tipo, nome, nome_fantasia, documento, email, telefone, ativo, criado_em\)/);
  assert.match(source, /SELECT id, nome, nome_fantasia, documento, tipo, ativo FROM financas_pessoas WHERE empresa_slug = \? AND documento = \?/);
  assert.match(source, /UPDATE financas_pessoas SET tipo = 'ambos'/);
  assert.match(source, /cpf_valido\(documento\).*cnpj_valido\(documento\)/s);
});

test("formulário oferece catálogo pesquisável de lojas e aceita digitação livre", async () => {
  const html = await readFile(new URL("../src/erp/templates/orcamentos/publico/solicitar.html", import.meta.url), "utf8");
  const source = await readFile(new URL("../src/erp/modulos/orcamentos/publicos.ts", import.meta.url), "utf8");
  assert.match(html, /<datalist id="lojas-recomendadas">/);
  assert.match(html, /list="lojas-recomendadas"/);
  assert.match(html, /Digite para buscar ou informe outra loja/);
  assert.match(source, /SELECT nome, aliases FROM orc_lojas_recomendadas WHERE ativo IS TRUE/);
});

test("catálogo separado de lojas recomendadas tem 95 nomes e aliases, sem dados financeiros", async () => {
  const sql = await readFile(new URL("../supabase/migrations/20261211185827_orc_lojas_recomendadas.sql", import.meta.url), "utf8");
  const db = new PGlite();
  try {
    await db.exec("CREATE SCHEMA erp; CREATE ROLE erp_app");
    await db.exec(sql);
    const count = await db.query("SELECT count(*)::int AS total FROM erp.orc_lojas_recomendadas WHERE ativo IS TRUE");
    const aliases = await db.query("SELECT nome, aliases FROM erp.orc_lojas_recomendadas WHERE cardinality(aliases) > 0 ORDER BY nome");
    const columns = await db.query("SELECT column_name FROM information_schema.columns WHERE table_schema = 'erp' AND table_name = 'orc_lojas_recomendadas'");
    assert.equal(count.rows[0].total, 95);
    assert.equal(aliases.rows.length, 4);
    assert.ok(aliases.rows.some((row) => row.nome === "SECRETARIA DE ESTADO DE ECONOMIA" && row.aliases.includes("SEFAZ DF")));
    assert.ok(columns.rows.some((row) => row.column_name === "nome"));
    assert.ok(!columns.rows.some((row) => /cnpj|cpf|pessoa_id/i.test(row.column_name)));
    const grants = await db.query("SELECT has_table_privilege('erp_app', 'erp.orc_lojas_recomendadas', 'SELECT') AS pode_ler");
    assert.equal(grants.rows[0].pode_ler, true);
  } finally {
    await db.close();
  }
});
