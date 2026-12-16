import type { AssembleiaResumo, GrupoDisponivel } from "./source-types";

/* ---------------------------------------------------------------------------
 * Classificação canônica do tp_lance.
 * LIVRE, LIVRE SEM EMBUTIDO e LIVRE COM EMBUTIDO são modalidades DISTINTAS.
 * Nunca usar includes("LIVRE") isolado: os três textos contêm "LIVRE".
 * ------------------------------------------------------------------------- */
export type TipoLanceCanonico =
  | "LIVRE"
  | "LIVRE_SEM_EMBUTIDO"
  | "LIVRE_COM_EMBUTIDO"
  | "FIXO"
  | "FIDELIDADE"
  | "SORTEIO"
  | "OUTRO";

export const normalizarTpLance = (v: unknown) =>
  String(v ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/\s+/g, " ")
    .trim();

/** Igualdade após normalização; testa os tipos específicos ANTES do LIVRE puro. */
export function classificarTipoLance(tp: unknown): TipoLanceCanonico {
  const n = normalizarTpLance(tp);
  if (!n) return "OUTRO";
  if (/^LIVRE SEM EMBUTIDO$/.test(n)) return "LIVRE_SEM_EMBUTIDO";
  if (/^LIVRE COM EMBUTIDO$/.test(n)) return "LIVRE_COM_EMBUTIDO";
  if (/SEM EMBUTIDO/.test(n) && /LIVRE/.test(n)) return "LIVRE_SEM_EMBUTIDO";
  if (/COM EMBUTIDO/.test(n) && /LIVRE/.test(n)) return "LIVRE_COM_EMBUTIDO";
  if (/^LIVRE$/.test(n)) return "LIVRE";
  if (/^SORTEIO/.test(n)) return "SORTEIO";
  if (/FIDELID/.test(n)) return "FIDELIDADE";
  if (/^FIXO|^FIXA/.test(n)) return "FIXO";
  if (/^LIVRE\b/.test(n)) return "LIVRE";
  return "OUTRO";
}

export const LABEL_TIPO_LANCE: Record<TipoLanceCanonico, string> = {
  LIVRE: "LIVRE",
  LIVRE_SEM_EMBUTIDO: "LIVRE SEM EMBUTIDO",
  LIVRE_COM_EMBUTIDO: "LIVRE COM EMBUTIDO",
  FIXO: "FIXO",
  FIDELIDADE: "FIDELIDADE",
  SORTEIO: "SORTEIO",
  OUTRO: "OUTRO",
};

/** Modalidade histórica exigida conforme a composição do lance da proposta. */
export function modalidadeReferenciaProposta(desejaEmbutido: boolean): TipoLanceCanonico {
  return desejaEmbutido ? "LIVRE_COM_EMBUTIDO" : "LIVRE_SEM_EMBUTIDO";
}

/**
 * Condição explícita de existência de simulação de lance.
 * Se for falsa, NENHUM cálculo/exibição de lance pode ocorrer (tela ou PDF):
 * nada de valores padrão, herança de outra carta/combinação ou fallback.
 */
export function possuiSimulacaoLance(f: {
  tem_lance_proprio?: string | null;
  lance_proprio_valor?: number | null;
  tem_lance_fipe?: string | null;
  lance_fipe_valor?: number | null;
  deseja_lance_embutido?: string | null;
  percentual_lance_embutido?: number | null;
}): boolean {
  return (
    (f.tem_lance_proprio === "SIM" && Number(f.lance_proprio_valor) > 0) ||
    (f.tem_lance_fipe === "SIM" && Number(f.lance_fipe_valor) > 0) ||
    (f.deseja_lance_embutido === "SIM" && Number(f.percentual_lance_embutido) > 0)
  );
}

/**
 * Guarda de sanidade para carta individual (fora de combinação): um lance
 * próprio acima do valor de referência da própria carta (>100%) nunca é
 * válido — indica estado reaproveitado de outra proposta. Nesses casos o
 * lance é ignorado em vez de exibido.
 */
export function lanceIndividualValido(valorLance: number, valorReferencia: number): boolean {
  if (!Number.isFinite(valorLance) || valorLance <= 0) return false;
  if (!Number.isFinite(valorReferencia) || valorReferencia <= 0) return false;
  return valorLance <= valorReferencia;
}

export const semHistoricoMsg = (m: TipoLanceCanonico) =>
  m === "LIVRE_COM_EMBUTIDO"
    ? "Sem histórico para Livre com Embutido"
    : m === "LIVRE_SEM_EMBUTIDO"
      ? "Sem histórico para Livre sem Embutido"
      : `Sem histórico para ${LABEL_TIPO_LANCE[m]}`;

/**
 * Mantido apenas por compatibilidade de assinatura: NÃO cria mais linhas
 * sintéticas. Copiar percentuais de "LIVRE SEM EMBUTIDO" para
 * "LIVRE COM EMBUTIDO" era a causa das modalidades duplicadas.
 */
export function expandirComEmbutido<T extends { tp_lance: string }>(
  por_tp_lance: T[] | undefined | null,
  _permiteEmbutido?: boolean,
): T[] {
  return por_tp_lance ?? [];
}


export type Aderencia = "Forte" | "Atenção" | "Fraca" | "Sem histórico";

