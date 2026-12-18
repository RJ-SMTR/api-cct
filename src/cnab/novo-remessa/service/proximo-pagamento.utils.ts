import { CicloPagamento, getCicloPagamento } from 'src/antifraud/ciclo-pagamento';
import { DescontoVigente, EfeitoDesconto, FormaDesconto, calcularDescontos, centavos } from './desconto-consorcio.utils';
import { GRUPO_PAGAMENTO_UNICO, GRUPOS_POR_CONTA, NOME_CONTA, PAGADOR_ID_POR_CONTA } from './dashboard-pagamentos.utils';

const FORMATO_DATA_BRASILIA = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Sao_Paulo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Today's date (`YYYY-MM-DD`) in Brasília. Payment cycles are counted in local days, not UTC days. */
export function hojeEmBrasilia(agora: Date = new Date()): string {
  const partes = Object.fromEntries(FORMATO_DATA_BRASILIA.formatToParts(agora).map((p) => [p.type, p.value]));
  return `${partes.year}-${partes.month}-${partes.day}`;
}

/** Payment cycle (Friday–Monday or Tuesday–Thursday) containing the `YYYY-MM-DD` day. */
export function cicloDoDia(dia: string): CicloPagamento {
  return getCicloPagamento(new Date(`${dia}T12:00:00.000Z`));
}

/** Adds `dias` (may be negative) to a `YYYY-MM-DD` date. */
export function somarDias(dia: string, dias: number): string {
  const data = new Date(`${dia}T12:00:00.000Z`);
  data.setUTCDate(data.getUTCDate() + dias);
  return data.toISOString().slice(0, 10);
}

/** The two cycles that may hold the next pending payment: the one before today's cycle and today's cycle. */
export function ciclosCandidatos(hoje: string): { anterior: CicloPagamento; atual: CicloPagamento } {
  const atual = cicloDoDia(hoje);
  return { anterior: cicloDoDia(somarDias(atual.dataInicio, -1)), atual };
}

/** What the OPAs of a cycle say about its payment. */
export interface SituacaoPagamentoCiclo {
  /** Most frequent `dataPagamento` of the cycle's Bilhetagem OPAs; null while there is none. */
  dataPagamento: string | null;
  /** Some Bilhetagem OPA of the cycle was already sent to the bank. */
  remetido: boolean;
}

/**
 * Chooses which payment to show by default. The previous cycle is still pending when its payment date is after
 * today, or is today and nothing was sent yet. Around holidays the previous cycle is paid inside the current one
 * (17–19/11/2026 was paid on 23/11), so "the cycle containing today" alone would hide it.
 */
export function escolherCiclo(hoje: string, situacaoAnterior: SituacaoPagamentoCiclo): 'anterior' | 'atual' {
  const { anterior } = ciclosCandidatos(hoje);
  const dataPagamento = situacaoAnterior.dataPagamento ?? anterior.dataPagamento;
  if (dataPagamento > hoje) return 'anterior';
  if (dataPagamento === hoje && !situacaoAnterior.remetido) return 'anterior';
  return 'atual';
}

/** Accounts shown in "Próximo pagamento", in display order. Rotativo has no fixed cycle and is left out. */
export const CONTAS_PROXIMO_PAGAMENTO = ['bilhetagem', 'cett'] as const;
export type ContaProximoPagamento = (typeof CONTAS_PROXIMO_PAGAMENTO)[number];

/** Sum of a cycle's orders for one account and group, as returned by the database driver. */
export interface LinhaValorCiclo {
  conta: ContaProximoPagamento;
  grupo: string;
  total: string | number | null;
  agrupado: string | number | null;
  ordens: string | number | null;
}

export interface LinhaPagador {
  id: number;
  nomeEmpresa: string;
  agencia: string | null;
  dvAgencia: string | null;
  conta: string | null;
  dvConta: string | null;
}

/** Discount of a consortium valid in the cycle (Pagamentos > Descontos). */
export interface DescontoConsorcioCiclo extends DescontoVigente {
  consorcio: string;
  descritivo: string;
}

