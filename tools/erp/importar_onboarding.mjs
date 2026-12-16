// Importação mecânica dos manuais aprovados. O ZIP é fornecido fora do repositório.
// Uso: node tools/erp/importar_onboarding.mjs <pasta extraída>
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseDocument } from "htmlparser2";
import postcss from "postcss";
import sanitizeHtml from "sanitize-html";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const files = {
  grupo: "onboarding_grupo_capuzzo_logos_transparentes_1.html",
  "ether-nexus": "manual_onboarding_ether_nexus_v3_nf.html",
  hortstufas: "manual_onboarding_hortstufas_com_todas_as_fotos_1.html",
  "terceiriza-facil": "manual_equipe_operacoes_terceiriza_facil_1.html",
  "amyna-bp-engenharia": "Manual_Onboarding_Amyna_BP_Engenharia (1).html",
  "quattro-odontologia": "Manual_Onboarding_Quattro_Odontologia (1).html",
  "061-mktg": "Manual_Operacional_061_MKTG (2).html",
};

const CSS_AT_RULES = new Set(["media", "supports", "layer", "container", "keyframes", "-webkit-keyframes"]);
const STYLE_OVERRIDES = `html{scroll-behavior:auto!important}[hidden]{display:revert!important}
@media(max-width:1000px){aside,.sidebar,.rail,.side-menu{position:relative!important;transform:none!important;display:block!important;width:auto!important;height:auto!important;inset:auto!important;max-height:none!important}.page,.main,.main-content,main{margin-left:0!important;padding-left:20px!important}.scrim,.mobile-scrim{display:none!important}}
input[type=search],.search-wrap,.search-box,.searchbar{display:none!important}img{max-width:100%}`;

function decodeCssEscapes(value) {
  return value.replace(/\\([0-9a-f]{1,6})\s?|\\([\s\S])/gi, (_match, hex, escaped) => {
    if (!hex) return escaped;
    const codePoint = Number.parseInt(hex, 16);
    if (!codePoint || codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) return "\uFFFD";
    return String.fromCodePoint(codePoint);
  });
}

