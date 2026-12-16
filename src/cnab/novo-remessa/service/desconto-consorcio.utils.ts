/** Integer cents, rounding half up from the decimal text (avoids binary rounding such as 1000.005 → 1000.00). */
export function centavos(valor: string | number | null | undefined): number {
  if (valor === null || valor === undefined || valor === '') return 0;
  const texto = typeof valor === 'number' ? valor.toFixed(6) : valor.trim();
  const negativo = texto.startsWith('-');
  const [inteiro, decimais = ''] = texto.replace(/^[-+]/, '').split('.');
  const casas = (decimais + '000').slice(0, 3);
  const absoluto = Number(inteiro || '0') * 100 + Number(casas.slice(0, 2)) + (Number(casas[2]) >= 5 ? 1 : 0);
  return negativo ? -absoluto : absoluto;
}

/**
 * `retido`: the consortium does not receive it. `debito_a_parte`: leaves the remessa but still leaves the account, as a
 * separate bank debit (Intersul's 5%, ADR 0024).
 */
export const EFEITOS_DESCONTO = ['retido', 'debito_a_parte'] as const;
export type EfeitoDesconto = (typeof EFEITOS_DESCONTO)[number];

export const FORMAS_DESCONTO = ['percentual', 'valor'] as const;
export type FormaDesconto = (typeof FORMAS_DESCONTO)[number];

/** Version of a discount valid in the cycle being paid. */
export interface DescontoVigente {
  /** Id of the version. */
  id: number;
  /** Id of the discount, the same in all its versions. */
  descontoId: number;
  efeito: EfeitoDesconto;
  forma: FormaDesconto;
  /** Percent (up to 2 decimals) or amount in R$. */
  quantia: string | number;
}

export interface PagamentoBruto {
  id: number;
  /** R$. */
  bruto: string | number;
}

/** All amounts in cents. */
export interface PagamentoComDesconto {
  id: number;
  bruto: number;
  /** Amount of the remessa: gross minus every discount. */
  liquido: number;
  retido: number;
  debitoAParte: number;
  descontos: { id: number; descontoId: number; valor: number }[];
}

export interface ResultadoDescontos {
  /** The discounts reach the gross amount: the consortium must stay out of the remessa. */
  excluido: boolean;
  bruto: number;
  desconto: number;
  pagamentos: PagamentoComDesconto[];
}

/** Percent of an amount in cents, half a cent up. Integer arithmetic: the percent has at most 2 decimals. */
const percentualDe = (total: number, percentual: string | number) => Math.round((total * centavos(percentual)) / 10000);

/**
 * Splits `valor` in proportion to the gross amounts. Rounds down, so no payment reaches zero, and leaves the remaining
 * cents on the largest payment.
 */
function ratear(valor: number, brutos: number[], total: number): number[] {
  const partes = brutos.map((bruto) => Math.floor((valor * bruto) / total));
  const maior = brutos.indexOf(Math.max(...brutos));
  partes[maior] += valor - partes.reduce((s, p) => s + p, 0);
  return partes;
}

/**
 * Discounts of one consortium's payments in a cycle. Each discount is computed on the total gross amount.
 * `jaAplicados`: `descontoId`s already taken from other payments of the cycle; an amount in R$ is taken once per cycle.
 */
export function calcularDescontos(pagamentos: PagamentoBruto[], vigentes: DescontoVigente[], jaAplicados: number[] = []): ResultadoDescontos {
  const brutos = pagamentos.map((p) => centavos(p.bruto));
  const bruto = brutos.reduce((s, b) => s + b, 0);
  if (bruto <= 0) {
    return { excluido: false, bruto, desconto: 0, pagamentos: pagamentos.map((p, i) => ({ id: p.id, bruto: brutos[i], liquido: brutos[i], retido: 0, debitoAParte: 0, descontos: [] })) };
  }

  const valores = vigentes.filter((d) => d.forma === 'percentual' || !jaAplicados.includes(d.descontoId)).map((d) => ({ ...d, valor: d.forma === 'percentual' ? percentualDe(bruto, d.quantia) : centavos(d.quantia) }));
  const desconto = valores.reduce((s, d) => s + d.valor, 0);
  if (desconto >= bruto) return { excluido: true, bruto, desconto, pagamentos: [] };

  const rateados = valores.map((d) => ({ ...d, partes: ratear(d.valor, brutos, bruto) }));
  return {
    excluido: false,
    bruto,
    desconto,
    pagamentos: pagamentos.map((p, i) => {
      const doEfeito = (efeito: EfeitoDesconto) => rateados.filter((d) => d.efeito === efeito).reduce((s, d) => s + d.partes[i], 0);
      const retido = doEfeito('retido');
      const debitoAParte = doEfeito('debito_a_parte');
      return {
        id: p.id,
        bruto: brutos[i],
        liquido: brutos[i] - retido - debitoAParte,
        retido,
        debitoAParte,
        descontos: rateados.filter((d) => d.partes[i] > 0).map((d) => ({ id: d.id, descontoId: d.descontoId, valor: d.partes[i] })),
      };
    }),
  };
}

