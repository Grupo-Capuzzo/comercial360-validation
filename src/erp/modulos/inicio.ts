/* eslint-disable @typescript-eslint/no-explicit-any */
// Área inicial do portal (depois do login): resumo de chamados e demandas por empresa,
// rotina do dia (demandas + agenda Google/Outlook do usuário) e Treinamentos (POPs e arquivos).
import {
  PyDate, abort, flash, g, get, post, q, q1, redirect, render_template, request, run, sendFile, session, url_for,
} from "../core/flask";
import { apagarArquivo, lerArquivo, salvarArquivo } from "../core/arquivos";
import { tokenAleatorio } from "../core/sessao";
import { baixarIcs, compromissosDoDia } from "../core/ics";
import * as googleAgenda from "../base/google_calendar_integration";
import * as gerencial from "./gerencial";
import { TEMA_GRUPO, checar_csrf, empresas_visiveis, escopo_demandas, exige_admin, filtro_chamados } from "./portal";
import { MANUAIS, catalogoTreinamentos } from "../treinamentos/catalogo";
import { FONTES } from "../templates.gen";

/** As 3 etapas de treinamento de cada empresa (coluna "categoria" da tabela). */
export const ETAPAS: [string, string, string][] = [
  ["pop", "POPs", "Procedimentos operacionais padrão da empresa."],
  ["curso", "Cursos básicos", "Conteúdos para começar a operar na empresa."],
  ["ferramenta", "Ferramentas", "Sistemas, planilhas e acessos usados no dia a dia."],
];
const ETAPA_NOMES: Record<string, string> = Object.fromEntries(ETAPAS.map(([k, n]) => [k, n]));
/** Conteúdos antigos (POP/Vídeo/Documento/Link) caem na etapa correspondente. */
function etapa_de(cat: string) { return ETAPA_NOMES[cat] ? cat : cat === "link" ? "ferramenta" : "curso"; }
function formato_de(t: any): string {
  if (/^video\//.test(t.arquivo_tipo ?? "") || /youtube\.com|youtu\.be|vimeo\.com|loom\.com/i.test(t.link ?? "")) return "video";
  if (t.arquivo_nome) return "arquivo";
  return t.link ? "link" : "arquivo";
}
const MAX_ARQUIVO = 20 * 1024 * 1024; // 20 MB (vídeos grandes: use um link do YouTube/Drive)
const DIAS_SEMANA = ["domingo", "segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado"];
const MESES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];

function agora() { return PyDate.now().isoformat("T"); }
function data_extenso(d: PyDate) {
  return `${DIAS_SEMANA[(d.weekday() + 1) % 7]}, ${d.day} de ${MESES[d.month - 1]} de ${d.year}`;
}
function data_br(iso: string) { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || ""); return m ? `${m[3]}/${m[2]}/${m[1]}` : ""; }
function tamanho(n: number) { return n >= 1048576 ? `${(n / 1048576).toFixed(1).replace(".", ",")} MB` : `${Math.max(1, Math.round(n / 1024))} KB`; }