function hasActiveCss(value) {
  const normalized = decodeCssEscapes(value).replace(/\/\*[\s\S]*?\*\//g, "").toLowerCase();
  return /(?:url|image|image-set|cross-fade|element)\s*\(|expression\s*\(|javascript\s*:|vbscript\s*:|behavior\s*:|-moz-binding|@import|<\/style/i.test(normalized);
}

function sanitizeCss(source) {
  try {
    const root = postcss.parse(source, { from: undefined });
    root.walkAtRules((rule) => {
      const name = rule.name.toLowerCase();
      if (!CSS_AT_RULES.has(name) || hasActiveCss(rule.params)) return rule.remove();
      if ((name === "keyframes" || name === "-webkit-keyframes") && !/^[-_a-z][\w-]*$/i.test(rule.params.trim())) return rule.remove();
    });
    root.walkDecls((decl) => {
      if (!/^--[\w-]+$|^[-a-z][\w-]*$/i.test(decodeCssEscapes(decl.prop)) || decl.value.length > 2048 || hasActiveCss(decl.value)) {
        decl.remove();
      }
    });
    root.walkRules((rule) => {
      if (hasActiveCss(rule.selector) || !rule.nodes?.length) rule.remove();
    });
    // CSS text is reinserted in an HTML raw-text element. Escaping '<' prevents
    // any attacker supplied closing tag from leaving the style element.
    return root.toString().replace(/</g, "\\3C ");
  } catch {
    return "";
  }
}

function safeImageSource(src) {
  return /^https:\/\//i.test(src) || /^data:image\/(?:png|jpe?g|webp|gif);base64,/i.test(src);
}

function sanitizeTag(tagName, attribs) {
  if (attribs.style) {
    const style = sanitizeCss(attribs.style);
    if (style) attribs.style = style;
    else delete attribs.style;
  }
  if (tagName === "img" && attribs.src && !safeImageSource(attribs.src)) delete attribs.src;
  return { tagName, attribs };
}

function sanitizeAnchor(tagName, attribs) {
  const safe = sanitizeTag(tagName, attribs).attribs;
  const internal = (safe.href || "").startsWith("#");
  return { tagName: "a", attribs: { ...safe, target: internal ? "_self" : "_blank", rel: "noopener noreferrer" } };
}

export function sanitizeManual(html) {
  const source = String(html);
  const styles = [];
  const readText = (node) => node.type === "text" ? node.data : (node.children || []).map(readText).join("");
  const collectStyles = (node) => {
    if (node.name?.toLowerCase() === "style") {
      const cleanCss = sanitizeCss((node.children || []).map(readText).join(""));
      if (cleanCss) styles.push(cleanCss);
      return;
    }
    for (const child of node.children || []) collectStyles(child);
  };
  collectStyles(parseDocument(source));
  const cleanHtml = sanitizeHtml(source, {
    allowedTags: [...sanitizeHtml.defaults.allowedTags, "html", "head", "body", "title", "img", "section", "article", "nav", "header", "footer", "main", "aside", "details", "summary", "figure", "figcaption", "picture", "source", "table", "thead", "tbody", "tfoot", "tr", "th", "td", "colgroup", "col", "dl", "dt", "dd", "mark", "del", "ins", "sub", "sup"],
    allowedAttributes: {
      "*": ["class", "id", "title", "lang", "dir", "role", "style", "aria-*", "data-*"],
      a: ["href", "name", "target", "rel"],
      img: ["src", "alt", "width", "height", "loading", "decoding"],
      source: ["src", "type"],
      th: ["colspan", "rowspan", "scope"],
      td: ["colspan", "rowspan"],
    },
    allowedSchemes: ["https", "mailto", "tel"],
    allowedSchemesByTag: { img: ["https", "data"] },
    allowProtocolRelative: false,
    parseStyleAttributes: false,
    disallowedTagsMode: "discard",
    nonTextTags: ["script", "style", "textarea", "option", "xmp", "iframe", "noembed", "noframes", "object", "embed", "svg", "math", "template"],
    nestingLimit: 50,
    transformTags: { "*": sanitizeTag, a: sanitizeAnchor },
  });
  const stylesMarkup = [...styles, STYLE_OVERRIDES].map((css) => `<style>${css}</style>`).join("\n");
  const headMarkup = `<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${stylesMarkup}`;
  let documentHtml;
  if (/<\/head\s*>/i.test(cleanHtml)) {
    documentHtml = cleanHtml.replace(/<\/head\s*>/i, `${headMarkup}</head>`);
  } else if (/<html\b[^>]*>/i.test(cleanHtml)) {
    documentHtml = cleanHtml.replace(/<html\b[^>]*>/i, (tag) => `${tag}<head>${headMarkup}</head>`);
  } else {
    documentHtml = `<html><head>${headMarkup}</head><body>${cleanHtml}</body></html>`;
  }
  return /<!doctype\s+html/i.test(documentHtml) ? documentHtml : `<!doctype html>${documentHtml}`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const source = process.argv[2];
  if (!source) throw new Error("Informe a pasta extraída de manuais_onboarding.zip");
  const destination = path.join(root, "src/erp/templates/treinamentos/manuais");
  fs.mkdirSync(destination, { recursive: true });
  for (const [id, filename] of Object.entries(files)) {
  let html = fs.readFileSync(path.join(source, filename), "utf8");
  // Correção institucional solicitada: Grão deixou o Grupo; não publicar a antiga apresentação.
  if (id === "grupo") {
    html = html.replace(/<article\b[^>]*>[\s\S]*?<\/article>/gi, (block) => /Restaurante Grão/.test(block) ? "" : block);
    html = html.replace(/<div class="client-card"><h3>Grão<\/h3>[\s\S]*?<\/div>/gi, "");
  }
  html = sanitizeManual(html);
  fs.writeFileSync(path.join(destination, `${id}.html`), html, "utf8");
  console.log(`${id}: ${Buffer.byteLength(html)} bytes`);
  }
}