/** Orders of one payment in one cycle. A payment may hold orders of more than one cycle. */
export interface ParcelaAgrupado {
  agrupadoId: number;
  consorcio: string;
  /** First day of the cycle. */
  cicloInicio: string;
  /** Sum of the orders, R$. */
  valor: string | number;
  /** Whole payment, all cycles, R$. */
  valorTotal: string | number;
}

export interface DescontosDoCiclo {
  vigentes: (DescontoVigente & { consorcio: string })[];
  /** `descontoId`s already taken in the cycle from other payments. */
  jaAplicados: number[];
}

export interface DescontosDoPreparo {
  /** R$ by payment; excluded consortiums are left out. */
  valores: Map<number, { lancamento: number; efetivado: number }>;
  /** What each version took from each payment, R$. */
  aplicados: { id: number; agrupadoId: number; cicloInicio: string; valor: number }[];
  excluidos: { consorcio: string; agrupados: number[]; motivo: string }[];
}

const emReais = (centavosInteiros: number) => centavosInteiros / 100;

/** Discounts of every payment of a preparation: one calculation per consortium and cycle, added up by payment. */
export function calcularDescontosDoPreparo(parcelas: ParcelaAgrupado[], ciclos: Map<string, DescontosDoCiclo>): DescontosDoPreparo {
  const resultado: DescontosDoPreparo = { valores: new Map(), aplicados: [], excluidos: [] };

  // Grouping is by person and each consortium is one person; if that changes, the amounts below would be wrong.
  const consorcioDo = new Map<number, string>();
  for (const { agrupadoId, consorcio } of parcelas) {
    if ((consorcioDo.get(agrupadoId) ?? consorcio) !== consorcio) throw new Error(`O agrupamento ${agrupadoId} tem ordens de mais de um consórcio.`);
    consorcioDo.set(agrupadoId, consorcio);
  }

  for (const consorcio of new Set(parcelas.map((p) => p.consorcio))) {
    const doConsorcio = parcelas.filter((p) => p.consorcio === consorcio);
    const calculos = [...new Set(doConsorcio.map((p) => p.cicloInicio))].map((cicloInicio) => {
      const ciclo = ciclos.get(cicloInicio);
      if (!ciclo) throw new Error(`Descontos do ciclo ${cicloInicio} não foram lidos.`);
      const pagamentos = doConsorcio.filter((p) => p.cicloInicio === cicloInicio).map((p) => ({ id: p.agrupadoId, bruto: p.valor }));
      const vigentes = ciclo.vigentes.filter((d) => d.consorcio === consorcio);
      return { cicloInicio, ...calcularDescontos(pagamentos, vigentes, ciclo.jaAplicados) };
    });

    const agrupados = [...new Set(doConsorcio.map((p) => p.agrupadoId))];
    const excedido = calculos.find((c) => c.excluido);
    if (excedido) {
      const motivo = `os descontos do ciclo de ${excedido.cicloInicio} (R$ ${emReais(excedido.desconto).toFixed(2)}) são maiores ou iguais ao valor (R$ ${emReais(excedido.bruto).toFixed(2)})`;
      resultado.excluidos.push({ consorcio, agrupados, motivo });
      continue;
    }

    for (const agrupadoId of agrupados) {
      const partes = calculos.flatMap((c) => c.pagamentos.filter((p) => p.id === agrupadoId).map((p) => ({ ...p, cicloInicio: c.cicloInicio })));
      const retido = partes.reduce((s, p) => s + p.retido, 0);
      const debitoAParte = partes.reduce((s, p) => s + p.debitoAParte, 0);
      const total = centavos(doConsorcio.find((p) => p.agrupadoId === agrupadoId)?.valorTotal);
      resultado.valores.set(agrupadoId, { lancamento: emReais(total - retido - debitoAParte), efetivado: emReais(total - retido) });
      resultado.aplicados.push(...partes.flatMap((p) => p.descontos.map((d) => ({ id: d.id, agrupadoId, cicloInicio: p.cicloInicio, valor: emReais(d.valor) }))));
    }
  }
  return resultado;
}