/** Empresas que o usuário vê, com os contadores de chamados e demandas. */
async function resumo_empresas(user: any, escopo: number[]) {
  const empresas = (await empresas_visiveis(user)).filter((e) => e.status !== "inativo" || user.admin);
  const slugs = empresas.map((e) => e.slug);
  if (!slugs.length) return { empresas: [], tot: { chamados: 0, atendimento: 0, atrasadas: 0, hoje: 0 } };
  const hoje = PyDate.today().isoformat();
  const marc = slugs.map(() => "?").join(",");
  const filtroResp = ` AND responsavel_id IN (${escopo.map(() => "?").join(",")})`;
  const [fc, fp] = await filtro_chamados(user);
  const [tarefas, chamados] = await Promise.all([q(
    `SELECT empresa_slug, SUM(CASE WHEN vencimento <> '' AND vencimento < ? THEN 1 ELSE 0 END) AS atrasadas, ` +
    `SUM(CASE WHEN vencimento = ? THEN 1 ELSE 0 END) AS hoje FROM operacao_tarefas ` +
    `WHERE status <> 'concluida' AND empresa_slug IN (${marc})${filtroResp} GROUP BY empresa_slug`,
    [hoje, hoje, ...slugs, ...escopo]),
  q(
    `SELECT empresa_slug, SUM(CASE WHEN status = 'aberto' THEN 1 ELSE 0 END) AS abertos, ` +
    `SUM(CASE WHEN status = 'atendimento' THEN 1 ELSE 0 END) AS atendimento FROM operacao_chamados ` +
    `WHERE status <> 'concluido' AND empresa_slug IN (${marc})${fc} GROUP BY empresa_slug`, [...slugs, ...fp])]);
  const t = Object.fromEntries(tarefas.map((r) => [r.empresa_slug, r]));
  const c = Object.fromEntries(chamados.map((r) => [r.empresa_slug, r]));
  const tot = { chamados: 0, atendimento: 0, atrasadas: 0, hoje: 0 };
  const lista = empresas.map((e) => {
    const x = {
      ...e,
      chamados: Number(c[e.slug]?.abertos ?? 0) + Number(c[e.slug]?.atendimento ?? 0),
      atendimento: Number(c[e.slug]?.atendimento ?? 0),
      atrasadas: Number(t[e.slug]?.atrasadas ?? 0),
      hoje: Number(t[e.slug]?.hoje ?? 0),
    };
    tot.chamados += x.chamados; tot.atendimento += x.atendimento; tot.atrasadas += x.atrasadas; tot.hoje += x.hoje;
    return x;
  });
  // quem tem mais pendência primeiro; depois a ordem do portal
  lista.sort((a, b) => (b.atrasadas - a.atrasadas) || (b.chamados + b.hoje - a.chamados - a.hoje) || 0);
  return { empresas: lista, tot };
}

/** Demandas do próprio usuário: atrasadas e de hoje (rotina). */
async function minhas_demandas(user: any, slugs: string[]) {
  if (!slugs.length) return [];
  const hoje = PyDate.today().isoformat();
  const linhas = await q(
    `SELECT id, empresa_slug, titulo, prioridade, vencimento, status FROM operacao_tarefas ` +
    `WHERE responsavel_id = ? AND status <> 'concluida' AND vencimento <> '' AND vencimento <= ? ` +
    `AND empresa_slug IN (${slugs.map(() => "?").join(",")}) ORDER BY vencimento, CASE prioridade WHEN 'alta' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END, id`,
    [user.id, hoje, ...slugs]);
  return linhas.map((r) => ({ ...r, atrasada: r.vencimento < hoje, venc_br: data_br(r.vencimento) }));
}

/** Para o gestor: demandas abertas da equipe (atrasadas, de hoje ou em andamento), por empresa e pessoa. */
async function demandas_da_equipe(equipe: number[], empresas: any[]) {
  const slugs = empresas.map((e) => e.slug);
  if (!equipe.length || !slugs.length) return [];
  const hoje = PyDate.today().isoformat();
  const linhas = await q(
    `SELECT t.id, t.empresa_slug, t.titulo, t.prioridade, t.vencimento, t.status, t.responsavel_id, u.nome AS resp_nome ` +
    `FROM operacao_tarefas t JOIN portal_usuarios u ON u.id = t.responsavel_id ` +
    `WHERE t.status <> 'concluida' AND t.responsavel_id IN (${equipe.map(() => "?").join(",")}) ` +
    `AND t.empresa_slug IN (${slugs.map(() => "?").join(",")}) ` +
    `AND ((t.vencimento <> '' AND t.vencimento <= ?) OR t.status = 'andamento') ` +
    `ORDER BY t.vencimento, CASE t.prioridade WHEN 'alta' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END, t.id`,
    [...equipe, ...slugs, hoje]);
  const grupos: any[] = [];
  for (const e of empresas) {
    const itens: any[] = linhas.filter((r) => r.empresa_slug === e.slug).map((r) => ({
      ...r, venc_br: data_br(r.vencimento),
      situacao: r.vencimento && r.vencimento < hoje ? "atrasada" : r.vencimento === hoje ? "hoje" : "andamento",
      primeiro_nome: String(r.resp_nome || "").split(/\s+/)[0],
    }));
    if (!itens.length) continue;
    const pessoas = new Map<string, any>();
    for (const i of itens) {
      const p = pessoas.get(i.resp_nome) ?? pessoas.set(i.resp_nome, { nome: i.resp_nome, atrasadas: 0, hoje: 0, andamento: 0 }).get(i.resp_nome);
      p[i.situacao === "atrasada" ? "atrasadas" : i.situacao === "hoje" ? "hoje" : "andamento"]++;
    }
    grupos.push({ empresa: e, itens, pessoas: [...pessoas.values()], atrasadas: itens.filter((i) => i.situacao === "atrasada").length });
  }
  grupos.sort((a, b) => b.atrasadas - a.atrasadas || b.itens.length - a.itens.length);
  return grupos;
}

