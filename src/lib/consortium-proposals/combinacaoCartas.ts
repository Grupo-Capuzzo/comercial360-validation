// Helper único de combinação de cartas (Gerador de Propostas / Melhores Grupos /
// Quitação de Financiamento). Apenas busca e ordenação — não altera cálculos
// financeiros, score individual, filtros ou regras de lance.

export type CandidataCarta<T = unknown> = {
  /** Identificador único da carta (mesma carta nunca repete numa combinação). */
  key: string;
  credito: number;
  parcela: number;
  score?: number;
  /** Custo total estimado (opcional). */
  custoTotal?: number;
  prazo?: number;
  item: T;
};

export type CombinacaoCartas<T = unknown> = {
  key: string;
  cartas: CandidataCarta<T>[];
  creditoTotal: number;
  parcelaTotal: number;
  custoTotal: number;
  scoreMedio: number;
  prazoMedio: number;
  diferenca: number;
  diferencaAbs: number;
  diferencaPct: number;
  dentroMargem: boolean;
};

export const MAX_CANDIDATAS_PARES = 40;
export const MAX_CANDIDATAS_TRIOS = 30;
export const MAX_CANDIDATAS_QUARTETOS = 20;
export const MAX_CANDIDATAS_QUINETOS = 15;
export const MAX_COMBINACOES = 30;

/** Máximo de cartas que uma combinação pode ter (Gerador de Propostas / Melhores Grupos). */
export const MAX_CARTAS_COMBINACAO = 5;

/** Pool máximo de candidatas por tamanho de combinação (evita explosão combinatória). */
const LIMITE_CANDIDATAS_POR_K: Record<number, number> = {
  2: MAX_CANDIDATAS_PARES,
  3: MAX_CANDIDATAS_TRIOS,
  4: MAX_CANDIDATAS_QUARTETOS,
  5: MAX_CANDIDATAS_QUINETOS,
};

export function limiteCandidatasPara(k: number) {
  return LIMITE_CANDIDATAS_POR_K[k] ?? MAX_CANDIDATAS_QUINETOS;
}

/** Quantidade máxima de cartas da combinação: inteiro entre 2 e MAX_CARTAS_COMBINACAO. */
export function normalizarMaxCartas(v: unknown): number {
  const n = Math.trunc(Number(v));
  if (!Number.isFinite(n)) return 2;
  return Math.min(MAX_CARTAS_COMBINACAO, Math.max(2, n));
}

const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

export function calcularDiferencaCredito(credito: number, desejado: number) {
  const diferenca = num(credito) - num(desejado);
  return {
    diferenca,
    diferencaAbs: Math.abs(diferenca),
    diferencaPct: desejado > 0 ? (diferenca / desejado) * 100 : 0,
  };
}

/** Ordena por proximidade (abs) ao crédito desejado; desempate: menor parcela. */
export function encontrarCartasProximas<T>(cands: CandidataCarta<T>[], desejado: number, limite = 10): CandidataCarta<T>[] {
  return [...cands]
    .filter((c) => c.credito > 0)
    .sort((a, b) => Math.abs(a.credito - desejado) - Math.abs(b.credito - desejado) || a.parcela - b.parcela)
    .slice(0, limite);
}

/** Melhores abaixo e acima do crédito desejado (pelo menos uma de cada, se existirem). */
export function cartasAbaixoAcima<T>(cands: CandidataCarta<T>[], desejado: number, porLado = 2) {
  const prox = encontrarCartasProximas(cands, desejado, cands.length);
  return {
    abaixo: prox.filter((c) => c.credito <= desejado).slice(0, porLado),
    acima: prox.filter((c) => c.credito > desejado).slice(0, porLado),
  };
}