/** Discount version taken in the preparation of the cycle's payments. */
export interface DescontoAplicadoCiclo extends DescontoConsorcioCiclo {
  /** R$. */
  valor: string | number;
}

/** Part of the cycle already prepared: its discounts no longer follow the records of Pagamentos > Descontos. */
export interface PreparadoCiclo {
  /** Gross amount of the prepared orders, by consortium. */
  valores: { grupo: string; preparado: string | number | null }[];
  aplicados: DescontoAplicadoCiclo[];
}

export interface DescontoGrupo {
  descontoId: number;
  descritivo: string;
  efeito: EfeitoDesconto;
  forma: FormaDesconto;
  quantia: number;
  /** R$ taken in the cycle; null when nothing is taken (no orders yet, or the consortium is out of the remessa). */
  valor: number | null;
}

export interface GrupoProximoPagamento {
  grupo: string;
  tipo: 'consorcio' | 'modal' | 'outro';
  total: number;
  agrupado: number;
  ordens: number;
  /** R$ withheld from the consortium. */
  retido: number;
  /** R$ out of the remessa that still leave the account as a separate bank debit (Intersul); already in `totalComDesconto`. */
  debitoAParte: number;
  /** The discounts reach the total, so the remessa leaves the consortium out. */
  foraDaRemessa: boolean;
  descontos: DescontoGrupo[];
  /** What the account needs for the group: `total` minus `retido`, or zero when out of the remessa. */
  totalComDesconto: number;
}

export interface ContaProximoPagamentoResposta {
  conta: ContaProximoPagamento;
  nome: string;
  agencia: string | null;
  numeroConta: string | null;
  /** CETT: gratuidade is only grouped on the remessa day, so the amount is a forecast. */
  previsao: boolean;
  /** Sum of the groups without discount. */
  total: number;
  agrupado: number;
  ordens: number;
  /** Sum of the groups' `retido`. */
  desconto: number;
  /** Sum of the groups' `debitoAParte`. */
  debitoAParte: number;
  /** What the account needs: sum of the groups' `totalComDesconto`. */
  totalComDesconto: number;
  grupos: GrupoProximoPagamento[];
}

const reais = (cents: number) => cents / 100;

const comDigito = (numero: string | null, digito: string | null) => (numero ? (digito ? `${numero}-${digito}` : numero) : null);

/**
 * Discounts of a consortium, in cents: what the preparation took from the prepared orders plus what the next one will take
 * from the others, with the same calculation.
 */
function descontosDoGrupo(total: number, preparado: number, aplicados: DescontoAplicadoCiclo[], vigentes: DescontoConsorcioCiclo[]) {
  const pendente = total - preparado;
  const jaAplicados = new Map<number, number>();
  aplicados.forEach((d) => jaAplicados.set(d.descontoId, (jaAplicados.get(d.descontoId) ?? 0) + centavos(d.valor)));
  const { excluido, pagamentos } = calcularDescontos([{ id: 0, bruto: reais(pendente) }], vigentes, jaAplicados);
  const previsto = pagamentos[0];
  const aplicadoDo = (efeito: EfeitoDesconto) => aplicados.filter((d) => d.efeito === efeito).reduce((s, d) => s + centavos(d.valor), 0);
  const retido = aplicadoDo('retido') + (previsto?.retido ?? 0);

  // One line per discount: a version taken in the preparation prevails over the current one.
  const linhas = new Map<number, DescontoGrupo>();
  const somar = ({ descontoId, descritivo, efeito, forma, quantia }: DescontoConsorcioCiclo, valor: number | null) => {
    const linha = linhas.get(descontoId) ?? { descontoId, descritivo, efeito, forma, quantia: Number(quantia), valor: null };
    linhas.set(descontoId, { ...linha, valor: valor === null ? linha.valor : (linha.valor ?? 0) + valor });
  };
  aplicados.forEach((d) => somar(d, centavos(d.valor)));
  // Once everything is prepared, the current records change nothing in the cycle.
  if (pendente > 0 || preparado === 0) vigentes.forEach((d) => somar(d, previsto?.descontos.find((p) => p.id === d.id)?.valor ?? null));

  // With part of the orders prepared, the rest counts by its gross amount when its discounts reach it: the account is never short.
  const foraDaRemessa = excluido && preparado === 0;
  return {
    foraDaRemessa,
    retido,
    debitoAParte: aplicadoDo('debito_a_parte') + (previsto?.debitoAParte ?? 0),
    necessario: foraDaRemessa ? 0 : total - retido,
    descontos: [...linhas.values()].map((l) => ({ ...l, valor: l.valor === null ? null : reais(l.valor) })),
  };
}

