import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { StatusRemessaEnum } from 'src/cnab/enums/novo-remessa/status-remessa.enum';
import { PagadorContaEnum } from 'src/cnab/enums/pagamento/pagador.enum';
import { MOTIVOS_NAO_REJEICAO, SQL_HOJE_BRASILIA, pendenciaOrdemSoltaPermissionario } from 'src/relatorio/novo-remessa/queries/regras-pendencia';
import { MODAIS_PENDENTES } from './pagamento-pendente.repository';

export type SituacaoPendente = 'nunca_agrupado' | 'rejeitado' | 'agrupado_nao_enviado';

export interface ILinhaConsultaPendente {
  userId: number;
  nomeUsuario: string | null;
  nomeConsorcio: string | null;
  situacao: SituacaoPendente;
  /** 'YYYY-MM-DD': captura da ordem (nunca agrupado / gratuidade) ou vencimento do pagamento rejeitado. */
  data: string;
  motivo: string | null;
  quantidade: number;
  valor: number;
}

const motivosNaoRejeicao = MOTIVOS_NAO_REJEICAO.map((m) => `'${m}'`).join(', ');

/**
 * Mostra, sem gravar nada, o que o preparo de pendentes de permissionários agruparia. As condições são as mesmas de
 * P_AGRUPAR_ORDENS_CONSORCIO_PENDENTES (normal) e de `PagamentoPendenteGratuidadeRepository.agrupar` (gratuidade):
 * mudou lá, muda aqui. Datas 'YYYY-MM-DD'.
 */
@Injectable()
export class ConsultaPendentesRepository {
  constructor(private readonly dataSource: DataSource) {}

  async consultar(dataInicio: string, dataFim: string, userId?: number): Promise<ILinhaConsultaPendente[]> {
    return this.dataSource.query(
      `WITH soltas AS (
         -- PASSO 0: nunca agrupadas há mais de 10 dias (não depende do período).
         SELECT pu.id AS user_id, op."nomeConsorcio" AS consorcio, 'nunca_agrupado' AS situacao,
                op."dataCaptura"::date AS data, NULL::text AS motivo, count(*) AS quantidade, sum(op.valor) AS valor
           FROM ordem_pagamento op
           JOIN "user" pu ON pu.id = op."userId"
          WHERE op."ordemPagamentoAgrupadoId" IS NULL
            AND op."nomeConsorcio" = ANY($3)
            AND ($4::int IS NULL OR pu.id = $4::int)
            AND pu."bloqueado" IS NOT TRUE
            ${pendenciaOrdemSoltaPermissionario('op', 'pu')}
          GROUP BY 1, 2, 4
       ),
       rejeitadas AS (
         -- PASSO 1: uma linha por agrupamento rejeitado, valendo a tentativa mais recente.
         SELECT DISTINCT ON (opa.id, pu.id)
                pu.id AS user_id, op."nomeConsorcio" AS consorcio, 'rejeitado' AS situacao,
                da."dataVencimento"::date AS data, oph."motivoStatusRemessa"::text AS motivo,
                1::bigint AS quantidade, da."valorRealEfetivado" AS valor
           FROM ordem_pagamento op
           JOIN ordem_pagamento_agrupado opa ON op."ordemPagamentoAgrupadoId" = opa.id
           JOIN ordem_pagamento_agrupado_historico oph ON oph."ordemPagamentoAgrupadoId" = opa.id
           JOIN detalhe_a da ON da."ordemPagamentoAgrupadoHistoricoId" = oph.id
           JOIN "user" pu ON pu.id = op."userId"
          WHERE ($4::int IS NULL OR pu.id = $4::int)
            AND op."nomeConsorcio" = ANY($3)
            AND date_trunc('day', da."dataVencimento") BETWEEN $1::date AND $2::date
            AND oph."statusRemessa" = ${StatusRemessaEnum.NaoEfetivado}
            AND oph."motivoStatusRemessa" IS NOT NULL
            AND oph."motivoStatusRemessa" NOT IN (${motivosNaoRejeicao})
            AND pu."bloqueado" IS NOT TRUE
            AND da."valorLancamento" <> '0.00'
            AND NOT EXISTS (
              SELECT 1 FROM ordem_pagamento_agrupado_historico hp
               WHERE (hp."ordemPagamentoAgrupadoId" = opa.id AND hp."statusRemessa" IN (1, 2, 3, 5))
                  OR (hp."ordemPagamentoAgrupadoId" = opa."ordemPagamentoAgrupadoId" AND hp."statusRemessa" IN (0, 1, 2, 3, 5)))
            AND NOT EXISTS (
              SELECT 1 FROM ordem_pagamento x
               WHERE x."ordemPagamentoAgrupadoId" = opa.id
                 AND (date_trunc('day', x."dataCaptura") >= ${SQL_HOJE_BRASILIA}
                      OR public.fn_ordem_pagamento_ja_paga_ou_em_andamento(x.id)))
          ORDER BY opa.id, pu.id, da.id DESC
       )
       SELECT l.user_id::int AS "userId", u."fullName" AS "nomeUsuario", l.consorcio AS "nomeConsorcio", l.situacao,
              to_char(l.data, 'YYYY-MM-DD') AS data, l.motivo, l.quantidade::int AS quantidade, round(l.valor::numeric, 2)::float AS valor
         FROM (SELECT * FROM soltas UNION ALL SELECT * FROM rejeitadas) l
         JOIN "user" u ON u.id = l.user_id
        ORDER BY u."fullName", l.user_id, l.data, l.situacao`,
      [dataInicio, dataFim, MODAIS_PENDENTES, userId ?? null],
    );
  }

