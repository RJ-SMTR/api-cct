import { CicloPagamento, getCicloPagamento } from 'src/antifraud/ciclo-pagamento';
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

/** Latest discount row of a group valid for a cycle, as returned by the database driver. */
export interface LinhaDescontoGrupo {
  conta: ContaProximoPagamento;
  grupo: string;
  percentual: string | number;
  vigenteDesde: string;
  alteradoEm: string | Date | null;
  alteradoPor: string | null;
}

/** Discount applied to a group in the cycle (only when the valid percent is above zero). */
export interface DescontoGrupo {
  /** Percent of the group's total (0–100, up to 12 decimals). */
  percentual: number;
  /** Discount in R$, rounded to cents. */
  valor: number;
  /** First day of the cycle from which this percent applies. */
  vigenteDesde: string;
  alteradoEm: string | null;
  alteradoPor: string | null;
}

export interface GrupoProximoPagamento {
  grupo: string;
  tipo: 'consorcio' | 'modal' | 'outro';
  total: number;
  agrupado: number;
  ordens: number;
  desconto: DescontoGrupo | null;
  /** `total` minus the discount. */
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
  /** Sum of the groups' discounts. */
  desconto: number;
  /** What the account needs: sum of the groups' `totalComDesconto`. */
  totalComDesconto: number;
  grupos: GrupoProximoPagamento[];
}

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

const reais = (cents: number) => cents / 100;

/** Discount in cents of `percentual`% over `totalCentavos`, rounded to the nearest cent. */
export function descontoEmCentavos(totalCentavos: number, percentual: number): number {
  if (!(percentual > 0) || totalCentavos <= 0) return 0;
  return Math.min(totalCentavos, Math.round((totalCentavos * percentual) / 100));
}

/** Casas decimais gravadas em `desconto_grupo_pagamento.percentual`. */
export const CASAS_PERCENTUAL = 12;

/**
 * Percent that turns `total` into `valorFinal` (both in R$). Rounded to `CASAS_PERCENTUAL` decimals, which is enough
 * for `descontoEmCentavos` to give back exactly `total - valorFinal` cents on any realistic total.
 */
export function percentualDoValorFinal(total: number, valorFinal: number): number {
  const totalCentavos = centavos(total);
  const finalCentavos = centavos(valorFinal);
  if (totalCentavos <= 0) throw new Error('Grupo sem valor no ciclo: não há como calcular o desconto.');
  if (finalCentavos < 0 || finalCentavos > totalCentavos) throw new Error('O valor final deve ficar entre zero e o valor do grupo.');
  return Number((((totalCentavos - finalCentavos) * 100) / totalCentavos).toFixed(CASAS_PERCENTUAL));
}

const textoData = (valor: string | Date | null) => (valor === null ? null : valor instanceof Date ? valor.toISOString() : String(valor));

const comDigito = (numero: string | null, digito: string | null) => (numero ? (digito ? `${numero}-${digito}` : numero) : null);

/**
 * Builds the response accounts from the per-group sums: every expected group appears (zero when it has no orders),
 * largest first; the account total is the sum of its rounded groups.
 */
export function montarContas(linhas: LinhaValorCiclo[], pagadores: LinhaPagador[], descontos: LinhaDescontoGrupo[] = []): ContaProximoPagamentoResposta[] {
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
        const linhaDesconto = descontos.find((d) => d.conta === conta && d.grupo === g.grupo);
        const percentual = Number(linhaDesconto?.percentual ?? 0);
        const desconto = descontoEmCentavos(g.total, percentual);
        return { ...g, linhaDesconto: percentual > 0 ? linhaDesconto : undefined, percentual, desconto };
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
      desconto: reais(grupos.reduce((s, g) => s + g.desconto, 0)),
      totalComDesconto: reais(grupos.reduce((s, g) => s + g.total - g.desconto, 0)),
      grupos: grupos.map(({ grupo, tipo, total, agrupado, ordens, linhaDesconto, percentual, desconto }) => ({
        grupo,
        tipo,
        total: reais(total),
        agrupado: reais(agrupado),
        ordens,
        desconto: linhaDesconto
          ? {
              percentual,
              valor: reais(desconto),
              vigenteDesde: String(linhaDesconto.vigenteDesde),
              alteradoEm: textoData(linhaDesconto.alteradoEm),
              alteradoPor: linhaDesconto.alteradoPor,
            }
          : null,
        totalComDesconto: reais(total - desconto),
      })),
    };
  });
}