/**
 * Classificação baseada em menor/maior lance contemplado real (NÃO usa média).
 * - lance_total >= ref_maior              → Forte
 * - lance_total >= ref_menor (e < maior)  → Atenção
 * - lance_total <  ref_menor              → Fraca
 * - sem ref_menor e sem ref_maior         → Sem histórico
 */
export function classificarAderencia(
  lance_total_pct: number,
  ref_menor: number | null,
  ref_maior: number | null,
): Aderencia {
  if (ref_menor == null && ref_maior == null) return "Sem histórico";
  if (ref_maior != null && lance_total_pct >= ref_maior) return "Forte";
  if (ref_menor != null && lance_total_pct >= ref_menor) return "Atenção";
  return "Fraca";
}

export function aderenciaColor(a: Aderencia): string {
  switch (a) {
    case "Forte": return "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30";
    case "Atenção": return "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30";
    case "Fraca": return "bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30";
    default: return "bg-muted text-muted-foreground border-border";
  }
}

export type CenarioLance = {
  rotulo: "Sem embutido" | "Com embutido";
  lance_proprio_valor: number;
  lance_proprio_pct: number;
  lance_emb_pct: number;
  lance_emb_valor: number;
  lance_total_pct: number;
  lance_total_valor: number;
  ref_menor: number | null;
  ref_media: number | null;
  ref_maior: number | null;
  /** Modalidade histórica usada neste cenário (LIVRE SEM/COM EMBUTIDO). */
  ref_modalidade: string;
  ref_disponivel: boolean;
  ref_mensagem?: string;
  gap_menor_pp: number | null;
  gap_media_pp: number | null;
  gap_maior_pp: number | null;
  gap_menor_valor: number | null;
  gap_media_valor: number | null;
  gap_maior_valor: number | null;
  aderencia: Aderencia;
};

/**
 * Retorna referências menor/média/maior considerando os tipos não-sorteio.
 * `menor` = MIN real entre os tipos · `maior` = MAX real · `media` mantida
 * apenas para compatibilidade interna (não deve ser exibida como principal).
 */
export function refsHistoricas(ass: AssembleiaResumo | undefined): {
  menor: number | null;
  media: number | null;
  maior: number | null;
} {
  if (!ass || !ass.por_tp_lance.length) return { menor: null, media: null, maior: null };
  const tipos = ass.por_tp_lance.filter((t) => !/sorteio/i.test(t.tp_lance));
  const menores = tipos.map((t) => t.pct_menor_lance_contemp).filter((n): n is number => n != null);
  const medias = tipos.map((t) => t.pct_media_lance_contemp).filter((n): n is number => n != null);
  const maiores = tipos.map((t) => t.pct_maior_lance_contemp).filter((n): n is number => n != null);
  return {
    menor: menores.length ? Math.min(...menores) : null,
    media: medias.length ? medias.reduce((a, b) => a + b, 0) / medias.length : null,
    maior: maiores.length ? Math.max(...maiores) : null,
  };
}

/**
 * Base de referência única para todos os cálculos de lance:
 * valor_referencia_lance = vlr_bem + (vlr_bem * pct_adm / 100)
 */
export function valorReferenciaLance(
  vlr_bem: number | null | undefined,
  pct_adm: number | null | undefined,
): { credito: number; taxaAdm: number; referencia: number } {
  const credito = Number(vlr_bem ?? 0);
  const adm = Number(pct_adm ?? 0);
  const taxaAdm = (credito * adm) / 100;
  return { credito, taxaAdm, referencia: credito + taxaAdm };
}

export type LanceOfertado = {
  referencia: number;
  taxaAdm: number;
  credito: number;
  lance_proprio_valor: number;
  lance_fipe_informado: number;
  lance_fipe_valor: number; // valor considerado = min(informado, 60% do crédito)
  lance_fipe_limite: number; // 60% do crédito da carta
  lance_fipe_excedente: number;
  lance_fipe_houve_limitacao: boolean;
  lance_fipe_pct_considerado: number; // sobre o crédito (vlr_bem)
  lance_embutido_valor: number;
  lance_embutido_pct: number; // sobre referência
  lance_total_valor: number;
  lance_total_pct: number; // sobre referência
};

/**
 * Regra final do Lance FIPE:
 * - O cliente pode ofertar até 100% do valor FIPE informado.
 * - O valor considerado na proposta é limitado a 60% do CRÉDITO da carta.
 *   limite      = credito * 0.60
 *   considerado = min(informado, limite)
 *   excedente   = max(informado - considerado, 0)
 * Aplicado individualmente por proposta / cenário.
 */
export function calcularLanceFipe(credito: number, lanceFipeInformado: number) {
  const c = Math.max(0, Number(credito) || 0);
  const informado = Math.max(0, Number(lanceFipeInformado) || 0);
  const limite = c * 0.6;
  const considerado = Math.min(informado, limite);
  const excedente = Math.max(informado - considerado, 0);
  const percentualConsiderado = c > 0 ? (considerado / c) * 100 : 0;
  return {
    lanceFipeInformado: informado,
    limite,
    considerado,
    excedente,
    percentualConsiderado,
    houveLimitacao: excedente > 0,
  };
}

/**
 * Lance total ofertado considerando próprio + FIPE (min(FIPE informado, 60% do crédito)) + embutido,
 * com percentual SEMPRE sobre o valor de referência.
 */
