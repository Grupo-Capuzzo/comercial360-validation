/* eslint-disable @typescript-eslint/no-explicit-any */
// OAuth por usuário para leitura da agenda Google. A sessão do Portal continua no Supabase.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { gravarConfig, lerConfig } from "../core/arquivos";
import { q1, run } from "../core/db";

const CHAVE_CONFIG = "google_calendar_credentials";
const URL_AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const URL_TOKEN = "https://oauth2.googleapis.com/token";
const URL_USERINFO = "https://openidconnect.googleapis.com/v1/userinfo";
const URL_API = "https://www.googleapis.com/calendar/v3";
const SCOPES = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
  "https://www.googleapis.com/auth/calendar.events.readonly",
];

export class GoogleCalendarError extends Error {}
export interface EventoAgendaGoogle {
  titulo: string;
  local: string;
  calendario: string;
  inicio: string;
  fim: string;
  diaInteiro: boolean;
  ordem: number;
}
export interface AgendaGoogleDia { itens: EventoAgendaGoogle[]; agendasLimitadas: string[] }

interface ClienteOAuth { client_id: string; client_secret: string; redirect_uris: string[] }
interface TokensGoogle { access_token: string; refresh_token: string; expires_at: number }

function chaveCifrado(): Buffer {
  const segredo = process.env.ERP_SESSION_SECRET;
  if (!segredo && process.env.NODE_ENV === "production") throw new GoogleCalendarError("A criptografia das credenciais Google não está configurada no servidor.");
  return createHash("sha256").update("portal-google-calendar-v1\0").update(segredo || "dev-somente-local").digest();
}

function cifrar(valor: string): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", chaveCifrado(), nonce);
  const dados = Buffer.concat([cipher.update(valor, "utf8"), cipher.final()]);
  return ["v1", nonce.toString("base64url"), cipher.getAuthTag().toString("base64url"), dados.toString("base64url")].join(".");
}

function decifrar(valor: string): string {
  try {
    const [versao, nonce, tag, dados] = valor.split(".");
    if (versao !== "v1" || !nonce || !tag || !dados) throw new Error("formato inválido");
    const decipher = createDecipheriv("aes-256-gcm", chaveCifrado(), Buffer.from(nonce, "base64url"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(dados, "base64url")), decipher.final()]).toString("utf8");
  } catch { throw new GoogleCalendarError("Não foi possível abrir a credencial Google protegida. Reconecte a agenda ou confira a chave de sessão do Portal."); }
}

function parsearCredenciais(raw: string): ClienteOAuth {
  let data: any;
  try { data = JSON.parse(raw); } catch { throw new GoogleCalendarError("O arquivo OAuth do Google não é um JSON válido."); }
  const web = data?.web;
  if (!web || typeof web.client_id !== "string" || typeof web.client_secret !== "string") {
    throw new GoogleCalendarError("Envie o JSON de um cliente OAuth do tipo Aplicativo da Web (web). O cliente atual do Gmail é do tipo instalado/desktop.");
  }
  const redirects = Array.isArray(web.redirect_uris) ? web.redirect_uris.filter((x: unknown) => typeof x === "string") : [];
  return { client_id: web.client_id, client_secret: web.client_secret, redirect_uris: redirects };
}

async function lerCliente(): Promise<ClienteOAuth> {
  const salvo = (await lerConfig(CHAVE_CONFIG)).trim();
  if (!salvo) throw new GoogleCalendarError("A conexão Google Agenda ainda não foi configurada pelo administrador do Portal.");
  try { return JSON.parse(decifrar(salvo)); }
  catch (e: any) { if (e instanceof GoogleCalendarError) throw e; throw new GoogleCalendarError("A credencial OAuth do Google está inválida. Envie novamente o JSON do cliente Web."); }
}

function exigirRedirect(cliente: ClienteOAuth, redirectUri: string) {
  if (!cliente.redirect_uris.includes(redirectUri)) {
    throw new GoogleCalendarError(`Adicione esta URI em URIs de redirecionamento autorizadas no cliente OAuth Web: ${redirectUri}`);
  }
}

