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