/** Remove duplicadas e cartas que sozinhas já passam do teto da combinação. */
function prepararCandidatas<T>(cands: CandidataCarta<T>[], desejado: number, margemPct: number): CandidataCarta<T>[] {
  const teto = desejado * (1 + Math.max(0, margemPct) / 100);
  const porKey = new Map<string, CandidataCarta<T>>();
  for (const c of cands) {
    if (!(c.credito > 0) || c.credito >= teto) continue;
    const atual = porKey.get(c.key);
    if (!atual || c.parcela < atual.parcela) porKey.set(c.key, c);
  }
  return Array.from(porKey.values());
}

/**
 * Candidatas para combinações de 3+ cartas: limita às mais próximas do crédito
 * médio por carta. Pares usam busca complementar própria para não perder somas
 * como R$ 1 milhão + R$ 500 mil quando há muitas cartas de R$ 750 mil.
 */
export function filtrarCandidatas<T>(cands: CandidataCarta<T>[], desejado: number, k: number, margemPct: number): CandidataCarta<T>[] {
  const alvo = desejado / k;
  const limite = limiteCandidatasPara(k);
  return prepararCandidatas(cands, desejado, margemPct)
    .sort((a, b) => Math.abs(a.credito - alvo) - Math.abs(b.credito - alvo) || a.parcela - b.parcela)
    .slice(0, limite);
}

function montar<T>(cartas: CandidataCarta<T>[], desejado: number, margemPct: number): CombinacaoCartas<T> {
  const creditoTotal = cartas.reduce((s, c) => s + num(c.credito), 0);
  const parcelaTotal = cartas.reduce((s, c) => s + num(c.parcela), 0);
  const custoTotal = cartas.reduce((s, c) => s + num(c.custoTotal ?? c.parcela * num(c.prazo)), 0);
  const scoreMedio = cartas.reduce((s, c) => s + num(c.score), 0) / cartas.length;
  const prazoMedio = cartas.reduce((s, c) => s + num(c.prazo), 0) / cartas.length;
  const d = calcularDiferencaCredito(creditoTotal, desejado);
  return {
    key: cartas.map((c) => c.key).sort().join("|"),
    cartas,
    creditoTotal,
    parcelaTotal,
    custoTotal,
    scoreMedio,
    prazoMedio,
    ...d,
    dentroMargem: d.diferencaAbs <= (desejado * Math.max(0, margemPct)) / 100,
  };
}

/**
 * Combinações de exatamente N cartas, sem repetir a mesma carta (key única).
 * O pool é limitado por tamanho para evitar explosão combinatória.
 */
export function gerarCombinacoesN<T>(
  cands: CandidataCarta<T>[],
  desejado: number,
  margemPct: number,
  n: number,
): CombinacaoCartas<T>[] {
  const k = Math.max(2, Math.trunc(n) || 2);
  const pool = cands.slice(0, limiteCandidatasPara(k));
  const out: CombinacaoCartas<T>[] = [];
  if (pool.length < k) return out;
  const atual: CandidataCarta<T>[] = [];
  const usadas = new Set<string>();
  const dfs = (inicio: number) => {
    if (atual.length === k) {
      out.push(montar([...atual], desejado, margemPct));
      return;
    }
    const faltam = k - atual.length;
    for (let i = inicio; i <= pool.length - faltam; i++) {
      const c = pool[i];
      if (usadas.has(c.key)) continue;
      atual.push(c);
      usadas.add(c.key);
      dfs(i + 1);
      atual.pop();
      usadas.delete(c.key);
    }
  };
  dfs(0);
  return out;
}

/**
 * Pares por crédito complementar. Para cada valor de carta, procura os valores
 * mais próximos de (desejado - crédito), sem depender de um pool concentrado
 * em torno da metade do crédito desejado.
 */
