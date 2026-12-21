import { BigqueryOrdemPagamentoDTO } from '../dtos/bigquery-ordem-pagamento.dto';

/** Nome do consórcio gravado em `ordem_pagamento.nomeConsorcio` para as ordens vindas de `ordem_pagamento_entidade_dia`. */
export const NOME_CONSORCIO_JAE = 'JAE';

/** Linha da tabela `ordem_pagamento_entidade_dia` do BigQuery, já com os nomes usados pela aplicação. */
export interface BigqueryOrdemEntidadeDia {
  /** `data_ordem` (YYYY-MM-DD) */
  dataOrdem: string;
  /** `id_ordem_pagamento_entidade_dia` */
  id: number | string;
  /** `cnpj_entidade` */
  cnpjEntidade: string | number;
  /** `valor_repasse_liquido` */
  valorRepasseLiquido: number | string;
}

const soDigitos = (valor: string | number | null | undefined): string => String(valor ?? '').replace(/\D/g, '');

/** Meia-noite de Brasília (UTC-3) do dia informado. O agrupamento filtra o período por `dataCaptura`. */
const meiaNoiteBrasilia = (dia: string): Date => new Date(`${dia}T00:00:00-03:00`);

/**
 * Converte uma linha de `ordem_pagamento_entidade_dia` no formato que o sincronismo de ordens já entende.
 *
 * - `id` fica NEGATIVO (`-id`): os ids dessa tabela são outro espaço de ids e não podem colidir com o `bqId`
 *   positivo das ordens de consórcio. A auditoria e a quarentena do sincronismo exigem `bqId` numérico.
 * - `idOrdemPagamento` = `JAE-<id>`; `dataCaptura` = `data_ordem` (a tabela não tem data de captura, e o
 *   agrupamento filtra por `dataCaptura`); `valor` com 2 casas.
 */
export function entidadeDiaParaOrdem(linha: BigqueryOrdemEntidadeDia): BigqueryOrdemPagamentoDTO {
  const id = Number(linha.id);
  const dataOrdem = String(linha.dataOrdem).slice(0, 10);
  const valor = Math.round(Number(linha.valorRepasseLiquido) * 100) / 100;
  const meiaNoite = meiaNoiteBrasilia(dataOrdem);
  return {
    id: -id,
    dataOrdem,
    consorcio: NOME_CONSORCIO_JAE,
    idConsorcio: null,
    idOperadora: null,
    operadora: NOME_CONSORCIO_JAE,
    idOrdemPagamento: `JAE-${id}`,
    operadoraCpfCnpj: soDigitos(linha.cnpjEntidade) || null,
    valorTotalTransacaoLiquido: valor,
    valorGratuidade: null,
    datetimeUltimaAtualizacao: meiaNoite,
    dataCaptura: meiaNoite,
  } as unknown as BigqueryOrdemPagamentoDTO;
}