  async consultarGratuidade(dataInicio: string, dataFim: string, dataPagamento: string, userId?: number): Promise<ILinhaConsultaPendente[]> {
    return this.dataSource.query(
      `WITH no_periodo AS (
         SELECT op."ordemPagamentoAgrupadoGratuidadeId" AS id, min(op."userId") AS user_id,
                min(op."dataCaptura")::date AS data, string_agg(DISTINCT op."nomeConsorcio", ', ') AS consorcio, count(*) AS quantidade
           FROM ordem_pagamento op
          WHERE op."ordemPagamentoAgrupadoGratuidadeId" IS NOT NULL
            AND op."nomeConsorcio" = ANY($3)
            AND op."dataCaptura" >= $1::date AND op."dataCaptura" < $2::date + 1
            AND ($4::int IS NULL OR op."userId" = $4::int)
          GROUP BY 1
       ),
       antigos AS (
         SELECT n.user_id, n.consorcio,
                CASE WHEN u."statusRemessa" = $6 THEN 'rejeitado' ELSE 'agrupado_nao_enviado' END AS situacao,
                n.data, NULL::text AS motivo, n.quantidade, f."valorTotal" AS valor
           FROM no_periodo n
           JOIN ordem_pagamento_agrupado f ON f.id = n.id
            AND f."pagadorId" IN (SELECT pg.id FROM pagador pg WHERE pg.conta = $8)
           JOIN ordem_pagamento_agrupado topo ON topo.id = COALESCE(f."ordemPagamentoAgrupadoId", f.id)
           JOIN LATERAL (SELECT h."statusRemessa" FROM ordem_pagamento_agrupado_historico h
                          WHERE h."ordemPagamentoAgrupadoId" = topo.id ORDER BY h."dataReferencia" DESC, h.id DESC LIMIT 1) u ON TRUE
          WHERE n.user_id IS NOT NULL
            AND (u."statusRemessa" = $6
                 OR (u."statusRemessa" = $7 AND topo."dataPagamento"::date < $5::date
                     AND NOT EXISTS (SELECT 1 FROM ordem_pagamento_agrupado_historico x
                                       JOIN detalhe_a d ON d."ordemPagamentoAgrupadoHistoricoId" = x.id
                                      WHERE x."ordemPagamentoAgrupadoId" = topo.id)))
       ),
       soltas AS (
         SELECT op."userId" AS user_id, op."nomeConsorcio" AS consorcio, 'nunca_agrupado' AS situacao,
                op."dataCaptura"::date AS data, NULL::text AS motivo, count(*) AS quantidade, sum(op."valorGratuidade") AS valor
           FROM ordem_pagamento op
          WHERE op."ordemPagamentoAgrupadoGratuidadeId" IS NULL
            AND op."userId" IS NOT NULL AND op."valorGratuidade" > 0
            AND op."nomeConsorcio" = ANY($3)
            AND op."dataCaptura" >= $1::date AND op."dataCaptura" < $2::date + 1
            AND ($4::int IS NULL OR op."userId" = $4::int)
          GROUP BY 1, 2, 4
       ),
       linhas AS (SELECT * FROM antigos UNION ALL SELECT * FROM soltas),
       aptos AS (
         SELECT l.user_id FROM linhas l
           JOIN "user" u ON u.id = l.user_id
          WHERE COALESCE(u.bloqueado, FALSE) = FALSE AND u."bankCode" IS NOT NULL
            AND COALESCE(u."bankAgency", '') <> '' AND COALESCE(u."bankAccount", '') <> ''
            AND COALESCE(u."bankAccountDigit", '') <> '' AND COALESCE(u."fullName", '') <> ''
          GROUP BY l.user_id
         HAVING sum(l.valor) > 0
       )
       SELECT l.user_id::int AS "userId", u."fullName" AS "nomeUsuario", l.consorcio AS "nomeConsorcio", l.situacao,
              to_char(l.data, 'YYYY-MM-DD') AS data, l.motivo, l.quantidade::int AS quantidade, round(l.valor::numeric, 2)::float AS valor
         FROM linhas l
         JOIN aptos a ON a.user_id = l.user_id
         JOIN "user" u ON u.id = l.user_id
        ORDER BY u."fullName", l.user_id, l.data, l.situacao`,
      [
        dataInicio,
        dataFim,
        MODAIS_PENDENTES,
        userId ?? null,
        dataPagamento,
        StatusRemessaEnum.NaoEfetivado,
        StatusRemessaEnum.Criado,
        PagadorContaEnum.CETT,
      ],
    );
  }
}
