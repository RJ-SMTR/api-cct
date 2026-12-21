import { CicloPagamento } from 'src/antifraud/ciclo-pagamento';
import { cicloDoDia, somarDias } from '../novo-remessa/service/proximo-pagamento.utils';

/** How many earlier cycles feed the carried-over difference (ADR 0026, adjustment S-2). */
export const LIMITE_CICLOS_ANTERIORES = 8;

/**
 * Cycle the automatic job prepares on `hoje` (`YYYY-MM-DD`, Brasília): the one that has already ended
 * (`dataFim <= hoje`) and is not paid yet (`dataPagamento >= hoje`). At most one cycle matches; null when none does.
 */
export function cicloParaPreparoAutomatico(hoje: string): CicloPagamento | null {
  const atual = cicloDoDia(hoje);
  const anterior = cicloDoDia(somarDias(atual.dataInicio, -1));
  return [atual, anterior].find((ciclo) => ciclo.dataFim <= hoje && ciclo.dataPagamento >= hoje) ?? null;
}

/** The `limite` cycles before `ciclo`, newest first. */
export function ciclosAnteriores(ciclo: CicloPagamento, limite = LIMITE_CICLOS_ANTERIORES): CicloPagamento[] {
  const anteriores: CicloPagamento[] = [];
  let seguinte = ciclo;
  while (anteriores.length < limite) {
    seguinte = cicloDoDia(somarDias(seguinte.dataInicio, -1));
    anteriores.push(seguinte);
  }
  return anteriores;
}

/** One `ordem_pagamento_guardador` row as the repository reads it (`valor` = `valorRepasseGuardador`). */
export interface LinhaGuardador {
  userId: number;
  dataOrdem: string;
  valor: number | string;
}

const ESCALA = 100_000; // numeric(13,5)
const CENTAVO = ESCALA / 100;

/** Exact decimal (up to 5 places) as an integer number of 1e-5 units. */
function emUnidades(valor: number | string): number {
  const [inteiro, fracao = ''] = (typeof valor === 'number' ? valor.toFixed(5) : valor.trim()).split('.');
  const negativo = inteiro.startsWith('-');
  const unidades = Math.abs(Number(inteiro)) * ESCALA + Number(fracao.padEnd(5, '0').slice(0, 5));
  return negativo ? -unidades : unidades;
}

/**
 * Rotativo amount of a cycle, in cents (ARR-07). Guardador payments are grouped per day and each group is paid
 * as `ROUND(SUM(valorRepasseGuardador), 2)`, so rounding happens per guardador and day (half up) and only then adds up.
 */
export function valorRotativoCentavos(linhas: LinhaGuardador[]): number {
  return rotativoPorDia(linhas).reduce((soma, dia) => soma + dia.centavos, 0);
}

/** One day of the Rotativo amount: how many guardadores were paid and the sum of their rounded amounts, in cents. */
export interface RotativoDia {
  data: string;
  guardadores: number;
  centavos: number;
}

/** The Rotativo amount split per order day, rounded as `valorRotativoCentavos`; the days add up to that total. */
export function rotativoPorDia(linhas: LinhaGuardador[]): RotativoDia[] {
  const porGuardadorEDia = new Map<string, { data: string; unidades: number }>();
  for (const linha of linhas) {
    const chave = `${linha.userId}|${linha.dataOrdem}`;
    const atual = porGuardadorEDia.get(chave) ?? { data: linha.dataOrdem, unidades: 0 };
    porGuardadorEDia.set(chave, { data: atual.data, unidades: atual.unidades + emUnidades(linha.valor) });
  }
  const dias = new Map<string, RotativoDia>();
  for (const { data, unidades } of porGuardadorEDia.values()) {
    const dia = dias.get(data) ?? { data, guardadores: 0, centavos: 0 };
    dias.set(data, { data, guardadores: dia.guardadores + 1, centavos: dia.centavos + Math.floor((unidades + CENTAVO / 2) / CENTAVO) });
  }
  return [...dias.values()].sort((a, b) => a.data.localeCompare(b.data));
}

/** Amounts of one account in one cycle, in cents. `jaTransferido` counts parcels in enviando/enviado/efetivado. */
export interface ValoresCiclo {
  cicloInicio: string;
  necessario: number;
  jaTransferido: number;
}

