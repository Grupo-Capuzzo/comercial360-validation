// Nomes oficiais de tabela e coluna do Supabase servopa-integrations.

export const SERVOPA_TABLES = {
  disponivel_para_vender: "disponivel_para_vender",
  resultado_ultimas_assembleias: "resultado_ultimas_assembleias",
  bd_producao: "bd_producao",
} as const;

// Mapeamento label visual <- coluna
export const LABELS_DISPONIVEL: Record<string, string> = {
  grupo: "Grupo",
  categ: "Categoria da Carta",
  prz_grp: "Prazo Original do Grupo",
  ass: "Assembleia Atual",
  prz_vda: "Prazo Restante",
  prox_ass: "Próxima Assembleia",
  venc: "Dia de Vencimento",
  pct_adm: "Taxa Administrativa",
  pct_fun_res: "Fundo de Reserva",
  flex: "Possui Flex / Parcela Reduzida",
  vlr_bem: "Valor do Crédito",
  pct_mensal: "Percentual Mensal",
  vlr_parcela: "Parcela Inicial sem Seguro",
  vlr_seguro: "Valor do Seguro",
  vlr_parc_seg: "Parcela com Seguro",
  seguro: "Regra do Seguro",
  segmento: "Segmento",
  qt_consorc: "Quantidade de Consorciados",
  qt_vagas: "Quantidade de Vagas",
  pct_flex_red: "Percentual de Redução/Flex",
  pct_sld_flex: "Percentual de Saldo Flex",
  pct_lance_emb: "Percentual de Lance Embutido",
  permite_furo: "Permite Furo",
  indice_correcao: "Índice de Correção",
  periodo_correcao: "Período de Correção",
  dt_ult_reaj: "Data do Último Reajuste",
  dt_snapshot: "Data do Snapshot",
};

export type GrupoDisponivel = {
  origemCarta?: "MANUAL_TEMPORARIA";
  campanha?: string;
  fonte?: string;
  descricao_bem?: string;
  parcelasInformadas?: Record<string, number | null>;
  id: string | number;
  dt_geracao: string | null;
  grupo: string;
  categ: string | null;
  prz_grp: number | null;
  ass: number | null;
  prz_vda: number | null;
  prox_ass: string | null;
  venc: number | null;
  pct_adm: number | null;
  pct_fun_res: number | null; // alias de pctfun_res
  flex: string | null;
  vlr_bem: number | null;
  pct_mensal: number | null;
  vlr_parcela: number | null;
  vlr_seguro: number | null;
  vlr_parc_seg: number | null;
  seguro: string | null;
  segmento: string;
  qt_consorc: number | null;
  qt_vagas: number | null;
  pct_flex_red: number | null; // alias de pct_flexred
  pct_sld_flex: number | null;
  pct_lance_emb: number | null;
  permite_furo: string | null;
  indice_correcao: string | null;
  periodo_correcao: string | null;
  dt_ult_reaj: string | null;
  dt_snapshot: string | null;
};

export type AssembleiaLinha = {
  id?: string | number;
  dt_geracao?: string | null;
  grupo: string;
  ass?: number | null;
  segmento: string;
  dt_assemb: string;
  tp_lance: string;
  qt_contemp: number | null;
  pct_menor_lance_contemp: number | null;
  pct_media_lance_contemp: number | null;
  pct_maior_lance_contemp: number | null;
  qt_lances_ofertados: number | null;
  vlr_contemplado: number | null;
};

export type AssembleiaResumo = {
  grupo: string;
  segmento: string;
  datas_consideradas: string[];
  por_tp_lance: Array<{
    tp_lance: string;
    qt_contemp: number;
    qt_lances_ofertados: number;
    pct_menor_lance_contemp: number | null;
    pct_media_lance_contemp: number | null;
    pct_maior_lance_contemp: number | null;
    vlr_contemplado: number;
    taxa_contemplacao: number;
  }>;
  /** Lista detalhada das últimas 3 assembleias (linha a linha) — retornada pela
   *  edge function `servopa-proxy`. Permite análise de "últimos lances
   *  contemplados reais" por data + tipo de lance. Pode vir ausente em
   *  respostas legadas — sempre tratar como opcional. */
  ultimas?: AssembleiaLinha[];
  totais: {
    qt_contemp: number;
    qt_lances_ofertados: number;
    vlr_contemplado: number;
    taxa_contemplacao: number;
    pct_media_lance_contemp: number | null;
  };
};

export type ProducaoLinha = {
  nr_contrato: string | number | null;
  dt_venda: string | null;
  dt_entrada: string | null;
  dt_ultimo_pagamento: string | null;
  dt_contemplacao: string | null;
  dt_cancelamento: string | null;
  dt_alienacao: string | null;
  vl_credito: number | null;
  vl_parcela: number | null;
  vl_credito_contemplado: number | null;
  vl_seguro: number | null;
  tx_adm: number | null;
  tx_funres: number | null;
  tx_flex: number | null;
  nr_grupo: string | null;
  qt_prazo: number | null;
  qt_parcelas_pagas: number | null;
  qt_parcelas_antecipadas: number | null;
  qt_parcelas_emitidas: number | null;
  tp_pessoa: string | null;
  nr_cota: string | null;
  ds_situacao: string | null;
  ds_meio_pagamento: string | null;
  ds_segmento: string | null;
  ds_produto: string | null;
  st_contemplado: string | null;
  st_alienado: string | null;
  st_seguro: string | null;
  st_flex: string | null;
  nm_uf_consorciado: string | null;
  nm_vendedor: string | null;
  nm_parceiro_comercial: string | null;
  ds_origem_da_venda: string | null;
  nm_consorciado: string | null;
  gp_fidelidade?: boolean | string | null;
};