export function calcLanceOfertado(
  g: Pick<GrupoDisponivel, "vlr_bem" | "pct_adm" | "pct_lance_emb">,
  opts: {
    lance_proprio_valor?: number | null;
    lance_fipe_valor?: number | null;
    incluirEmbutido?: boolean;
  },
): LanceOfertado {
  const { credito, taxaAdm, referencia } = valorReferenciaLance(g.vlr_bem, g.pct_adm);
  const lp = Math.max(0, Number(opts.lance_proprio_valor ?? 0) || 0);
  const fipe = calcularLanceFipe(credito, Number(opts.lance_fipe_valor ?? 0) || 0);
  const embPct = Number(g.pct_lance_emb ?? 0);
  const incluirEmb = opts.incluirEmbutido !== false && embPct > 0;
  const lance_embutido_valor = incluirEmb ? (referencia * embPct) / 100 : 0;
  const lance_total_valor = lp + fipe.considerado + lance_embutido_valor;
  const lance_total_pct = referencia > 0 ? (lance_total_valor / referencia) * 100 : 0;
  return {
    referencia,
    taxaAdm,
    credito,
    lance_proprio_valor: lp,
    lance_fipe_informado: fipe.lanceFipeInformado,
    lance_fipe_valor: fipe.considerado,
    lance_fipe_limite: fipe.limite,
    lance_fipe_excedente: fipe.excedente,
    lance_fipe_houve_limitacao: fipe.houveLimitacao,
    lance_fipe_pct_considerado: fipe.percentualConsiderado,
    lance_embutido_valor,
    lance_embutido_pct: incluirEmb ? embPct : 0,
    lance_total_valor,
    lance_total_pct,
  };
}

/**
 * Parcela estimada após a contemplação.
 * Fórmula: (referencia - parcela_atual - lance_total) / (prazo - 1)
 */
export function calcParcelaPosContemplacao(args: {
  referencia: number;
  parcela_atual: number | null | undefined;
  lance_total: number;
  prazo_total: number | null | undefined;
}): { valor: number | null; prazoRemanescente: number | null; motivo?: string } {
  const prazo = Number(args.prazo_total ?? 0);
  if (!prazo || prazo <= 1) return { valor: null, prazoRemanescente: null, motivo: "Prazo insuficiente para estimar parcela pós-contemplação." };
  const parcela = Number(args.parcela_atual ?? 0);
  if (!Number.isFinite(parcela) || parcela <= 0) return { valor: null, prazoRemanescente: prazo - 1, motivo: "Parcela atual indisponível." };
  const rem = prazo - 1;
  const bruto = (args.referencia - parcela - args.lance_total) / rem;
  if (bruto < 0) return { valor: 0, prazoRemanescente: rem, motivo: "Lance total superior ao saldo estimado." };
  return { valor: bruto, prazoRemanescente: rem };
}

/** Percentual de embutido efetivo: o informado nunca ultrapassa o limite
 *  cadastrado para a carta/grupo (ex.: 1558 até 30%). Sem limite cadastrado,
 *  mantém o informado. */
export function limitarEmbutido(informado: number | null | undefined, limite: number | null | undefined): number {
  const inf = Number(informado ?? 0);
  const lim = Number(limite ?? 0);
  if (!(inf > 0)) return lim > 0 ? lim : 0;
  return lim > 0 ? Math.min(inf, lim) : inf;
}

export function calcularCenarios(
  g: GrupoDisponivel,
  ass: AssembleiaResumo | undefined,
  lance_proprio_valor: number,
  opts?: { percentualLanceEmbutidoInformado?: number | null },
): { semEmb: CenarioLance; comEmb: CenarioLance } {
  const { credito: vlr_bem, referencia } = valorReferenciaLance(g.vlr_bem, g.pct_adm);
  const lance_proprio_pct = referencia > 0 ? (lance_proprio_valor / referencia) * 100 : 0;
  const pctInformado = Number(opts?.percentualLanceEmbutidoInformado ?? 0);
  const lance_emb_pct = limitarEmbutido(pctInformado, g.pct_lance_emb);
  const lance_emb_valor = (referencia * lance_emb_pct) / 100;
  const build = (rotulo: "Sem embutido" | "Com embutido", embPct: number, embValor: number): CenarioLance => {
    // Cada cenário usa EXCLUSIVAMENTE sua própria modalidade histórica.
    const refs = selecionarRefAssembleia(ass, { desejaEmbutido: rotulo === "Com embutido" });
    const total_pct = lance_proprio_pct + embPct;
    const total_valor = lance_proprio_valor + embValor;
    const gap_menor_pp = refs.menor != null ? refs.menor - total_pct : null;
    const gap_media_pp = refs.media != null ? refs.media - total_pct : null;
    const gap_maior_pp = refs.maior != null ? refs.maior - total_pct : null;
    return {
      rotulo,
      lance_proprio_valor,
      lance_proprio_pct,
      lance_emb_pct: embPct,
      lance_emb_valor: embValor,
      lance_total_pct: total_pct,
      lance_total_valor: total_valor,
      ref_menor: refs.menor,
      ref_media: refs.media,
      ref_maior: refs.maior,
      ref_modalidade: refs.modalidadeEsperadaLabel,
      ref_disponivel: refs.origem === "grupo",
      ref_mensagem: refs.mensagem,
      gap_menor_pp,
      gap_media_pp,
      gap_maior_pp,
      gap_menor_valor: gap_menor_pp != null ? (Math.max(gap_menor_pp, 0) / 100) * referencia : null,
      gap_media_valor: gap_media_pp != null ? (Math.max(gap_media_pp, 0) / 100) * referencia : null,
      gap_maior_valor: gap_maior_pp != null ? (Math.max(gap_maior_pp, 0) / 100) * referencia : null,
      aderencia: classificarAderencia(total_pct, refs.menor, refs.maior),
    };
  };

  return {
    semEmb: build("Sem embutido", 0, 0),
    comEmb: build("Com embutido", lance_emb_pct, lance_emb_valor),
  };
}


