import { centavos } from './proximo-pagamento.utils';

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
