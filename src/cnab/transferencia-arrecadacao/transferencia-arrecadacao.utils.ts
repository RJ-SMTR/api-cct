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
  const porGuardadorEDia = new Map<string, number>();
  for (const linha of linhas) {
    const chave = `${linha.userId}|${linha.dataOrdem}`;
    porGuardadorEDia.set(chave, (porGuardadorEDia.get(chave) ?? 0) + emUnidades(linha.valor));
  }
  let total = 0;
  for (const unidades of porGuardadorEDia.values()) {
    total += Math.floor((unidades + CENTAVO / 2) / CENTAVO);
  }
  return total;
}