export const fmtPP = (v: number | null | undefined) =>
  v == null ? "—" : `${v >= 0 ? "+" : ""}${Number(v).toFixed(2).replace(".", ",")} p.p.`;

/**
 * Seleciona a referência de assembleia adequada ao tipo de lance da proposta.
 * - deseja_lance_embutido = "SIM" → exclusivamente "LIVRE COM EMBUTIDO"
 * - caso contrário          → exclusivamente "LIVRE SEM EMBUTIDO"
 * NUNCA usa "LIVRE" como substituto silencioso de nenhuma delas.
 */
export type RefAssembleia = {
  tp_lance: string | null;
  menor: number | null;
  media: number | null;
  maior: number | null;
  origem: "grupo" | "sem_referencia";
  modalidadeEsperada: TipoLanceCanonico;
  modalidadeEsperadaLabel: string;
  mensagem?: string;
};

export function selecionarRefAssembleia(
  ass: AssembleiaResumo | undefined,
  opts: { desejaEmbutido?: boolean } = {},
): RefAssembleia {
  const alvo = modalidadeReferenciaProposta(!!opts.desejaEmbutido);
  const label = LABEL_TIPO_LANCE[alvo];
  const tipos = ass?.por_tp_lance ?? [];
  const escolha = tipos.find(
    (t) =>
      classificarTipoLance(t.tp_lance) === alvo &&
      (t.pct_menor_lance_contemp != null ||
        t.pct_maior_lance_contemp != null ||
        t.pct_media_lance_contemp != null),
  );
  if (!escolha) {
    return {
      tp_lance: null,
      menor: null,
      media: null,
      maior: null,
      origem: "sem_referencia",
      modalidadeEsperada: alvo,
      modalidadeEsperadaLabel: label,
      mensagem: semHistoricoMsg(alvo),
    };
  }
  return {
    tp_lance: escolha.tp_lance,
    menor: escolha.pct_menor_lance_contemp ?? null,
    media: escolha.pct_media_lance_contemp ?? null,
    maior: escolha.pct_maior_lance_contemp ?? null,
    origem: "grupo",
    modalidadeEsperada: alvo,
    modalidadeEsperadaLabel: label,
  };
}

export type StatusFipe = "acima_media" | "abaixo_media" | "sem_referencia";

export type AnaliseLanceFipe = {
  status: StatusFipe;
  pctFipe: number;
  mediaAplicavel: number | null;
  tpLanceUsado: string | null;
  diferencaPP: number | null;
  titulo: string;
  mensagem: string;
};

/**
 * Compara o % do Lance FIPE com a média de contemplação das últimas 3 assembleias.
 * O percentual é calculado sobre o valor de referência (crédito + taxa adm).
 * Preferência: "LIVRE SEM EMBUTIDO" → "LIVRE" → qualquer não-sorteio.
 */
export function analisarLanceFipe(
  vlr_bem: number | null | undefined,
  lance_fipe_valor: number | null | undefined,
  ass: AssembleiaResumo | undefined,
  pct_adm?: number | null,
): AnaliseLanceFipe | null {
  const { credito, referencia } = valorReferenciaLance(vlr_bem, pct_adm);
  const fipeLim = calcularLanceFipe(credito, Number(lance_fipe_valor ?? 0));
  const fipe = fipeLim.considerado;
  if (credito <= 0 || fipe <= 0 || referencia <= 0) return null;
  const pctFipe = (fipe / referencia) * 100;


  const tipos = ass?.por_tp_lance ?? [];
  const elegiveis = tipos.filter((t) => t.pct_media_lance_contemp != null);
  // Lance FIPE é recurso próprio: referência é sempre "LIVRE SEM EMBUTIDO".
  const escolha =
    elegiveis.find((t) => classificarTipoLance(t.tp_lance) === "LIVRE_SEM_EMBUTIDO") ?? null;

  if (!escolha || escolha.pct_media_lance_contemp == null) {
    return {
      status: "sem_referencia",
      pctFipe,
      mediaAplicavel: null,
      tpLanceUsado: null,
      diferencaPP: null,
      titulo: semHistoricoMsg("LIVRE_SEM_EMBUTIDO"),
      mensagem:
        "Não há histórico de Livre sem Embutido nas últimas 3 assembleias para comparar o Lance FIPE.",
    };
  }
  const media = Number(escolha.pct_media_lance_contemp);
  const diff = pctFipe - media;
  const acima = pctFipe >= media;
  return {
    status: acima ? "acima_media" : "abaixo_media",
    pctFipe,
    mediaAplicavel: media,
    tpLanceUsado: escolha.tp_lance,
    diferencaPP: diff,
    titulo: acima
      ? "Lance FIPE igual ou acima da média das últimas 3 assembleias"
      : "Lance FIPE abaixo da média das últimas 3 assembleias",
    mensagem: acima
      ? "Boa chance de contemplação pelo histórico recente."
      : "Pode não ser suficiente para contemplação pelo histórico recente.",
  };
}

