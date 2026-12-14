import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { StatusRemessaEnum } from 'src/cnab/enums/novo-remessa/status-remessa.enum';
import { PagadorContaEnum } from 'src/cnab/enums/pagamento/pagador.enum';
import { MOTIVOS_NAO_REJEICAO, SQL_HOJE_BRASILIA, pendenciaOrdemSoltaPermissionario } from 'src/relatorio/novo-remessa/queries/regras-pendencia';
import { MODAIS_PENDENTES } from './pagamento-pendente.repository';

export type SituacaoPendente = 'nunca_agrupado' | 'rejeitado' | 'agrupado_nao_enviado' | 'fora';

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
 * mudou lá, muda aqui. As linhas 'fora' são ordens do período (data de captura) ainda não pagas que o preparo não pega,
 * com o motivo; sem uma pessoa escolhida vêm somadas por pessoa, modal e motivo. Datas 'YYYY-MM-DD'.
 */
@Injectable()
export class ConsultaPendentesRepository {
  constructor(private readonly dataSource: DataSource) {}

  async consultar(dataInicio: string, dataFim: string, userId?: number): Promise<ILinhaConsultaPendente[]> {
    return this.dataSource.query(
      `WITH soltas_ids AS (
         -- PASSO 0: nunca agrupadas há mais de 10 dias (não depende do período).
         SELECT op.id, pu.id AS user_id, op."nomeConsorcio" AS consorcio, op."dataCaptura"::date AS data, op.valor
           FROM ordem_pagamento op
           JOIN "user" pu ON pu.id = op."userId"
          WHERE op."ordemPagamentoAgrupadoId" IS NULL
            AND op."nomeConsorcio" = ANY($3)
            AND ($4::int IS NULL OR pu.id = $4::int)
            AND pu."bloqueado" IS NOT TRUE
            ${pendenciaOrdemSoltaPermissionario('op', 'pu')}
       ),
       soltas AS (
         SELECT user_id, consorcio, 'nunca_agrupado' AS situacao, data, NULL::text AS motivo, count(*) AS quantidade, sum(valor) AS valor
           FROM soltas_ids
          GROUP BY user_id, consorcio, data
       ),
       rejeitadas AS (
         -- PASSO 1: uma linha por agrupamento rejeitado, valendo a tentativa mais recente.
         SELECT DISTINCT ON (opa.id, pu.id)
                pu.id AS user_id, op."nomeConsorcio" AS consorcio, 'rejeitado' AS situacao,
                da."dataVencimento"::date AS data, oph."motivoStatusRemessa"::text AS motivo,
                1::bigint AS quantidade, da."valorRealEfetivado" AS valor, opa.id AS agr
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
       ),
       abertas AS (
         -- Ordens do período ainda não pagas que não estão em nenhum dos dois ramos acima.
         SELECT op.id, op."userId" AS user_id, op."nomeConsorcio" AS consorcio, op."dataCaptura"::date AS dia, op.valor,
                a.id AS agr, a."ordemPagamentoAgrupadoId" AS pai
           FROM ordem_pagamento op
           LEFT JOIN ordem_pagamento_agrupado a ON a.id = op."ordemPagamentoAgrupadoId"
          WHERE op."userId" IS NOT NULL AND op.valor <> 0
            AND op."nomeConsorcio" = ANY($3)
            AND ($4::int IS NULL OR op."userId" = $4::int)
            AND op."dataCaptura" >= $1::date AND op."dataCaptura" < $2::date + 1
            AND NOT EXISTS (SELECT 1 FROM ordem_pagamento_agrupado_historico h
                             WHERE h."ordemPagamentoAgrupadoId" = a.id AND h."statusRemessa" IN (3, 5))
            AND NOT EXISTS (SELECT 1 FROM ordem_pagamento_agrupado_historico h
                             WHERE h."ordemPagamentoAgrupadoId" = a."ordemPagamentoAgrupadoId" AND h."statusRemessa" IN (3, 5))
            AND NOT EXISTS (SELECT 1 FROM soltas_ids s WHERE s.id = op.id)
            AND NOT EXISTS (SELECT 1 FROM rejeitadas r WHERE r.agr = a.id AND r.user_id = op."userId")
       ),
       grupos AS (
         SELECT a.id AS agr, a."dataPagamento"::date AS data_pgto, h.enviado, h.so_criado, h.rejeitado_historico,
                p.pai_enviado, p.pai_criado, d.tem_detalhe, d.reenviavel, d.reenviavel_no_periodo, d.zerado, d.sem_motivo
           FROM ordem_pagamento_agrupado a
          CROSS JOIN LATERAL (
            SELECT COALESCE(bool_or(x."statusRemessa" IN (1, 2)), FALSE) AS enviado,
                   COALESCE(bool_and(x."statusRemessa" = 0), TRUE) AS so_criado,
                   COALESCE(bool_or(x."statusRemessa" = ${StatusRemessaEnum.NaoEfetivado}), FALSE) AS rejeitado_historico
              FROM ordem_pagamento_agrupado_historico x WHERE x."ordemPagamentoAgrupadoId" = a.id) h
          CROSS JOIN LATERAL (
            SELECT COALESCE(bool_or(x."statusRemessa" IN (1, 2)), FALSE) AS pai_enviado,
                   COALESCE(bool_or(x."statusRemessa" = 0), FALSE) AS pai_criado
              FROM ordem_pagamento_agrupado_historico x WHERE x."ordemPagamentoAgrupadoId" = a."ordemPagamentoAgrupadoId") p
          CROSS JOIN LATERAL (
            SELECT count(*) > 0 AS tem_detalhe,
                   COALESCE(bool_or(r.reenviavel), FALSE) AS reenviavel,
                   COALESCE(bool_or(r.reenviavel AND date_trunc('day', da."dataVencimento") BETWEEN $1::date AND $2::date), FALSE) AS reenviavel_no_periodo,
                   COALESCE(bool_or(x."statusRemessa" = ${StatusRemessaEnum.NaoEfetivado} AND da."valorLancamento" = 0), FALSE) AS zerado,
                   COALESCE(bool_or(x."statusRemessa" = ${StatusRemessaEnum.NaoEfetivado}
                                    AND (x."motivoStatusRemessa" IS NULL OR x."motivoStatusRemessa" IN (${motivosNaoRejeicao}))), FALSE) AS sem_motivo
              FROM ordem_pagamento_agrupado_historico x
              JOIN detalhe_a da ON da."ordemPagamentoAgrupadoHistoricoId" = x.id
             CROSS JOIN LATERAL (
               SELECT x."statusRemessa" = ${StatusRemessaEnum.NaoEfetivado} AND x."motivoStatusRemessa" IS NOT NULL
                      AND x."motivoStatusRemessa" NOT IN (${motivosNaoRejeicao}) AND da."valorLancamento" <> '0.00' AS reenviavel) r
             WHERE x."ordemPagamentoAgrupadoId" = a.id) d
          WHERE a.id IN (SELECT agr FROM abertas WHERE agr IS NOT NULL)
       ),
       fora AS (
         SELECT m.user_id, m.consorcio, m.dia, m.valor,
                CASE
                  WHEN u."bloqueado" IS TRUE THEN 'Permissionário bloqueado'
                  WHEN m.agr IS NULL THEN CASE
                    WHEN u."bankCode" IS NULL OR u."bankAgency" IS NULL OR u."bankAccount" IS NULL OR u."bankAccountDigit" IS NULL
                      THEN 'Dados bancários incompletos'
                    WHEN m.dia >= ${SQL_HOJE_BRASILIA} THEN 'Ordem de hoje: ainda no ciclo normal'
                    WHEN m.dia > CURRENT_DATE - 10 THEN 'Capturada há menos de 10 dias: ainda no ciclo normal'
                    WHEN public.fn_ordem_pagamento_ja_paga_ou_em_andamento(m.id) THEN 'Duplicada de ordem já paga ou em pagamento'
                    ELSE 'Fora das regras de pendência'
                  END
                  WHEN g.enviado OR g.pai_enviado THEN 'Enviada ao banco, aguardando retorno'
                  WHEN g.pai_criado THEN 'Já está em um preparo de pendentes não enviado'
                  WHEN g.reenviavel AND NOT g.reenviavel_no_periodo THEN 'Rejeitada, com vencimento do pagamento fora do período informado'
                  WHEN g.reenviavel THEN 'Rejeitada, mas o grupo tem ordem de hoje ou duplicada de ordem já paga'
                  WHEN g.zerado THEN 'Lançamento de R$ 0,00: conferir abatimento de pagamento indevido'
                  WHEN g.sem_motivo THEN 'Rejeitada sem motivo que permita reenvio'
                  WHEN m.pai IS NOT NULL THEN 'Pendência anterior não foi paga e não é reprocessada automaticamente'
                  WHEN g.tem_detalhe THEN 'Preparada em remessa e sem envio'
                  WHEN g.rejeitado_historico THEN 'Rejeitada sem registro no arquivo do banco'
                  WHEN g.data_pgto >= ${SQL_HOJE_BRASILIA} - 1 THEN 'Agrupada ontem ou hoje: ainda no ciclo normal'
                  WHEN g.so_criado THEN 'Agrupada e não enviada ao banco: o preparo de pendentes não pega este caso'
                  ELSE 'Fora das regras de pendência'
                END AS motivo
           FROM abertas m
           JOIN "user" u ON u.id = m.user_id
           LEFT JOIN grupos g ON g.agr = m.agr
       ),
       linhas AS (
         SELECT user_id, consorcio, situacao, data, motivo, quantidade, valor FROM soltas
         UNION ALL
         SELECT user_id, consorcio, situacao, data, motivo, quantidade, valor FROM rejeitadas
         UNION ALL
         SELECT user_id, consorcio, 'fora', min(dia), motivo, count(*), sum(valor)
           FROM fora
          GROUP BY user_id, consorcio, motivo, CASE WHEN $4::int IS NOT NULL THEN dia END
       )
       SELECT l.user_id::int AS "userId", u."fullName" AS "nomeUsuario", l.consorcio AS "nomeConsorcio", l.situacao,
              to_char(l.data, 'YYYY-MM-DD') AS data, l.motivo, l.quantidade::int AS quantidade, round(l.valor::numeric, 2)::float AS valor
         FROM linhas l
         JOIN "user" u ON u.id = l.user_id
        ORDER BY (l.situacao = 'fora'), u."fullName", l.user_id, l.data, l.situacao, l.motivo`,
      [dataInicio, dataFim, MODAIS_PENDENTES, userId ?? null],
    );
  }