export async function statusGoogleCalendar(redirectUri: string) {
  try {
    const cliente = await lerCliente();
    return { credenciais: true, retornoAutorizado: cliente.redirect_uris.includes(redirectUri), redirectUri };
  } catch { return { credenciais: false, retornoAutorizado: false, redirectUri }; }
}

export async function importarCredenciais(raw: string, redirectUri: string) {
  const cliente = parsearCredenciais(raw);
  exigirRedirect(cliente, redirectUri);
  await gravarConfig(CHAVE_CONFIG, cifrar(JSON.stringify(cliente)));
}

export async function urlAutorizacao(redirectUri: string, state: string): Promise<string> {
  const cliente = await lerCliente();
  exigirRedirect(cliente, redirectUri);
  const params = new URLSearchParams({
    client_id: cliente.client_id,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: SCOPES.join(" "),
    access_type: "offline",
    include_granted_scopes: "true",
    prompt: "select_account consent",
    state,
  });
  return `${URL_AUTH}?${params.toString()}`;
}

async function postForm(url: string, campos: Record<string, string>): Promise<Record<string, any>> {
  let resp: Response;
  try {
    resp = await fetch(url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(campos).toString(), signal: AbortSignal.timeout(20000) });
  } catch { throw new GoogleCalendarError("Não foi possível falar com o Google. Tente novamente."); }
  const raw = await resp.text();
  let json: any = {};
  try { json = JSON.parse(raw); } catch { /* resposta não JSON */ }
  if (!resp.ok) {
    const erro = String(json.error ?? "");
    if (erro === "invalid_grant") throw new GoogleCalendarError("A autorização Google expirou ou foi revogada. Conecte a agenda novamente.");
    if (erro === "redirect_uri_mismatch") throw new GoogleCalendarError("O endereço de retorno do Portal não está cadastrado no cliente OAuth Web do Google.");
    throw new GoogleCalendarError("O Google recusou a autorização. Confira o cliente OAuth Web, o consentimento e a URI de retorno.");
  }
  return json;
}

export async function trocarCodigo(code: string, redirectUri: string): Promise<TokensGoogle> {
  const cliente = await lerCliente();
  exigirRedirect(cliente, redirectUri);
  const r = await postForm(URL_TOKEN, { code, client_id: cliente.client_id, client_secret: cliente.client_secret, redirect_uri: redirectUri, grant_type: "authorization_code" });
  if (!r.access_token || !r.refresh_token) throw new GoogleCalendarError("O Google não entregou uma autorização de longa duração. Revise o consentimento OAuth e tente conectar novamente.");
  return { access_token: r.access_token, refresh_token: r.refresh_token, expires_at: Date.now() / 1000 + Number(r.expires_in ?? 3600) - 60 };
}

async function googleJson(url: string, accessToken: string): Promise<Record<string, any>> {
  let resp: Response;
  try { resp = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(15000) }); }
  catch { throw new GoogleCalendarError("A conexão com o Google Agenda falhou. Tente novamente."); }
  const raw = await resp.text();
  let json: any = {};
  try { json = JSON.parse(raw); } catch { /* resposta não JSON */ }
  if (!resp.ok) {
    if (resp.status === 401) throw new GoogleCalendarError("A autorização Google expirou ou foi revogada. Conecte a agenda novamente.");
    if (resp.status === 403 && /accessNotConfigured|has not been used|is disabled/i.test(raw)) throw new GoogleCalendarError("A API Google Calendar não está habilitada no projeto OAuth. Peça ao administrador para habilitá-la no Google Cloud.");
    if (resp.status === 403) throw new GoogleCalendarError("Esta conta não tem permissão para ler uma ou mais agendas selecionadas. Confira o acesso no Google Agenda.");
    throw new GoogleCalendarError("Não foi possível carregar a agenda da conta Google conectada.");
  }
  return json;
}

export async function emailGoogle(accessToken: string): Promise<string> {
  const perfil = await googleJson(URL_USERINFO, accessToken);
  if (!perfil.email || perfil.email_verified === false) throw new GoogleCalendarError("O Google não confirmou o e-mail da conta conectada.");
  return String(perfil.email);
}