/**
 * Helper único de composição do lance.
 * Soma as modalidades ativas (próprio + FIPE + embutido).
 * O Lance FIPE respeita o limite de 60% do crédito da carta (min(informado, 60% do crédito)).
 * Percentual sobre o valor de referência (crédito + taxa adm).
 */
export type ComposicaoLance = {
  credito: number;
  valorTaxaAdministrativa: number;
  valorReferenciaLance: number;
  lanceProprioConsiderado: number;
  lanceFipeInformado: number;
  lanceFipeLimite: number;
  lanceFipeConsiderado: number;
  excedenteFipe: number;
  lanceFipeHouveLimitacao: boolean;
  lanceEmbutidoConsiderado: number;
  lanceEmbutidoPct: number;
  /** Soma usada APENAS para comparação com assembleias e alerta/score.
   *  Se FIPE ativo: fipe + próprio (sem embutido).
   *  Se FIPE inativo: próprio + embutido. */
  valorLanceComparacao: number;
  percentualLanceComparacao: number;
  /** Soma usada para parcela pós-contemplação (inclui embutido sempre que ativo). */
  valorLanceParcelaPos: number;
  percentualLanceParcelaPos: number;
  /** @deprecated use valorLanceComparacao / valorLanceParcelaPos conforme o caso. */
  lanceTotalOfertado: number;
  /** @deprecated use percentualLanceComparacao. */
  percentualLanceTotal: number;
  creditoRemanescenteFipe: number;
  /**
   * Crédito Líquido Liberado = crédito - lance embutido - lance FIPE considerado.
   * Não desconta lance próprio (lance próprio entra apenas na análise de contemplação).
   */
  creditoLiquidoLiberado: number;
  possuiLanceProprio: boolean;
  possuiLanceFipe: boolean;
  possuiLanceEmbutido: boolean;
};


export function calcularComposicaoLance(args: {
  credito: number | null | undefined;
  pct_adm: number | null | undefined;
  pct_lance_emb: number | null | undefined;
  possuiLanceProprio: boolean;
  valorLanceProprio?: number | null;
  possuiLanceFipe: boolean;
  valorLanceFipe?: number | null;
  possuiLanceEmbutido: boolean;
  /** Percentual de lance embutido informado pelo vendedor (1..30). Sobrescreve pct_lance_emb. */
  percentualLanceEmbutido?: number | null;
}): ComposicaoLance {
  const ref = valorReferenciaLance(args.credito, args.pct_adm);
  const credito = ref.credito;
  const valorTaxaAdministrativa = ref.taxaAdm;
  const valorReferenciaLanceV = ref.referencia;
  const lanceProprioConsiderado = args.possuiLanceProprio
    ? Math.max(0, Number(args.valorLanceProprio ?? 0) || 0)
    : 0;
  const fipeInfo = calcularLanceFipe(
    credito,
    args.possuiLanceFipe ? Number(args.valorLanceFipe ?? 0) || 0 : 0,
  );
  const pctEmbInformado = Number(args.percentualLanceEmbutido ?? 0);
  const embPct = limitarEmbutido(pctEmbInformado, args.pct_lance_emb);
  const possuiEmb = args.possuiLanceEmbutido && embPct > 0;
  const lanceEmbutidoConsiderado = possuiEmb ? (valorReferenciaLanceV * embPct) / 100 : 0;
  const fipeAtivo = args.possuiLanceFipe && fipeInfo.considerado > 0;
  // Lance para COMPARAÇÃO com assembleias (alerta verde/vermelho + score):
  // FIPE ativo  => fipe + próprio (sem embutido)
  // FIPE inativo => próprio + embutido
  const valorLanceComparacao = fipeAtivo
    ? lanceProprioConsiderado + fipeInfo.considerado
    : lanceProprioConsiderado + lanceEmbutidoConsiderado;
  const percentualLanceComparacao =
    valorReferenciaLanceV > 0 ? (valorLanceComparacao / valorReferenciaLanceV) * 100 : 0;
  // Lance considerado para PARCELA PÓS-CONTEMPLAÇÃO (inclui embutido se ativo).
  const valorLanceParcelaPos =
    lanceProprioConsiderado + fipeInfo.considerado + lanceEmbutidoConsiderado;
  const percentualLanceParcelaPos =
    valorReferenciaLanceV > 0 ? (valorLanceParcelaPos / valorReferenciaLanceV) * 100 : 0;
  const creditoRemanescenteFipe = credito - fipeInfo.considerado;
  const creditoLiquidoLiberado = credito - lanceEmbutidoConsiderado - fipeInfo.considerado;
  return {
    credito,
    valorTaxaAdministrativa,
    valorReferenciaLance: valorReferenciaLanceV,
    lanceProprioConsiderado,
    lanceFipeInformado: fipeInfo.lanceFipeInformado,
    lanceFipeLimite: fipeInfo.limite,
    lanceFipeConsiderado: fipeInfo.considerado,
    excedenteFipe: fipeInfo.excedente,
    lanceFipeHouveLimitacao: fipeInfo.houveLimitacao,
    lanceEmbutidoConsiderado,
    lanceEmbutidoPct: possuiEmb ? embPct : 0,
    valorLanceComparacao,
    percentualLanceComparacao,
    valorLanceParcelaPos,
    percentualLanceParcelaPos,
    lanceTotalOfertado: valorLanceParcelaPos,
    percentualLanceTotal: percentualLanceParcelaPos,
    creditoRemanescenteFipe,
    creditoLiquidoLiberado,
    possuiLanceProprio: args.possuiLanceProprio,
    possuiLanceFipe: fipeAtivo,
    possuiLanceEmbutido: possuiEmb,
  };
}