  /**
   * Espelha P_AGRUPAR_ORDENS_GUARDADOR_PENDENTE (migration 1792300000000): mudou lá, muda aqui. As linhas que entram têm o
   * valor que o preparo somaria (rejeitado e nunca enviado não dependem do período). As linhas 'fora' são as ordens do
   * período ainda não pagas que o preparo não pega, com o motivo.
   */
  async consultarGuardadores(dataInicio: string, dataFim: string, hoje: string, userId?: number): Promise<ILinhaConsultaPendente[]> {
    return this.dataSource.query(
      `WITH abertas AS (
         SELECT o.id, o."userId" AS user_id, o."dataOrdem"::date AS dia, o."valorRepasseGuardador" AS valor,
                a.id AS agr, a."ordemPagamentoAgrupadoId" AS pai
           FROM ordem_pagamento_guardador o
           LEFT JOIN ordem_pagamento_agrupado a ON a.id = o."ordemPagamentoAgrupadoId"
          WHERE o."userId" IS NOT NULL AND ($4::int IS NULL OR o."userId" = $4::int)
            AND NOT EXISTS (SELECT 1 FROM ordem_pagamento_agrupado_historico h
                             WHERE h."ordemPagamentoAgrupadoId" IN (a.id, a."ordemPagamentoAgrupadoId") AND h."statusRemessa" IN (3, 5))
       ),
       marcadas AS (
         SELECT b.*, public.fn_ordem_guardador_ja_paga_ou_em_andamento(b.id) AS duplicada,
                u."bloqueado" IS TRUE AS bloqueado,
                (COALESCE(trim(u."fullName"), '') = '' OR u."bankCode" IS NULL OR COALESCE(trim(u."bankAgency"), '') = ''
                  OR COALESCE(trim(u."bankAccount"), '') = '' OR COALESCE(trim(u."bankAccountDigit"), '') = '') AS sem_dados
           FROM abertas b
           JOIN "user" u ON u.id = b.user_id
       ),
       grupos AS (
         SELECT a.id AS agr, a."ordemPagamentoAgrupadoId" AS pai, a."dataPagamento"::date AS data_pgto, a."valorTotal" AS total,
                a."pagadorId" IN (SELECT pg.id FROM pagador pg WHERE pg.conta = $5) AS rotativo,
                EXISTS (SELECT 1 FROM ordem_pagamento_guardador x WHERE x."ordemPagamentoAgrupadoId" = a.id AND x."dataOrdem"::date >= $3::date) AS tem_hoje,
                COALESCE((SELECT sum(x."valorRepasseGuardador") FROM ordem_pagamento_guardador x
                           WHERE x."ordemPagamentoAgrupadoId" = a.id AND public.fn_ordem_guardador_ja_paga_ou_em_andamento(x.id)), 0) AS duplicado,
                EXISTS (SELECT 1 FROM ordem_pagamento_agrupado f WHERE f."ordemPagamentoAgrupadoId" = a.id) AS tem_filhas,
                h.enviado, h.so_criado, p.pai_enviado, p.pai_criado,
                d.tem_detalhe, d.rejeitado, d.rejeitado_zerado, d.rejeitado_sem_motivo,
                r.id IS NOT NULL AS rejeicao, r.vencimento, r.efetivado, r.motivo
           FROM ordem_pagamento_agrupado a
          CROSS JOIN LATERAL (
            SELECT COALESCE(bool_or(x."statusRemessa" IN (1, 2)), FALSE) AS enviado,
                   COALESCE(bool_and(x."statusRemessa" = 0), TRUE) AS so_criado
              FROM ordem_pagamento_agrupado_historico x WHERE x."ordemPagamentoAgrupadoId" = a.id) h
          CROSS JOIN LATERAL (
            SELECT COALESCE(bool_or(x."statusRemessa" IN (1, 2)), FALSE) AS pai_enviado,
                   COALESCE(bool_or(x."statusRemessa" = 0), FALSE) AS pai_criado
              FROM ordem_pagamento_agrupado_historico x WHERE x."ordemPagamentoAgrupadoId" = a."ordemPagamentoAgrupadoId") p
          CROSS JOIN LATERAL (
            SELECT count(*) > 0 AS tem_detalhe,
                   COALESCE(bool_or(x."statusRemessa" = 4), FALSE) AS rejeitado,
                   COALESCE(bool_or(x."statusRemessa" = 4 AND da."valorLancamento" = 0), FALSE) AS rejeitado_zerado,
                   COALESCE(bool_or(x."statusRemessa" = 4 AND (x."motivoStatusRemessa" IS NULL OR x."motivoStatusRemessa" IN (${motivosNaoRejeicao}))), FALSE) AS rejeitado_sem_motivo
              FROM ordem_pagamento_agrupado_historico x
              JOIN detalhe_a da ON da."ordemPagamentoAgrupadoHistoricoId" = x.id
             WHERE x."ordemPagamentoAgrupadoId" = a.id) d
           LEFT JOIN LATERAL (
            -- Rejeição que permite reenvio: vale a tentativa mais recente.
            SELECT da.id, da."dataVencimento"::date AS vencimento, da."valorRealEfetivado" AS efetivado, x."motivoStatusRemessa"::text AS motivo
              FROM ordem_pagamento_agrupado_historico x
              JOIN detalhe_a da ON da."ordemPagamentoAgrupadoHistoricoId" = x.id
             WHERE x."ordemPagamentoAgrupadoId" = a.id AND x."statusRemessa" = ${StatusRemessaEnum.NaoEfetivado}
               AND x."motivoStatusRemessa" IS NOT NULL AND x."motivoStatusRemessa" NOT IN (${motivosNaoRejeicao})
               AND da."valorLancamento" <> '0.00'
             ORDER BY da.id DESC LIMIT 1) r ON TRUE
          WHERE a.id IN (SELECT agr FROM marcadas WHERE agr IS NOT NULL)
       ),
       elegiveis AS (
         SELECT g.*,
                CASE
                  WHEN g.rejeicao AND NOT g.enviado AND NOT g.pai_enviado AND NOT g.pai_criado AND NOT g.tem_hoje
                       AND g.efetivado - g.duplicado > 0 THEN 'rejeitado'
                  WHEN g.rotativo AND g.pai IS NULL AND g.data_pgto < $3::date - 1 AND g.so_criado AND NOT g.tem_detalhe
                       AND NOT g.tem_filhas AND NOT g.tem_hoje AND g.total - g.duplicado > 0 THEN 'agrupado_nao_enviado'
                END AS situacao
           FROM grupos g
       ),
       avaliadas AS (
         SELECT m.user_id, m.dia, m.valor, m.agr, e.situacao, e.vencimento, e.data_pgto, e.motivo AS codigo,
                CASE WHEN e.situacao = 'rejeitado' THEN e.efetivado ELSE e.total END - e.duplicado AS valor_grupo,
                CASE
                  WHEN m.bloqueado THEN 'Guardador bloqueado'
                  WHEN m.sem_dados THEN 'Dados bancários incompletos'
                  WHEN m.dia >= $3::date OR e.tem_hoje THEN 'Ordem de hoje: ainda no ciclo normal'
                  WHEN m.duplicada THEN 'Duplicada de ordem já paga ou em pagamento'
                  WHEN m.agr IS NULL AND m.valor = 0 THEN 'Ordem sem valor'
                  WHEN m.agr IS NULL AND m.dia NOT BETWEEN $1::date AND $2::date THEN 'Fora do período informado'
                  WHEN m.agr IS NULL OR e.situacao IS NOT NULL THEN NULL
                  WHEN e.enviado OR e.pai_enviado THEN 'Enviada ao banco, aguardando retorno'
                  WHEN e.pai_criado THEN 'Já está em um preparo de pendentes não enviado'
                  WHEN e.rejeitado_zerado THEN 'Lançamento de R$ 0,00: conferir abatimento de pagamento indevido'
                  WHEN e.rejeitado_sem_motivo THEN 'Rejeitada sem motivo que permita reenvio'
                  WHEN e.rejeicao THEN 'Rejeitada sem valor a reenviar'
                  WHEN e.pai IS NOT NULL THEN 'Pendência anterior não foi paga e não é reprocessada automaticamente'
                  WHEN e.tem_detalhe THEN 'Preparada em remessa e sem envio'
                  WHEN NOT e.so_criado THEN 'Situação da remessa não tratada pelos pendentes'
                  WHEN NOT e.rotativo THEN 'Agrupada em outra conta pagadora'
                  WHEN e.data_pgto >= $3::date - 1 THEN 'Agrupada ontem ou hoje: ainda no ciclo normal'
                  ELSE 'Fora das regras de pendência'
                END AS impedimento
           FROM marcadas m
           LEFT JOIN elegiveis e ON e.agr = m.agr
       ),
       entram AS (
         SELECT user_id, 'nunca_agrupado' AS situacao, dia AS data, NULL::text AS motivo, count(*) AS quantidade, sum(valor) AS valor
           FROM avaliadas
          WHERE impedimento IS NULL AND agr IS NULL
          GROUP BY user_id, dia
         UNION ALL
         SELECT user_id, situacao, CASE WHEN situacao = 'rejeitado' THEN vencimento ELSE data_pgto END, max(codigo),
                count(*), max(valor_grupo)
           FROM avaliadas
          WHERE impedimento IS NULL AND agr IS NOT NULL
          GROUP BY user_id, agr, situacao, vencimento, data_pgto
       ),
       fora AS (
         SELECT user_id, 'fora' AS situacao, dia AS data, impedimento AS motivo, count(*) AS quantidade, sum(valor) AS valor
           FROM avaliadas
          WHERE impedimento IS NOT NULL AND dia BETWEEN $1::date AND $2::date
          GROUP BY user_id, dia, impedimento
       )
       SELECT l.user_id::int AS "userId", u."fullName" AS "nomeUsuario", 'Guardador' AS "nomeConsorcio", l.situacao,
              to_char(l.data, 'YYYY-MM-DD') AS data, l.motivo, l.quantidade::int AS quantidade, round(l.valor::numeric, 2)::float AS valor
         FROM (SELECT * FROM entram UNION ALL SELECT * FROM fora) l
         JOIN "user" u ON u.id = l.user_id
        ORDER BY (l.situacao = 'fora'), u."fullName", l.user_id, l.data, l.motivo`,
      [dataInicio, dataFim, hoje, userId ?? null, PagadorContaEnum.ContaRotativo],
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
         SELECT n.id AS agr, n.user_id, n.consorcio,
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
       linhas AS (
         SELECT user_id, consorcio, situacao, data, motivo, quantidade, valor FROM antigos
         UNION ALL
         SELECT user_id, consorcio, situacao, data, motivo, quantidade, valor FROM soltas
       ),
       aptos AS (
         SELECT l.user_id FROM linhas l
           JOIN "user" u ON u.id = l.user_id
          WHERE COALESCE(u.bloqueado, FALSE) = FALSE AND u."bankCode" IS NOT NULL
            AND COALESCE(u."bankAgency", '') <> '' AND COALESCE(u."bankAccount", '') <> ''
            AND COALESCE(u."bankAccountDigit", '') <> '' AND COALESCE(u."fullName", '') <> ''
          GROUP BY l.user_id
         HAVING sum(l.valor) > 0
       ),
       abertas AS (
         -- Gratuidade do período ainda não paga que o preparo não pega.
         SELECT op."userId" AS user_id, op."nomeConsorcio" AS consorcio, op."dataCaptura"::date AS dia,
                op."valorGratuidade" AS valor, f.id AS agr, f."pagadorId" AS pagador, f."ordemPagamentoAgrupadoId" AS pai
           FROM ordem_pagamento op
           LEFT JOIN ordem_pagamento_agrupado f ON f.id = op."ordemPagamentoAgrupadoGratuidadeId"
          WHERE op."userId" IS NOT NULL AND op."valorGratuidade" > 0
            AND op."nomeConsorcio" = ANY($3)
            AND ($4::int IS NULL OR op."userId" = $4::int)
            AND op."dataCaptura" >= $1::date AND op."dataCaptura" < $2::date + 1
            AND NOT EXISTS (SELECT 1 FROM ordem_pagamento_agrupado_historico h
                             WHERE h."ordemPagamentoAgrupadoId" = f.id AND h."statusRemessa" IN (3, 5))
            AND NOT EXISTS (SELECT 1 FROM ordem_pagamento_agrupado_historico h
                             WHERE h."ordemPagamentoAgrupadoId" = f."ordemPagamentoAgrupadoId" AND h."statusRemessa" IN (3, 5))
            AND NOT (op."userId" IN (SELECT user_id FROM aptos)
                     AND (f.id IS NULL OR f.id IN (SELECT agr FROM antigos)))
       ),
       grupos AS (
         SELECT f.id AS agr, topo."dataPagamento"::date AS data_pgto,
                (SELECT h."statusRemessa" FROM ordem_pagamento_agrupado_historico h
                  WHERE h."ordemPagamentoAgrupadoId" = topo.id ORDER BY h."dataReferencia" DESC, h.id DESC LIMIT 1) AS status,
                EXISTS (SELECT 1 FROM ordem_pagamento_agrupado_historico x
                          JOIN detalhe_a d ON d."ordemPagamentoAgrupadoHistoricoId" = x.id
                         WHERE x."ordemPagamentoAgrupadoId" = topo.id) AS tem_detalhe
           FROM ordem_pagamento_agrupado f
           JOIN ordem_pagamento_agrupado topo ON topo.id = COALESCE(f."ordemPagamentoAgrupadoId", f.id)
          WHERE f.id IN (SELECT agr FROM abertas WHERE agr IS NOT NULL)
       ),
       fora AS (
         SELECT m.user_id, m.consorcio, m.dia, m.valor,
                CASE
                  WHEN u.bloqueado IS TRUE THEN 'Permissionário bloqueado'
                  WHEN u."bankCode" IS NULL OR COALESCE(u."bankAgency", '') = '' OR COALESCE(u."bankAccount", '') = ''
                       OR COALESCE(u."bankAccountDigit", '') = '' OR COALESCE(u."fullName", '') = '' THEN 'Dados bancários incompletos'
                  WHEN m.agr IS NULL THEN 'Fora das regras de pendência'
                  WHEN m.pagador NOT IN (SELECT pg.id FROM pagador pg WHERE pg.conta = $8) THEN 'Agrupada em outra conta pagadora'
                  WHEN g.status IS NULL THEN 'Agrupada sem histórico de pagamento'
                  WHEN g.status = ${StatusRemessaEnum.AguardandoPagamento} THEN 'Enviada ao banco, aguardando retorno'
                  WHEN g.status = ${StatusRemessaEnum.PreparadoParaEnvio} THEN 'Preparada para envio, sem confirmação de envio'
                  WHEN g.status = $7 AND g.data_pgto >= $5::date THEN 'Agrupada hoje: ainda no ciclo normal'
                  WHEN g.status = $7 AND g.tem_detalhe THEN 'Preparada em remessa e sem envio'
                  ELSE 'Situação da remessa não tratada pelos pendentes'
                END AS motivo
           FROM abertas m
           JOIN "user" u ON u.id = m.user_id
           LEFT JOIN grupos g ON g.agr = m.agr
       ),
       resultado AS (
         SELECT l.user_id, l.consorcio, l.situacao, l.data, l.motivo, l.quantidade, l.valor
           FROM linhas l
           JOIN aptos a ON a.user_id = l.user_id
         UNION ALL
         SELECT user_id, consorcio, 'fora', min(dia), motivo, count(*), sum(valor)
           FROM fora
          GROUP BY user_id, consorcio, motivo, CASE WHEN $4::int IS NOT NULL THEN dia END
       )
       SELECT l.user_id::int AS "userId", u."fullName" AS "nomeUsuario", l.consorcio AS "nomeConsorcio", l.situacao,
              to_char(l.data, 'YYYY-MM-DD') AS data, l.motivo, l.quantidade::int AS quantidade, round(l.valor::numeric, 2)::float AS valor
         FROM resultado l
         JOIN "user" u ON u.id = l.user_id
        ORDER BY (l.situacao = 'fora'), u."fullName", l.user_id, l.data, l.situacao, l.motivo`,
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
