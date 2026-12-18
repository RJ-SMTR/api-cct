/**
 * Condição SQL: o agrupado já foi preparado. Com o histórico em 0 ("criado"), o próximo preparo o refaz com os descontos
 * cadastrados na hora.
 */
export const agrupadoPreparado = (agrupadoId: string) => `EXISTS (
  SELECT 1 FROM ordem_pagamento_agrupado_historico prep_h
   WHERE prep_h."ordemPagamentoAgrupadoId" = ${agrupadoId} AND prep_h."statusRemessa" >= 1)`;