/**
 * Analisa o lance TOTAL ofertado vs a média das últimas 3 assembleias.
 * Reaproveita o shape de AnaliseLanceFipe; o campo `pctFipe` aqui representa
 * o percentual do lance TOTAL ofertado (sobre referência).
 */
export function analisarLanceTotal(
  percentualLanceTotal: number,
  ass: AssembleiaResumo | undefined,
  opts: { desejaEmbutido?: boolean } = {},
): AnaliseLanceFipe | null {
  if (!Number.isFinite(percentualLanceTotal) || percentualLanceTotal <= 0) return null;
  const alvo = modalidadeReferenciaProposta(!!opts.desejaEmbutido);
  const tipos = ass?.por_tp_lance ?? [];
  const elegiveis = tipos.filter((t) => t.pct_media_lance_contemp != null);
  const escolha = elegiveis.find((t) => classificarTipoLance(t.tp_lance) === alvo) ?? null;
  if (!escolha || escolha.pct_media_lance_contemp == null) {
    return {
      status: "sem_referencia",
      pctFipe: percentualLanceTotal,
      mediaAplicavel: null,
      tpLanceUsado: null,
      diferencaPP: null,
      titulo: semHistoricoMsg(alvo),
      mensagem: `Não há histórico de ${LABEL_TIPO_LANCE[alvo]} nas últimas 3 assembleias para comparar o lance total ofertado.`,
    };
  }
  const media = Number(escolha.pct_media_lance_contemp);
  const diff = percentualLanceTotal - media;
  const acima = percentualLanceTotal >= media;
  return {
    status: acima ? "acima_media" : "abaixo_media",
    pctFipe: percentualLanceTotal,
    mediaAplicavel: media,
    tpLanceUsado: escolha.tp_lance,
    diferencaPP: diff,
    titulo: acima
      ? "Lance total igual ou acima da média das últimas 3 assembleias"
      : "Lance total abaixo da média das últimas 3 assembleias",
    mensagem: acima
      ? "Boa chance de contemplação pelo histórico recente."
      : "Pode não ser suficiente para contemplação pelo histórico recente.",
  };
}

// ============================================================================
// Análise dos "últimos lances contemplados reais" das últimas 3 assembleias.
// Independente da Carta Contemplada: usa o grupo da carta nova e o lance livre
// informado pelo cliente, compara com cada lance contemplado real, por data.
// ============================================================================

export type StatusUltimoLance = "Atinge" | "Próximo" | "Abaixo";

export type LinhaUltimoLance = {
  dt_assemb: string;
  tp_lance: string;
  /** Percentual do lance contemplado naquela assembleia (menor % vencedor). */
  pct_contemplado: number | null;
  /** Valor estimado em R$ correspondente ao percentual contemplado, calculado
   *  sobre o valor_referencia_lance da carta nova (não vem do servidor). */
  vlr_contemplado_estimado: number | null;
  qt_contemp: number | null;
  qt_lances_ofertados: number | null;
  pct_cliente: number;
  vlr_cliente: number;
  diff_pp: number | null;
  status: StatusUltimoLance;
};

type UltimoLanceRaw = {
  dt_assemb?: string | null;
  dt_assembleia?: string | null;
  data_assembleia?: string | null;
  data?: string | null;
  tp_lance?: string | null;
  tipo_lance?: string | null;
  pct_lance?: number | string | null;
  percentual_lance?: number | string | null;
  percentual_lance_contemplado?: number | string | null;
  pct_lance_contemplado?: number | string | null;
  lance_percentual?: number | string | null;
  menor_pct?: number | string | null;
  pct_menor?: number | string | null;
  vl_lance_percentual?: number | string | null;
  percentual?: number | string | null;
  pct_menor_lance_contemp?: number | string | null;
  pct_media_lance_contemp?: number | string | null;
  pct_maior_lance_contemp?: number | string | null;
  vlr_contemplado?: number | string | null;
  valor_lance?: number | string | null;
  lance_valor?: number | string | null;
  valor_contemplado?: number | string | null;
  qt_contemp?: number | string | null;
  quantidade_contemplados?: number | string | null;
  qt_lances_ofertados?: number | string | null;
  lances_ofertados?: number | string | null;
};

export type AnaliseUltimosLances = {
  tipoLanceComparado: string;
  lanceLivreInformado: number;
  valorReferenciaLance: number;
  percentualLanceCliente: number;
  linhas: LinhaUltimoLance[];
  resumo: {
    atinge: number;
    proximo: number;
    abaixo: number;
    total: number;
    melhor: number | null; // menor % entre as 3 (mais fácil)
    pior: number | null;   // maior % entre as 3
    media: number | null;
  };
  origemDados: "detalhada" | "sem_detalhe" | "sem_referencia";
  mensagem: string;
  debug: {
    registrosDetalhadosEncontrados: number;
    registrosFiltradosPorTipo: number;
    registrosAposFiltroTipo: number;
    datasDistintasEncontradas: string[];
    datasUsadas: string[];
    percentuaisUsados: number[];
    origemDados: string;
  };
};

