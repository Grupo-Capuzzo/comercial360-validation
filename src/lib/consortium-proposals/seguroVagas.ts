
/** Regra comercial: grupo com menos de 10% de vagas disponíveis exige seguro prestamista.
 *  Fonte: oferta operacional mais recente, com cadastro de grupo como fallback. */
export type VagasGrupo = {
  grupo: string;
  vagasDisponiveis: number | null;
  numeroConsorciados: number | null;
  tipoSeguro: string | null;
  updatedAt?: string | null;
};
export type StatusSeguroVagas = "OBRIGATORIO" | "LIVRE" | "SEM_VAGAS" | "INDEFINIDO";
export type AvaliacaoSeguroVagas = {
  status: StatusSeguroVagas;
  /** Percentual real, sem arredondar. */
  percentualVagas: number | null;
  motivo: "VAGAS" | "CADASTRO" | null;
};

export const LIMITE_VAGAS_SEGURO_PCT = 10;
const normTipo = (v: string | null | undefined) => String(v ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().trim();

export function avaliarSeguroVagas(info: VagasGrupo | null | undefined): AvaliacaoSeguroVagas {
  if (!info) return { status: "INDEFINIDO", percentualVagas: null, motivo: null };
  const vagas = info.vagasDisponiveis, total = info.numeroConsorciados;
  const cadastroObrigatorio = normTipo(info.tipoSeguro) === "SEGURO OBRIGATORIO";
  if (vagas == null || total == null || !Number.isFinite(vagas) || !Number.isFinite(total) || total <= 0 || vagas < 0) {
    return cadastroObrigatorio ? { status: "OBRIGATORIO", percentualVagas: null, motivo: "CADASTRO" } : { status: "INDEFINIDO", percentualVagas: null, motivo: null };
  }
  const percentualVagas = (vagas / total) * 100;
  if (vagas === 0) return { status: "SEM_VAGAS", percentualVagas: 0, motivo: null };
  if (percentualVagas < LIMITE_VAGAS_SEGURO_PCT) return { status: "OBRIGATORIO", percentualVagas, motivo: "VAGAS" };
  if (cadastroObrigatorio) return { status: "OBRIGATORIO", percentualVagas, motivo: "CADASTRO" };
  return { status: "LIVRE", percentualVagas, motivo: null };
}

export const fmtPctVagas = (v: number | null) => v == null ? "—" : `${v.toFixed(2).replace(".", ",")}%`;
export const referenciaVagas = (info: VagasGrupo | undefined) => {
  const dia = info?.updatedAt?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dia) return `${dia[3]}/${dia[2]}/${dia[1]}`;
  const data = info?.updatedAt ? new Date(info.updatedAt) : null;
  return data && Number.isFinite(data.getTime()) ? data.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }) : "não informada";
};
export function diferencaSeguroMesmaCarta(sem: number | null | undefined, com: number | null | undefined) {
  return sem != null && com != null && Number.isFinite(sem) && Number.isFinite(com) ? Math.round((com - sem) * 100) / 100 : null;
}