async function agenda_do_usuario(uid: number) {
  const google = await googleAgenda.conexaoGoogle(uid);
  if (google) {
    try {
      const hoje = PyDate.today();
      const hojeAgenda = await googleAgenda.eventosDoDia(uid, hoje.isoformat());
      const amanhaAgenda = await googleAgenda.eventosDoDia(uid, hoje.addDays(1).isoformat());
      return {
        conectada: true, google: true, legado: false, email_google: google.google_email,
        itens: hojeAgenda.itens, agendas_limitadas: hojeAgenda.agendasLimitadas,
        amanha: amanhaAgenda.itens, erro: null as string | null,
      };
    } catch (e: any) {
      return {
        conectada: true, google: true, legado: false, email_google: google.google_email,
        itens: [], agendas_limitadas: [], amanha: [], erro: e?.message || "Não foi possível ler a agenda Google.",
      };
    }
  }
  const r = await q1("SELECT ics_url FROM portal_agendas WHERE usuario_id = ?", [uid]);
  if (!r) return { conectada: false, google: false, legado: false, email_google: "", itens: [], agendas_limitadas: [] as string[], erro: null as string | null, amanha: [] as any[] };
  try {
    const txt = await baixarIcs(r.ics_url);
    const hoje = PyDate.today();
    return { conectada: true, google: false, legado: true, email_google: "", itens: compromissosDoDia(txt, hoje.isoformat()), agendas_limitadas: [], amanha: compromissosDoDia(txt, hoje.addDays(1).isoformat()), erro: null };
  } catch (e: any) {
    return { conectada: true, google: false, legado: true, email_google: "", itens: [], agendas_limitadas: [], amanha: [], erro: e?.name === "AbortError" ? "A agenda demorou para responder." : (e?.message || "Não foi possível ler a agenda.") };
  }
}

async function treinamentos_visiveis(user: any, slugs: string[]) {
  const linhas = await q("SELECT id, empresa_slug, categoria, titulo, descricao, link, arquivo_nome, arquivo_tipo, arquivo_tamanho, criado_em, ativo FROM portal_treinamentos WHERE ativo = 1 ORDER BY criado_em DESC, id DESC");
  return [...catalogoTreinamentos(slugs, Boolean(user.admin)), ...linhas.filter((t) => t.empresa_slug !== "grao" && (!t.empresa_slug || user.admin || slugs.includes(t.empresa_slug)))];
}