export type TipoLanceAlvo = {
  canonico: TipoLanceCanonico;
  label: string;
  /** Igualdade canônica — nunca "contém LIVRE". */
  match: (tp: unknown) => boolean;
};

const alvoDe = (canonico: TipoLanceCanonico): TipoLanceAlvo => ({
  canonico,
  label: LABEL_TIPO_LANCE[canonico],
  match: (tp: unknown) => classificarTipoLance(tp) === canonico,
});

/** Escolhe qual tp_lance comparar conforme a proposta da carta nova. */
export function selecionarTipoLanceAlvo(filtros: {
  deseja_lance_embutido?: "SIM" | "NAO";
  tipo_lance_alvo?: "LIVRE" | "LIVRE_SEM_EMBUTIDO" | "LIVRE_COM_EMBUTIDO" | "FIXO" | "FIDELIDADE";
}): TipoLanceAlvo {
  const t = filtros.tipo_lance_alvo;
  if (t === "FIXO") return alvoDe("FIXO");
  if (t === "FIDELIDADE") return alvoDe("FIDELIDADE");
  if (t === "LIVRE") return alvoDe("LIVRE");
  if (t === "LIVRE_SEM_EMBUTIDO") return alvoDe("LIVRE_SEM_EMBUTIDO");
  if (t === "LIVRE_COM_EMBUTIDO") return alvoDe("LIVRE_COM_EMBUTIDO");
  // default: pela composição do lance da proposta (nunca "LIVRE" puro)
  return alvoDe(modalidadeReferenciaProposta(filtros.deseja_lance_embutido === "SIM"));
}

const normalizeLanceText = (v: unknown) =>
  String(v ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .trim()
    .replace(/\s+/g, " ");

const toFiniteNumber = (v: unknown): number | null => {
  if (v == null || v === "") return null;
  const raw = String(v).trim();
  if (!/^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)%?$/.test(raw)) return null;
  const normalized = raw.endsWith("%") ? raw.slice(0, -1) : raw;
  const n = Number(normalized.replaceAll(",", "."));
  return Number.isFinite(n) ? n : null;
};

const getDataAssembleia = (r: UltimoLanceRaw) =>
  String(r.dt_assemb ?? r.dt_assembleia ?? r.data_assembleia ?? r.data ?? "").trim();

const formatDateKey = (raw: string) => {
  const s = String(raw ?? "").trim();
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const br = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (br) return `${br[3]}-${br[2]}-${br[1]}`;
  const d = new Date(s);
  return Number.isFinite(d.getTime()) ? d.toISOString().slice(0, 10) : "";
};

const getPctContemplado = (r: UltimoLanceRaw): number | null => {
  const candidatos = [
    r.pct_lance,
    r.percentual_lance,
    r.pct_lance_contemplado,
    r.percentual_lance_contemplado,
    r.lance_percentual,
    r.menor_pct,
    r.pct_menor,
    r.vl_lance_percentual,
    r.percentual,
    r.pct_menor_lance_contemp,
  ];
  for (const c of candidatos) {
    const n = toFiniteNumber(c);
    if (n != null) return n;
  }
  return null;
};

const getValorContemplado = (r: UltimoLanceRaw): number | null => {
  const candidatos = [r.valor_lance, r.lance_valor];
  for (const c of candidatos) {
    const n = toFiniteNumber(c);
    if (n != null) return n;
  }
  return null;
};

/**
 * Compara o lance livre informado pelo cliente contra cada um dos últimos
 * lances contemplados reais das últimas 3 assembleias do grupo (tipo escolhido
 * conforme a proposta). NÃO usa fallback de 50%, NÃO inventa dados.
 */
