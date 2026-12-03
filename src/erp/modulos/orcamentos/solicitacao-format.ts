export const MATERIAIS = ["Hidráulico", "Elétrico", "Alvenaria/Construção", "Pintura", "Revestimento/Acabamento", "Climatização", "Esquadrias", "Iluminação", "Ferramentas", "Outro"];
export const ANDARES = ["Subsolo", "Térreo", "1º andar", "2º andar", "3º andar", "4º andar", "5º andar"];
export const URGENCIAS = ["baixa", "normal", "alta", "critica"];
export const OBRAS = [["ethernexus", "Ether Nexus"], ["grao", "Grão"], ["worldgym", "World Gym"], ["outro", "Outra obra"]] as const;

export function jsonArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((x) => String(x ?? "")).filter(Boolean);
  if (typeof value !== "string") return value == null || value === "" ? [] : [String(value)];
  const text = value.trim();
  if (!text) return [];
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) return parsed.map((x) => String(x ?? "")).filter(Boolean);
  } catch { /* texto legado: apresenta como um único valor */ }
  return [text];
}

export function isoDate(value: unknown): string {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  const text = String(value ?? "").trim();
  if (!text) return "";
  if (/^\d{4}-\d{2}-\d{2}(?:$|T|\s)/.test(text)) return text.slice(0, 10);
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? "" : parsed.toISOString().slice(0, 10);
}

export function temAndarObrigatorio(obra: unknown, andares: unknown[]): boolean {
  return obra !== "ethernexus" || andares.length > 0;
}

export function dataBr(value: unknown): string {
  const iso = isoDate(value);
  if (!iso) return "";
  const [ano, mes, dia] = iso.split("-");
  return `${dia}/${mes}/${ano}`;
}