export interface Parcela {
  cicloInicioOrigem: string;
  centavos: number;
}

export interface ContaCalculada {
  necessario: number;
  jaTransferido: number;
  /** Positive differences of earlier, already paid cycles (ARR-50), newest first. */
  pendencia: { cicloInicio: string; centavos: number }[];
  pendenciaTotal: number;
  aTransferir: number;
  /** Shown only; never offsets anything (ARR-46). */
  excedente: number;
  /** One per origin cycle; they add up to `aTransferir` (ARR-51). */
  parcelas: Parcela[];
}

/**
 * What one account must receive (ARR-09): the cycle's own shortfall plus the shortfalls carried from earlier cycles.
 * `anteriores` must already be the eligible earlier cycles (payment date before today, from the first cycle with a
 * transfer, at most `LIMITE_CICLOS_ANTERIORES`).
 */
export function calcularConta(args: { ciclo: ValoresCiclo; anteriores: ValoresCiclo[] }): ContaCalculada {
  const { ciclo, anteriores } = args;
  const faltaDoCiclo = Math.max(0, ciclo.necessario - ciclo.jaTransferido);
  const pendencia = anteriores
    .map((anterior) => ({ cicloInicio: anterior.cicloInicio, centavos: Math.max(0, anterior.necessario - anterior.jaTransferido) }))
    .filter((p) => p.centavos > 0);
  const pendenciaTotal = pendencia.reduce((soma, p) => soma + p.centavos, 0);
  const parcelas: Parcela[] = [
    { cicloInicioOrigem: ciclo.cicloInicio, centavos: faltaDoCiclo },
    ...pendencia.map((p) => ({ cicloInicioOrigem: p.cicloInicio, centavos: p.centavos })),
  ].filter((p) => p.centavos > 0);
  return {
    necessario: ciclo.necessario,
    jaTransferido: ciclo.jaTransferido,
    pendencia,
    pendenciaTotal,
    aTransferir: faltaDoCiclo + pendenciaTotal,
    excedente: Math.max(0, ciclo.jaTransferido - ciclo.necessario),
    parcelas,
  };
}

export const CONTAS_TRANSFERENCIA = ['bilhetagem', 'rotativo'] as const;
export type ContaTransferencia = (typeof CONTAS_TRANSFERENCIA)[number];

export interface DiferencaAprovacao {
  conta: ContaTransferencia;
  preparado: number;
  recalculado: number;
}

/** Accounts whose amount to transfer changed between preparation and approval (ARR-29). A missing account is 0. */
export function diferencasDeAprovacao(
  preparado: { conta: ContaTransferencia; centavos: number }[],
  recalculado: { conta: ContaTransferencia; centavos: number }[],
): DiferencaAprovacao[] {
  const valor = (lista: { conta: ContaTransferencia; centavos: number }[], conta: ContaTransferencia) =>
    lista.find((item) => item.conta === conta)?.centavos ?? 0;
  return CONTAS_TRANSFERENCIA.map((conta) => ({ conta, preparado: valor(preparado, conta), recalculado: valor(recalculado, conta) })).filter(
    (d) => d.preparado !== d.recalculado,
  );
}

/** The Arrecadação payer is created with account `000000000000` until the real bank data arrives (ARR-19, ARR-32). */
/** The Arrecadação payer as the transfer needs it: the account and the CPF/CNPJ that go into the CNAB header. */
export interface CadastroArrecadacao {
  conta: string | null;
  cpfCnpj: string | null;
}

/**
 * Why the Arrecadação account cannot be used yet, or null when it can (ARR-19, ARR-32). The CNAB header carries
 * the account and the CPF/CNPJ, so an empty or all-zero value in either blocks preparing and approving.
 */
export function pendenciaCadastroArrecadacao(pagador: CadastroArrecadacao | null | undefined): string | null {
  if (!pagador || isContaPlaceholder(pagador.conta)) {
    return 'A conta Arrecadação ainda não tem os dados bancários cadastrados.';
  }
  if (isContaPlaceholder(pagador.cpfCnpj)) {
    return 'A conta Arrecadação ainda não tem o CPF/CNPJ cadastrado.';
  }
  return null;
}

export function isContaPlaceholder(conta: string | null | undefined): boolean {
  return !conta || conta.trim() === '' || /^0+$/.test(conta.trim());
}
