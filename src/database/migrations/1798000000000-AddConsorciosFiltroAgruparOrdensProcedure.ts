import { MigrationInterface, QueryRunner } from "typeorm"

/**
 * Adiciona um 5º parâmetro (`consorcios VARCHAR[]`) a `P_AGRUPAR_ORDENS`, para filtrar o loop
 * de agrupamento por uma lista de consórcios — é o que `OrdemPagamentoRepository
 * .agruparOrdensDePagamento` já chama (`CALL P_AGRUPAR_ORDENS($1..$5)`), usado tanto pelo
 * agrupamento de consórcios (`PagamentoConsorcioService.prepararPagamentos`) quanto pelos
 * cron jobs de modais. `dataInicial`/`dataFinal` passam a `TIMESTAMP` (a chamada já envia
 * horário, ex. "23:59:59", para não cortar ordens do último dia do período).
 *
 * Reconstituída a partir da assinatura de 4 parâmetros (`CreateAgruparOrdensProcedure
 * .1735929476563`) e do uso real do repositório; a ausência desta migration bloqueava
 * qualquer preparo de consórcio localmente ("procedure p_agrupar_ordens(...) does not
 * exist"). Mantém a mesma lógica de loop por ordem/usuário da versão original, só com o
 * filtro de consórcio a mais — não copia as checagens de bloqueado/dados bancários de
 * `P_AGRUPAR_ORDENS_CONSORCIO`, que são de outro agrupamento (por consórcio único).
 */
export class AddConsorciosFiltroAgruparOrdensProcedure1798000000000 implements MigrationInterface {

    public async up(queryRunner: QueryRunner): Promise<void> {

        await queryRunner.query(`
        CREATE OR REPLACE PROCEDURE P_AGRUPAR_ORDENS(IN dataInicial TIMESTAMP,
                                  IN dataFinal TIMESTAMP,
                                  IN dataPagamento DATE,
                                  IN pagadorId INT,
                                  IN consorcios VARCHAR[])
                LANGUAGE plpgsql
            AS $$
            DECLARE
                ordem RECORD;
                ordemPagamentoAgrupadoId BIGINT;
            BEGIN
                -- Loop para percorrer cada ordem de pagamento com userId nao nulo, dos consorcios informados
                FOR ordem IN (
                    SELECT id, valor, "userId"
                    FROM public.ordem_pagamento
                    WHERE "userId" IS NOT NULL
                      AND "dataCaptura" BETWEEN dataInicial AND dataFinal
                      AND "ordemPagamentoAgrupadoId" IS NULL
                      AND "nomeConsorcio" = ANY(consorcios)
                )
                    LOOP
                        SELECT opa.id
                        INTO ordemPagamentoAgrupadoId
                        FROM public.ordem_pagamento_agrupado opa
                        INNER JOIN public.ordem_pagamento op
                        on opa.id = op."ordemPagamentoAgrupadoId"
                        WHERE "dataPagamento" = dataPagamento
                        AND "userId" = ordem."userId"
                        LIMIT 1;

                        IF ordemPagamentoAgrupadoId IS NULL THEN
                            INSERT INTO public.ordem_pagamento_agrupado (id, "dataPagamento", "valorTotal", "createdAt", "updatedAt", "pagadorId")
                            VALUES (nextval('ordem_pagamento_agrupado_id_seq'), dataPagamento, ordem.valor, current_timestamp, current_timestamp, pagadorId)
                            RETURNING id INTO ordemPagamentoAgrupadoId;

                            UPDATE public.ordem_pagamento
                            SET "ordemPagamentoAgrupadoId" = ordemPagamentoAgrupadoId
                            WHERE id = ordem.id;

                            INSERT INTO public.ordem_pagamento_agrupado_historico (id, "ordemPagamentoAgrupadoId", "dataReferencia", "userBankAccountDigit",
                                                                                   "userBankAccount", "userBankAgency", "userBankCode", "statusRemessa")
                            SELECT nextval('ordem_pagamento_agrupado_historico_id_seq'), ordemPagamentoAgrupadoId, current_timestamp, u."bankAccountDigit",
                                   u."bankAccount", u."bankAgency", u."bankCode", 1
                            FROM public."user" u
                            inner join ordem_pagamento op
                            on u.id = op."userId"
                            inner join ordem_pagamento_agrupado opa
                            on op."ordemPagamentoAgrupadoId" = opa.id
                            WHERE  opa.id = ordemPagamentoAgrupadoId;

                        ELSE
                            UPDATE public.ordem_pagamento_agrupado
                            SET "valorTotal" = "valorTotal" + ordem.valor,
                                "updatedAt" = current_timestamp
                            WHERE id = ordemPagamentoAgrupadoId;

                            UPDATE public.ordem_pagamento
                            SET "ordemPagamentoAgrupadoId" = ordemPagamentoAgrupadoId
                            WHERE id = ordem.id;
                        END IF;

                    END LOOP;
                COMMIT;
            END $$;
        `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            DROP PROCEDURE IF EXISTS P_AGRUPAR_ORDENS(TIMESTAMP, TIMESTAMP, DATE, INT, VARCHAR[]);
        `);
    }

}