export function registrar() {
  gerencial.registrar();
  // ── Início ──
  get("portal_inicio", "/inicio", async () => {
    const user = g().portal_user;
    const escopo = await escopo_demandas(user);
    const equipe = escopo.filter((id) => id !== user.id);
    const { empresas, tot } = await resumo_empresas(user, escopo);
    const slugs = empresas.map((e: any) => e.slug);
    const [demandas, agenda, trein, equipe_grupos] = await Promise.all([
      minhas_demandas(user, slugs), agenda_do_usuario(user.id), treinamentos_visiveis(user, slugs),
      user.admin ? demandas_da_equipe(equipe, empresas) : Promise.resolve([])]);
    const google_status = await googleAgenda.statusGoogleCalendar(url_for("portal_agenda_google_retorno", { _external: true }));
    const n_trein = trein.length;
    return render_template("portal/inicio.html", {
      t: TEMA_GRUPO, empresas, tot, demandas, agenda, google_status, n_trein, equipe_n: equipe.length, equipe_grupos,
      hoje_extenso: data_extenso(PyDate.today()),
      saudacao: PyDate.now().hour < 12 ? "Bom dia" : PyDate.now().hour < 18 ? "Boa tarde" : "Boa noite",
    });
  });

  post("portal_agenda_google_conectar", "/inicio/agenda/google/conectar", async () => {
    checar_csrf();
    const estado = tokenAleatorio(32);
    session().set("portal_agenda_google_state", estado);
    try {
      return redirect(await googleAgenda.urlAutorizacao(url_for("portal_agenda_google_retorno", { _external: true }), estado));
    } catch (e: any) {
      session().pop("portal_agenda_google_state");
      flash(e?.message || "Não foi possível iniciar o acesso ao Google Agenda.", "erro");
      return redirect(url_for("portal_inicio") + "#agenda");
    }
  });

  get("portal_agenda_google_retorno", "/inicio/agenda/google/retorno", async () => {
    const esperado = session().pop("portal_agenda_google_state");
    const recebido = request().args.get("state");
    const erroGoogle = request().args.get("error");
    try {
      if (!esperado || esperado !== recebido) throw new googleAgenda.GoogleCalendarError("A autorização Google expirou ou não corresponde a esta sessão. Tente conectar novamente.");
      if (erroGoogle) throw new googleAgenda.GoogleCalendarError(erroGoogle === "access_denied" ? "A autorização da agenda foi cancelada no Google." : "O Google não autorizou o acesso à agenda.");
      const code = request().args.get("code");
      if (!code) throw new googleAgenda.GoogleCalendarError("O Google não retornou o código de autorização.");
      const redirectUri = url_for("portal_agenda_google_retorno", { _external: true });
      const tokens = await googleAgenda.trocarCodigo(code, redirectUri);
      const email = await googleAgenda.emailGoogle(tokens.access_token);
      await googleAgenda.validarAcessoAgenda(tokens.access_token);
      await googleAgenda.salvarConexao(g().portal_user.id, email, tokens);
      flash(`Agenda Google conectada à conta ${email}. O acesso é somente de leitura; o login do Portal continua no Supabase.`, "ok");
    } catch (e: any) {
      flash(e?.message || "Não foi possível conectar a agenda Google.", "erro");
    }
    return redirect(url_for("portal_inicio") + "#agenda");
  });

  post("portal_agenda_google_desconectar", "/inicio/agenda/google/desconectar", async () => {
    checar_csrf();
    await googleAgenda.desconectar(g().portal_user.id);
    flash("A agenda foi desconectada do Portal.", "ok");
    return redirect(url_for("portal_inicio") + "#agenda");
  });

  // ── Treinamentos: empresas → 3 etapas (POPs, Cursos básicos, Ferramentas) ──
  async function empresas_do_operador(user: any) {
    return (await empresas_visiveis(user)).filter((e) => e.slug !== "grao" && (e.status !== "inativo" || user.admin));
  }
  function enfeitar(t: any) {
    const htmlPop = t.categoria === "pop" && /\.html?$/i.test(t.arquivo_nome ?? "") && /^text\/html(?:;|$)/i.test(t.arquivo_tipo ?? "");
    return {
      ...t, etapa: etapa_de(t.categoria), formato: formato_de(t), data: data_br(t.criado_em),
      tam: t.arquivo_tamanho ? tamanho(t.arquivo_tamanho) : "",
      portal_visualizacao: htmlPop ? url_for("portal_treinamento_visualizar", { tid: t.id }) : "",
    };
  }

  async function manual_autorizado(id: string) {
    const user = g().portal_user;
    if (!user) abort(403);
    const manual = MANUAIS.find((m) => m.id === id);
    if (!manual) abort(404);
    if (manual.empresa_slug && !(await empresas_do_operador(user)).some((e) => e.slug === manual.empresa_slug)) abort(403);
    return { ...manual, interativo: id === "formula-patrimonial" };
  }

  get("portal_treinamento_manual", "/treinamentos/manuais/<manual>", async (id: string) => {
    const manual = await manual_autorizado(id);
    return render_template("portal/treinamento_manual.html", { t: TEMA_GRUPO, manual });
  });

  get("portal_treinamento_manual_conteudo", "/treinamentos/manuais/<manual>/conteudo", async (id: string) => {
    await manual_autorizado(id);
    const html = FONTES[`treinamentos/manuais/${id}.html`];
    if (!html) abort(404);
    const resposta = sendFile(html, { mimetype: "text/html; charset=utf-8", as_attachment: false });
    // Isola os HTMLs fornecidos, inclusive se alguma marcação não for removida na importação.
    const politica = id === "formula-patrimonial"
      ? "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; font-src data:; connect-src 'none'; media-src data:; object-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'; sandbox allow-scripts allow-popups"
      : "default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'; sandbox allow-popups allow-popups-to-escape-sandbox";
    resposta.headers.set("Content-Security-Policy", politica);
    resposta.headers.set("Cache-Control", "private, no-store");
    resposta.headers.set("X-Content-Type-Options", "nosniff");
    resposta.headers.set("Referrer-Policy", "no-referrer");
    return resposta;
  });

  async function treinamento_html_autorizado(tid: number) {
    const user = g().portal_user;
    if (!user) abort(403);
    const treinamento = await q1("SELECT * FROM portal_treinamentos WHERE id = ? AND ativo = 1", [tid]);
    if (!treinamento || treinamento.empresa_slug === "grao") abort(404);
    if (treinamento.categoria !== "pop" || !/\.html?$/i.test(treinamento.arquivo_nome ?? "") || !/^text\/html(?:;|$)/i.test(treinamento.arquivo_tipo ?? "")) abort(404);
    if (treinamento.empresa_slug && !user.admin && !(await empresas_do_operador(user)).some((e) => e.slug === treinamento.empresa_slug)) abort(403);
    if (!treinamento.arquivo_caminho) abort(404);
    return { treinamento, user };
  }

  get("portal_treinamento_visualizar", "/treinamentos/<int:tid>/visualizar", async (tid: number) => {
    const { treinamento, user } = await treinamento_html_autorizado(tid);
    const empresas = await empresas_do_operador(user);
    const empresa = empresas.find((e) => e.slug === treinamento.empresa_slug);
    const backUrl = treinamento.empresa_slug
      ? url_for("portal_treinamentos_empresa", { slug: treinamento.empresa_slug, etapa: "pop" })
      : url_for("portal_treinamentos");
    return render_template("portal/treinamento_html.html", {
      t: empresa?.tema_full ?? TEMA_GRUPO,
      treinamento,
      empresa_nome: empresa?.nome ?? "Grupo Capuzzo",
      back_url: backUrl,
      content_url: url_for("portal_treinamento_conteudo", { tid }),
      share_url: request().url,
    });
  });

  get("portal_treinamento_conteudo", "/treinamentos/<int:tid>/conteudo", async (tid: number) => {
    const { treinamento } = await treinamento_html_autorizado(tid);
    const dados = await lerArquivo(treinamento.arquivo_caminho);
    if (!dados) abort(404);
    const resposta = sendFile(dados, { download_name: treinamento.arquivo_nome, mimetype: "text/html; charset=utf-8", as_attachment: false });
    resposta.headers.set("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; media-src data:; object-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'; sandbox allow-scripts allow-popups");
    resposta.headers.set("Cache-Control", "private, no-store");
    resposta.headers.set("X-Content-Type-Options", "nosniff");
    resposta.headers.set("Referrer-Policy", "no-referrer");
    resposta.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    return resposta;
  });

  get("portal_treinamentos", "/treinamentos", async () => {
    const user = g().portal_user;
    const empresas = await empresas_do_operador(user);
    const slugs = empresas.map((e) => e.slug);
    const itens = (await treinamentos_visiveis(user, slugs)).map(enfeitar);
    const cards = empresas.map((e) => {
      const deles = itens.filter((t: any) => (!t.empresa_slug || t.empresa_slug === e.slug) && (!t.empresas?.length || t.empresas.includes(e.slug)));
      return { ...e, total: deles.length, por_etapa: Object.fromEntries(ETAPAS.map(([k]) => [k, deles.filter((t) => t.etapa === k).length])) };
    });
    return render_template("portal/treinamentos.html", { t: TEMA_GRUPO, empresas: cards, ETAPAS });
  });

  get("portal_treinamentos_empresa", "/treinamentos/<slug>", async (slug: string) => {
    const user = g().portal_user;
    const empresas = await empresas_do_operador(user);
    const e = empresas.find((x) => x.slug === slug);
    if (!e) abort(empresas.length ? 403 : 404);
    const itens = (await treinamentos_visiveis(user, [slug])).filter((t: any) => (!t.empresa_slug || t.empresa_slug === slug) && (!t.empresas?.length || t.empresas.includes(slug))).map(enfeitar);
    const etapas = ETAPAS.map(([k, nome, desc], i) => ({ id: k, n: i + 1, nome, desc, itens: itens.filter((t) => t.etapa === k) }));
    const sel = request().args.get("t", null, "int");
    const editar = sel ? itens.find((x) => x.id === sel) ?? null : null;
    return render_template("portal/treinamentos_empresa.html", {
      t: e.tema_full, empresa: e, empresas, etapas, ETAPAS, editar,
      aba: editar ? editar.etapa : request().args.get("etapa", "pop"), max_mb: MAX_ARQUIVO / 1048576,
    });
  });

  post("portal_treinamento_salvar", "/treinamentos/salvar", async () => {
    exige_admin();
    checar_csrf();
    const f = request().form;
    const id = f.get("id", null, "int");
    const titulo = (f.get("titulo") ?? "").trim().slice(0, 160);
    const categoria = ETAPA_NOMES[f.get("categoria")] ? f.get("categoria") : "pop";
    const empresa = f.get("empresa_slug") ?? "";
    const descricao = (f.get("descricao") ?? "").trim().slice(0, 2000);
    const link = (f.get("link") ?? "").trim();
    const arq = request().file("arquivo");
    const origem = f.get("origem") ?? "";
    const pagina = (extra: Record<string, any> = {}) => (origem ? url_for("portal_treinamentos_empresa", { slug: origem, ...extra }) : url_for("portal_treinamentos"));
    const voltar = id ? pagina({ t: id }) : pagina({ etapa: categoria });
    if (!titulo) { flash("Informe o título.", "erro"); return redirect(voltar); }
    if (link && !/^https?:\/\//i.test(link)) { flash("O link precisa começar com http:// ou https://.", "erro"); return redirect(voltar); }
    if (arq && arq.filename && arq.size > MAX_ARQUIVO) { flash(`Arquivo maior que ${MAX_ARQUIVO / 1048576} MB. Para vídeos, use um link (YouTube, Google Drive...).`, "erro"); return redirect(voltar); }
    let tid = id;
    if (id) {
      await run("UPDATE portal_treinamentos SET titulo = ?, categoria = ?, empresa_slug = ?, descricao = ?, link = ? WHERE id = ?", [titulo, categoria, empresa, descricao, link, id]);
    } else {
      tid = (await run("INSERT INTO portal_treinamentos (empresa_slug, categoria, titulo, descricao, link, criado_por, criado_em) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [empresa, categoria, titulo, descricao, link, g().portal_user.nome, agora()])).lastrowid;
    }
    if (arq && arq.filename) {
      const caminho = `treinamentos/${tid}`;
      await salvarArquivo(caminho, arq.read(), arq.mimetype || "application/octet-stream");
      await run("UPDATE portal_treinamentos SET arquivo_caminho = ?, arquivo_nome = ?, arquivo_tipo = ?, arquivo_tamanho = ? WHERE id = ?",
        [caminho, arq.filename, arq.mimetype || "application/octet-stream", arq.size, tid]);
    } else if (f.get("remover_arquivo")) {
      await apagarArquivo(`treinamentos/${tid}`);
      await run("UPDATE portal_treinamentos SET arquivo_caminho = '', arquivo_nome = '', arquivo_tipo = '', arquivo_tamanho = 0 WHERE id = ?", [tid]);
    }
    flash(id ? "Conteúdo atualizado." : "Conteúdo publicado.", "ok");
    return redirect(pagina({ etapa: categoria }));
  });

  post("portal_treinamento_excluir", "/treinamentos/<int:tid>/excluir", async (tid: number) => {
    exige_admin();
    checar_csrf();
    await apagarArquivo(`treinamentos/${tid}`);
    const t = await q1("SELECT categoria FROM portal_treinamentos WHERE id = ?", [tid]);
    await run("DELETE FROM portal_treinamentos WHERE id = ?", [tid]);
    flash("Conteúdo excluído.", "ok");
    const origem = request().form.get("origem") ?? "";
    return redirect(origem ? url_for("portal_treinamentos_empresa", { slug: origem, etapa: t ? etapa_de(t.categoria) : "pop" }) : url_for("portal_treinamentos"));
  });

  get("portal_treinamento_arquivo", "/treinamentos/<int:tid>/arquivo", async (tid: number) => {
    const user = g().portal_user;
    const t = await q1("SELECT * FROM portal_treinamentos WHERE id = ? AND ativo = 1", [tid]);
    if (!t || !t.arquivo_caminho) abort(404);
    if (t.empresa_slug && !user.admin) {
      const slugs = (await empresas_visiveis(user)).map((e) => e.slug);
      if (!slugs.includes(t.empresa_slug)) abort(403);
    }
    const dados = await lerArquivo(t.arquivo_caminho);
    if (!dados) abort(404);
    const inline = /^(application\/pdf|image\/|video\/)/.test(t.arquivo_tipo ?? "");
    return sendFile(dados, { download_name: t.arquivo_nome, mimetype: t.arquivo_tipo || "application/octet-stream", as_attachment: !inline });
  });
}
