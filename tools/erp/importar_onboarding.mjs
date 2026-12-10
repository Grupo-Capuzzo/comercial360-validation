// Importação mecânica dos manuais aprovados. O ZIP é fornecido fora do repositório.
// Uso: node tools/erp/importar_onboarding.mjs <pasta extraída>
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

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

export function sanitizeManual(html) {
  return html
    .replace(/<(script|iframe|object|embed|form|svg|math)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<(script|iframe|object|embed|form|svg|math|base|link|meta)\b[^>]*\/?\s*>/gi, "")
    .replace(/<button\b[^>]*>[\s\S]*?<\/button\s*>/gi, "")
    .replace(/\s(?:on[a-z]+|srcdoc|formaction|action|ping|autofocus)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\s(?:href|src)\s*=\s*(["'])(?!https:\/\/|data:image\/(?:png|jpeg|jpg|webp|gif);base64,|#|mailto:)[\s\S]*?\1/gi, "")
    .replace(/<a\b([^>]*)>/gi, (_all, attrs) => `<a${attrs.replace(/\s(?:target|rel)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")} target="${/href\s*=\s*["']#/.test(attrs) ? "_self" : "_blank"}" rel="noopener noreferrer">`)
    .replace(/@import\s+[^;]+;/gi, "")
    // Menus, busca e botões dos originais dependiam de scripts. O leitor usa busca do navegador.
    .replace(/<\/head>/i, `<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>
      html{scroll-behavior:auto!important} [hidden]{display:revert!important}
      @media(max-width:1000px){aside,.sidebar,.rail,.side-menu{position:relative!important;transform:none!important;display:block!important;width:auto!important;height:auto!important;inset:auto!important;max-height:none!important}.page,.main,.main-content,main{margin-left:0!important;padding-left:20px!important}.scrim,.mobile-scrim{display:none!important}}
      input[type=search],.search-wrap,.search-box,.searchbar{display:none!important}
      img{max-width:100%}
    </style></head>`);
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