export function analisarUltimosLances(args: {
  ass: AssembleiaResumo | undefined;
  filtros: {
    deseja_lance_embutido?: "SIM" | "NAO";
    tipo_lance_alvo?: "LIVRE" | "LIVRE_SEM_EMBUTIDO" | "LIVRE_COM_EMBUTIDO" | "FIXO" | "FIDELIDADE";
  };
  lanceLivreInformado: number;
  valorReferenciaLance: number;
}): AnaliseUltimosLances {
  const { ass, filtros, lanceLivreInformado, valorReferenciaLance } = args;
  const alvo = selecionarTipoLanceAlvo(filtros);
  const pctCliente =
    valorReferenciaLance > 0 ? (lanceLivreInformado / valorReferenciaLance) * 100 : 0;

  const legacy = ass as unknown as Record<string, unknown> | undefined;
  const fontes = ["ultimas", "detalhes", "assembleias", "lances", "lances_contemplados", "ultimos_lances", "historico_detalhado", "resultado_ultimas_assembleias"]
    .flatMap(key => Array.isArray(legacy?.[key]) ? legacy[key] as UltimoLanceRaw[] : []);
  const registrosNormalizados = fontes
    .map((l) => ({
      raw: l,
      data: getDataAssembleia(l),
      dataKey: formatDateKey(getDataAssembleia(l)),
      tipo: String(l.tp_lance ?? l.tipo_lance ?? "").trim(),
      tipoNormalizado: normalizeLanceText(l.tp_lance ?? l.tipo_lance),
      pct: getPctContemplado(l),
      vlr: getValorContemplado(l),
    }))
    .filter((l) => l.dataKey && l.tipo);
  const filtradasPorTipo = registrosNormalizados
    .filter((l) => alvo.match(l.tipoNormalizado))
    .sort((a, b) => b.dataKey.localeCompare(a.dataKey));

  const porData = new Map<string, (typeof filtradasPorTipo)>();
  for (const l of filtradasPorTipo) {
    const arr = porData.get(l.dataKey) ?? [];
    arr.push(l);
    porData.set(l.dataKey, arr);
  }

  const datasDistintas = Array.from(porData.keys()).sort((a, b) => b.localeCompare(a));
  const ultimasDatas = datasDistintas.slice(0, 3);
  const escolherRegistroRepresentativo = (registrosDaData: (typeof filtradasPorTipo)): (typeof filtradasPorTipo)[number] => {
    return [...registrosDaData].sort((a, b) => {
      const ap = a.pct;
      const bp = b.pct;
      if (ap == null && bp == null) return 0;
      if (ap == null) return 1;
      if (bp == null) return -1;
      return ap - bp;
    })[0];
  };
  const filtradas = ultimasDatas
    .map((data) => porData.get(data))
    .filter((regs): regs is typeof filtradasPorTipo => !!regs?.length)
    .map(escolherRegistroRepresentativo);

  const baseResumo = { atinge: 0, proximo: 0, abaixo: 0, total: 0, melhor: null, pior: null, media: null } as AnaliseUltimosLances["resumo"];
  const baseDebug = {
    registrosDetalhadosEncontrados: fontes.length,
    registrosFiltradosPorTipo: filtradasPorTipo.length,
    registrosAposFiltroTipo: filtradasPorTipo.length,
    datasDistintasEncontradas: datasDistintas,
    datasUsadas: ultimasDatas,
    percentuaisUsados: filtradas.map((l) => l.pct).filter((n): n is number => n != null),
    origemDados: fontes.length ? "detalhada" : "sem_detalhe",
  };

  if (!fontes.length) {
    return {
      tipoLanceComparado: alvo.label,
      lanceLivreInformado,
      valorReferenciaLance,
      percentualLanceCliente: pctCliente,
      linhas: [],
      resumo: baseResumo,
      origemDados: "sem_detalhe",
      mensagem:
        "Não há histórico detalhado dos últimos lances contemplados para este grupo.",
      debug: baseDebug,
    };
  }
  if (filtradas.length === 0) {
    return {
      tipoLanceComparado: alvo.label,
      lanceLivreInformado,
      valorReferenciaLance,
      percentualLanceCliente: pctCliente,
      linhas: [],
      resumo: baseResumo,
      origemDados: "sem_referencia",
      mensagem: semHistoricoMsg(alvo.canonico),
      debug: { ...baseDebug, origemDados: "sem_referencia" },
    };
  }

  const linhas: LinhaUltimoLance[] = filtradas.map((l) => {
    const pct = l.pct;
    const vlrEstimado = pct != null
      ? (l.vlr ?? (valorReferenciaLance > 0 ? (pct / 100) * valorReferenciaLance : null))
      : l.vlr;
    const diff = pct != null ? pctCliente - pct : null;
    const status: StatusUltimoLance = diff == null ? "Abaixo" : diff >= 0 ? "Atinge" : diff >= -2 ? "Próximo" : "Abaixo";
    return {
      dt_assemb: l.dataKey,
      tp_lance: l.tipo,
      pct_contemplado: pct,
      vlr_contemplado_estimado: vlrEstimado,
      qt_contemp: Number(l.raw.qt_contemp ?? l.raw.quantidade_contemplados ?? 0) || null,
      qt_lances_ofertados: Number(l.raw.qt_lances_ofertados ?? l.raw.lances_ofertados ?? 0) || null,
      pct_cliente: pctCliente,
      vlr_cliente: lanceLivreInformado,
      diff_pp: diff,
      status,
    };
  });

  const atinge = linhas.filter((l) => l.status === "Atinge").length;
  const proximo = linhas.filter((l) => l.status === "Próximo").length;
  const abaixo = linhas.filter((l) => l.status === "Abaixo").length;
  const pcts = linhas.map((l) => l.pct_contemplado).filter((n): n is number => n != null);
  const melhor = pcts.length ? Math.min(...pcts) : null;
  const pior = pcts.length ? Math.max(...pcts) : null;
  const media = pcts.length ? pcts.reduce((a, b) => a + b, 0) / pcts.length : null;

  let mensagem: string;
  if (atinge === linhas.length) {
    mensagem = `Com o lance informado, o cliente atingiria todas as ${linhas.length} últimas referências históricas desse grupo.`;
  } else if (atinge > 0) {
    mensagem = `Com o lance informado, o cliente atingiria ${atinge} das últimas ${linhas.length} referências${proximo > 0 ? ` e ficaria próximo em ${proximo}` : ""}.`;
  } else if (proximo > 0) {
    mensagem = `O lance informado ficou próximo em ${proximo} das últimas ${linhas.length} referências, mas não as atingiu.`;
  } else {
    mensagem = "O lance informado está abaixo das últimas referências históricas desse grupo.";
  }

  return {
    tipoLanceComparado: alvo.label,
    lanceLivreInformado,
    valorReferenciaLance,
    percentualLanceCliente: pctCliente,
    linhas,
    resumo: { atinge, proximo, abaixo, total: linhas.length, melhor, pior, media },
    origemDados: "detalhada",
    mensagem,
    debug: { ...baseDebug, origemDados: "detalhada" },
  };
}