export async function validarAcessoAgenda(accessToken: string) {
  const url = new URL(`${URL_API}/users/me/calendarList`);
  url.searchParams.set("maxResults", "1");
  await googleJson(url.toString(), accessToken);
}

export async function salvarConexao(usuarioId: number, email: string, tokens: TokensGoogle) {
  await run(
    "INSERT INTO erp.portal_agenda_google_tokens (usuario_id, google_email, tokens_cifrados, atualizado_em) VALUES (?, ?, ?, ?) " +
    "ON CONFLICT (usuario_id) DO UPDATE SET google_email = excluded.google_email, tokens_cifrados = excluded.tokens_cifrados, atualizado_em = excluded.atualizado_em",
    [usuarioId, email, cifrar(JSON.stringify(tokens)), new Date().toISOString()],
  );
  // Remove o feed legado após estabelecer a conexão OAuth.
  await run("DELETE FROM erp.portal_agendas WHERE usuario_id = ?", [usuarioId]);
}

export async function conexaoGoogle(usuarioId: number) {
  return q1("SELECT google_email FROM erp.portal_agenda_google_tokens WHERE usuario_id = ?", [usuarioId]);
}

async function tokensDoUsuario(usuarioId: number): Promise<{ email: string; tokens: TokensGoogle }> {
  const row = await q1("SELECT google_email, tokens_cifrados FROM erp.portal_agenda_google_tokens WHERE usuario_id = ?", [usuarioId]);
  if (!row) throw new GoogleCalendarError("Conecte uma conta Google para carregar a agenda.");
  let tokens: TokensGoogle;
  try { tokens = JSON.parse(decifrar(row.tokens_cifrados)); }
  catch (e: any) { if (e instanceof GoogleCalendarError) throw e; throw new GoogleCalendarError("A autorização Google guardada está inválida. Conecte a agenda novamente."); }
  const email = String(row.google_email ?? "");
  if (tokens.access_token && tokens.expires_at > Date.now() / 1000 + 60) return { email, tokens };
  if (!tokens.refresh_token) throw new GoogleCalendarError("A autorização Google expirou. Conecte a agenda novamente.");
  const cliente = await lerCliente();
  const r = await postForm(URL_TOKEN, { client_id: cliente.client_id, client_secret: cliente.client_secret, refresh_token: tokens.refresh_token, grant_type: "refresh_token" });
  if (!r.access_token) throw new GoogleCalendarError("Não foi possível renovar a autorização Google. Conecte a agenda novamente.");
  const novo: TokensGoogle = { access_token: r.access_token, refresh_token: r.refresh_token || tokens.refresh_token, expires_at: Date.now() / 1000 + Number(r.expires_in ?? 3600) - 60 };
  await run("UPDATE erp.portal_agenda_google_tokens SET tokens_cifrados = ?, atualizado_em = ? WHERE usuario_id = ?", [cifrar(JSON.stringify(novo)), new Date().toISOString(), usuarioId]);
  return { email, tokens: novo };
}

function proximoDia(iso: string) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}
function horarioBr(utc: number) {
  const p = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(utc));
  const get = (k: string) => p.find((x) => x.type === k)?.value ?? "00";
  return `${get("hour")}:${get("minute")}`;
}
function minutosBr(utc: number) {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(utc));
  return Number(p.find((x) => x.type === "hour")?.value ?? 0) * 60 + Number(p.find((x) => x.type === "minute")?.value ?? 0);
}
function inicioDiaBr(iso: string) { return Date.parse(`${iso}T00:00:00-03:00`); }

async function listarAgendas(token: string): Promise<any[]> {
  const out: any[] = [];
  let pageToken = "";
  do {
    const url = new URL(`${URL_API}/users/me/calendarList`);
    url.searchParams.set("maxResults", "250");
    url.searchParams.set("fields", "items(id,summary,selected,accessRole,timeZone),nextPageToken");
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    const data = await googleJson(url.toString(), token);
    out.push(...(data.items ?? []));
    pageToken = data.nextPageToken ?? "";
  } while (pageToken && out.length < 500);
  return out.filter((c) => c.id && c.selected !== false);
}

