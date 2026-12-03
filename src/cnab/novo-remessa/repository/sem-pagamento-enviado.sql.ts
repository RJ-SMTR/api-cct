import { HeaderArquivoStatus } from 'src/cnab/enums/pagamento/header-arquivo-status.enum';

/**
 * Condição SQL: o agrupado não tem pagamento em arquivo que já saiu para o banco. O status do histórico não basta: ele
 * continua "preparado" entre o envio e o retorno. Só o arquivo ainda em "remessaGerado" pode ser desfeito.
 */
export const semPagamentoEnviado = (agrupadoId: string) => `NOT EXISTS (
  SELECT 1 FROM ordem_pagamento_agrupado_historico env_h
    INNER JOIN detalhe_a env_d ON env_d."ordemPagamentoAgrupadoHistoricoId" = env_h.id
    INNER JOIN header_lote env_l ON env_l.id = env_d."headerLoteId"
    INNER JOIN header_arquivo env_a ON env_a.id = env_l."headerArquivoId"
   WHERE env_h."ordemPagamentoAgrupadoId" = ${agrupadoId}
     AND env_a.status IS DISTINCT FROM '${HeaderArquivoStatus._2_remessaGerado}')`;