export function gerarCombinacoes2<T>(cands: CandidataCarta<T>[], desejado: number, margemPct: number): CombinacaoCartas<T>[] {
  const pool = prepararCandidatas(cands, desejado, margemPct);
  const porCredito = new Map<number, CandidataCarta<T>[]>();
  for (const c of pool) porCredito.set(c.credito, [...(porCredito.get(c.credito) ?? []), c]);
  // Para um mesmo par de créditos, as menores parcelas lideram o desempate.
  // Trinta por valor bastam para compor o ranking final de trinta combinações.
  for (const [credito, itens] of porCredito) {
    porCredito.set(credito, itens.sort((a, b) =>
      a.parcela - b.parcela ||
      num(a.custoTotal ?? a.parcela * num(a.prazo)) - num(b.custoTotal ?? b.parcela * num(b.prazo)) ||
      num(b.score) - num(a.score) ||
      num(a.prazo) - num(b.prazo),
    ).slice(0, MAX_COMBINACOES));
  }
  const creditos = Array.from(porCredito.keys()).sort((a, b) => a - b);
  const out: CombinacaoCartas<T>[] = [];
  for (const creditoA of creditos) {
    const complemento = desejado - creditoA;
    let pos = 0;
    let fim = creditos.length;
    while (pos < fim) {
      const meio = (pos + fim) >> 1;
      if (creditos[meio] < complemento) pos = meio + 1;
      else fim = meio;
    }
    // O complemento mais próximo está na posição de inserção ou imediatamente antes.
    for (let j = Math.max(0, pos - 1); j <= Math.min(creditos.length - 1, pos); j++) {
      const creditoB = creditos[j];
      if (creditoB < creditoA) continue;
      const as = porCredito.get(creditoA) ?? [];
      const bs = porCredito.get(creditoB) ?? [];
      for (let ia = 0; ia < as.length; ia++) {
        for (let ib = 0; ib < bs.length; ib++) {
          if (creditoA === creditoB && ia >= ib) continue;
          const a = as[ia];
          const b = bs[ib];
          if (a.key === b.key) continue;
          out.push(montar([a, b], desejado, margemPct));
        }
      }
    }
  }
  return ordenarCombinacoes(out);
}

export function gerarCombinacoes3<T>(cands: CandidataCarta<T>[], desejado: number, margemPct: number): CombinacaoCartas<T>[] {
  return gerarCombinacoesN(cands, desejado, margemPct, 3);
}

/** Ranking: diferença abs → parcela total → custo total → score médio (desc) → prazo médio. Remove duplicadas. */
export function ordenarCombinacoes<T>(combos: CombinacaoCartas<T>[], limite = MAX_COMBINACOES): CombinacaoCartas<T>[] {
  const vistos = new Set<string>();
  return [...combos]
    .sort(
      (a, b) =>
        a.diferencaAbs - b.diferencaAbs ||
        a.parcelaTotal - b.parcelaTotal ||
        a.custoTotal - b.custoTotal ||
        b.scoreMedio - a.scoreMedio ||
        a.prazoMedio - b.prazoMedio,
    )
    .filter((c) => (vistos.has(c.key) ? false : (vistos.add(c.key), true)))
    .slice(0, limite);
}

export type ResultadoCombinacao<T> = {
  combinacoes: CombinacaoCartas<T>[];
  algumaDentroMargem: boolean;
};

/** Pipeline completo: candidatas → combinações de 2 até maxCartas → ranking. */
export function sugerirCombinacoes<T>(
  cands: CandidataCarta<T>[],
  desejado: number,
  opts: { maxCartas: number; margemPct: number; limite?: number },
): ResultadoCombinacao<T> {
  if (!(desejado > 0)) return { combinacoes: [], algumaDentroMargem: false };
  const maxCartas = normalizarMaxCartas(opts.maxCartas);
  let todas: CombinacaoCartas<T>[] = [];
  for (let k = 2; k <= maxCartas; k++) {
    if (k === 2) {
      todas = todas.concat(gerarCombinacoes2(cands, desejado, opts.margemPct));
      continue;
    }
    const pool = filtrarCandidatas(cands, desejado, k, opts.margemPct);
    if (pool.length < k) continue;
    todas = todas.concat(gerarCombinacoesN(pool, desejado, opts.margemPct, k));
  }
  const combinacoes = ordenarCombinacoes(todas, opts.limite ?? MAX_COMBINACOES);
  return { combinacoes, algumaDentroMargem: combinacoes.some((c) => c.dentroMargem) };
}