async function eventosDaAgenda(token: string, calendario: any, dia: string): Promise<EventoAgendaGoogle[]> {
  const proximo = proximoDia(dia);
  const inicioDia = inicioDiaBr(dia);
  const fimDia = inicioDiaBr(proximo);
  const url = new URL(`${URL_API}/calendars/${encodeURIComponent(calendario.id)}/events`);
  url.searchParams.set("timeMin", new Date(inicioDia).toISOString());
  url.searchParams.set("timeMax", new Date(fimDia).toISOString());
  url.searchParams.set("singleEvents", "true");
  url.searchParams.set("orderBy", "startTime");
  url.searchParams.set("maxResults", "250");
  url.searchParams.set("fields", "items(id,status,summary,location,visibility,start(date,dateTime),end(date,dateTime)),nextPageToken");
  const data = await googleJson(url.toString(), token);
  const out: EventoAgendaGoogle[] = [];
  for (const e of data.items ?? []) {
    if (e.status === "cancelled") continue;
    const resumo = calendario.accessRole === "freeBusyReader" || (e.visibility === "private" && !["owner", "writer"].includes(calendario.accessRole))
      ? "Compromisso reservado (detalhes ocultos)"
      : String(e.summary || "(sem título)");
    const titulo = resumo === "Busy" ? "Compromisso reservado (detalhes ocultos)" : resumo;
    const startDate = e.start?.date;
    const endDate = e.end?.date;
    if (startDate) {
      if (startDate <= dia && (!endDate || dia < endDate)) out.push({ titulo, local: String(e.location ?? ""), calendario: String(calendario.summary ?? "Agenda"), inicio: "", fim: "", diaInteiro: true, ordem: -1 });
      continue;
    }
    const utcIni = Date.parse(e.start?.dateTime ?? "");
    const utcFim = Date.parse(e.end?.dateTime ?? "");
    if (!Number.isFinite(utcIni) || !Number.isFinite(utcFim) || utcFim <= inicioDia || utcIni >= fimDia) continue;
    const ini = Math.max(utcIni, inicioDia);
    const fim = Math.min(utcFim, fimDia - 60000);
    out.push({ titulo, local: String(e.location ?? ""), calendario: String(calendario.summary ?? "Agenda"), inicio: horarioBr(ini), fim: horarioBr(fim), diaInteiro: false, ordem: minutosBr(ini) });
  }
  return out;
}

export async function eventosDoDia(usuarioId: number, dia: string): Promise<AgendaGoogleDia> {
  const { tokens } = await tokensDoUsuario(usuarioId);
  const agendas = await listarAgendas(tokens.access_token);
  if (agendas.length > 20) throw new GoogleCalendarError("Há mais de 20 agendas selecionadas nessa conta. Desmarque as agendas que não quer ver no Google Agenda e atualize o Portal.");
  const agendasLimitadas = agendas.filter((c) => c.accessRole === "freeBusyReader").map((c) => String(c.summary ?? "Agenda"));
  const itens: EventoAgendaGoogle[] = [];
  for (let i = 0; i < agendas.length; i += 5) {
    const bloco = await Promise.all(agendas.slice(i, i + 5).map((c) => eventosDaAgenda(tokens.access_token, c, dia)));
    for (const x of bloco) itens.push(...x);
  }
  return { itens: itens.sort((a, b) => a.ordem - b.ordem || a.titulo.localeCompare(b.titulo)), agendasLimitadas };
}

export async function desconectar(usuarioId: number) {
  const row = await q1("SELECT tokens_cifrados FROM erp.portal_agenda_google_tokens WHERE usuario_id = ?", [usuarioId]);
  if (row) {
    try {
      const tokens: TokensGoogle = JSON.parse(decifrar(row.tokens_cifrados));
      const revogacao = new URLSearchParams({ token: tokens.refresh_token || tokens.access_token });
      await fetch("https://oauth2.googleapis.com/revoke", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: revogacao.toString(), signal: AbortSignal.timeout(10000) });
    } catch { /* a conexão local será removida mesmo se o Google estiver indisponível */ }
  }
  await run("DELETE FROM erp.portal_agenda_google_tokens WHERE usuario_id = ?", [usuarioId]);
  await run("DELETE FROM erp.portal_agendas WHERE usuario_id = ?", [usuarioId]);
}