/**
 * Builds the response accounts from the per-group sums: every expected group appears (zero when it has no orders),
 * largest first; the account total is the sum of its rounded groups. Discounts apply only to the consórcios: `descontos` to the
 * orders still to prepare and `preparado` to the others.
 */
export function montarContas(linhas: LinhaValorCiclo[], pagadores: LinhaPagador[], descontos: DescontoConsorcioCiclo[] = [], preparado: PreparadoCiclo = { valores: [], aplicados: [] }): ContaProximoPagamentoResposta[] {
  return CONTAS_PROXIMO_PAGAMENTO.map((conta) => {
    const esperados = GRUPOS_POR_CONTA[conta].filter((g) => g.nome !== GRUPO_PAGAMENTO_UNICO);
    const daConta = linhas.filter((l) => l.conta === conta);
    const nomes = [...esperados.map((g) => g.nome), ...daConta.map((l) => l.grupo).filter((n) => !esperados.some((g) => g.nome === n))];
    const grupos = nomes
      .map((grupo, ordem) => {
        const doGrupo = daConta.filter((l) => l.grupo === grupo);
        const tipo = esperados.find((g) => g.nome === grupo)?.tipo ?? 'outro';
        return {
          ordem,
          grupo,
          tipo: tipo as GrupoProximoPagamento['tipo'],
          total: doGrupo.reduce((s, l) => s + centavos(l.total), 0),
          agrupado: doGrupo.reduce((s, l) => s + centavos(l.agrupado), 0),
          ordens: doGrupo.reduce((s, l) => s + Number(l.ordens ?? 0), 0),
        };
      })
      .sort((a, b) => b.total - a.total || a.ordem - b.ordem)
      .map((g) => {
        // Modais and gratuidade have no discount; the CETT account only holds gratuidade.
        const doGrupo = <T extends { consorcio: string }>(lista: T[]) => (conta === 'bilhetagem' && g.tipo === 'consorcio' ? lista.filter((d) => d.consorcio === g.grupo) : []);
        const valorPreparado = conta === 'bilhetagem' ? centavos(preparado.valores.find((v) => v.grupo === g.grupo)?.preparado) : 0;
        return { ...g, ...descontosDoGrupo(g.total, valorPreparado, doGrupo(preparado.aplicados), doGrupo(descontos)) };
      });
    const pagador = pagadores.find((p) => p.id === PAGADOR_ID_POR_CONTA[conta]);
    return {
      conta,
      nome: NOME_CONTA[conta],
      agencia: comDigito(pagador?.agencia ?? null, pagador?.dvAgencia ?? null),
      numeroConta: comDigito(pagador?.conta ?? null, pagador?.dvConta ?? null),
      previsao: conta === 'cett',
      total: reais(grupos.reduce((s, g) => s + g.total, 0)),
      agrupado: reais(grupos.reduce((s, g) => s + g.agrupado, 0)),
      ordens: grupos.reduce((s, g) => s + g.ordens, 0),
      desconto: reais(grupos.reduce((s, g) => s + g.retido, 0)),
      debitoAParte: reais(grupos.reduce((s, g) => s + g.debitoAParte, 0)),
      totalComDesconto: reais(grupos.reduce((s, g) => s + g.necessario, 0)),
      grupos: grupos.map(({ grupo, tipo, total, agrupado, ordens, retido, debitoAParte, foraDaRemessa, descontos: doGrupo, necessario }) => ({
        grupo,
        tipo,
        total: reais(total),
        agrupado: reais(agrupado),
        ordens,
        retido: reais(retido),
        debitoAParte: reais(debitoAParte),
        foraDaRemessa,
        descontos: doGrupo,
        totalComDesconto: reais(necessario),
      })),
    };
  });
}
