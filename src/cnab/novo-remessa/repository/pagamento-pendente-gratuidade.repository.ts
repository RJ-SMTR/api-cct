import { Injectable } from '@nestjs/common';
import { DataSource, QueryRunner } from 'typeorm';
import { StatusRemessaEnum } from 'src/cnab/enums/novo-remessa/status-remessa.enum';
import { HeaderArquivoStatus, HeaderName } from 'src/cnab/enums/pagamento/header-arquivo-status.enum';
import { IDetalhamentoPorDia, ILimparPreparoResult } from './pagamento-consorcio.repository';
import { IPagamentoPendentePreparado, MODAIS_PENDENTES } from './pagamento-pendente.repository';

export interface IAgruparGratuidadePendenteResult {
  favorecidos: number;
  ordensNovas: number;
  agrupadosAntigos: number;
  /** Favorecidos com gratuidade pendente que ficaram de fora (bloqueados ou sem dados bancários). */
  ignorados: number;
}

export interface IRemessaGratuidadeAberta {
  arquivos: number;
  pendentes: number;
  outros: number;
}

/** Detalhes A de um arquivo de gratuidade preparado e ainda não enviado. */
const detalhesEmAberto = `
  detalhe_a da
  JOIN header_lote hl ON hl.id = da."headerLoteId"
  JOIN header_arquivo ha ON ha.id = hl."headerArquivoId"
   AND ha.status = '${HeaderArquivoStatus._2_remessaGerado}' AND ha."remessaName" = '${HeaderName.GRATUIDADE_PENDENTE}'`;

/** Só o agrupamento pendente tem filhas com ordens de gratuidade; o agrupamento normal nunca tem filhas. */
const ehPaiPendente = (pai: string) => `
  EXISTS (SELECT 1 FROM ordem_pagamento_agrupado f
            JOIN ordem_pagamento o ON o."ordemPagamentoAgrupadoGratuidadeId" = f.id
           WHERE f."ordemPagamentoAgrupadoId" = ${pai})`;

interface IPendencia {
  userId: number;
  agrupadoId: number | null;
  valor: number;
}

/**
 * Gratuidade pendente (pagador CETT). Entram, no período (data de captura), as ordens com `valorGratuidade` que nunca
 * foram agrupadas e os agrupados de gratuidade rejeitados (ou agrupados em outro dia e nunca preparados). Cada
 * favorecido ganha um agrupado "pai" do dia, como nas pendências normais; os antigos viram "filhas" e as ordens nunca
 * agrupadas ganham uma filha própria. O vínculo é sempre `ordemPagamentoAgrupadoGratuidadeId`.
 */
@Injectable()
export class PagamentoPendenteGratuidadeRepository {
  constructor(private readonly dataSource: DataSource) {}

  /** Em uma única transação. Datas 'YYYY-MM-DD'. */
  async agrupar(dataInicio: string, dataFim: string, dataPagamento: string, pagadorId: number): Promise<IAgruparGratuidadePendenteResult> {
    return this.transacao(async (qr) => {
      // Agrupados antigos: um por linha, valendo o valor inteiro (não dá para pagar um agrupado pela metade).
      const antigos: IPendencia[] = await qr.query(
        `WITH no_periodo AS (
           SELECT op."ordemPagamentoAgrupadoGratuidadeId" AS id, min(op."userId") AS user_id
             FROM ordem_pagamento op
            WHERE op."ordemPagamentoAgrupadoGratuidadeId" IS NOT NULL
              AND op."nomeConsorcio" = ANY($3)
              AND date_trunc('day', op."dataCaptura") BETWEEN $1::date AND $2::date
            GROUP BY 1)
         SELECT n.user_id::int AS "userId", a.id::int AS "agrupadoId", a."valorTotal"::float AS valor
           FROM no_periodo n
           JOIN ordem_pagamento_agrupado f ON f.id = n.id
           -- se a ordem já está em uma pendência anterior, vale a situação do pai dela
           JOIN ordem_pagamento_agrupado topo ON topo.id = COALESCE(f."ordemPagamentoAgrupadoId", f.id)
           JOIN ordem_pagamento_agrupado a ON a.id = f.id AND a."pagadorId" = $4
           JOIN LATERAL (SELECT h.id, h."statusRemessa" FROM ordem_pagamento_agrupado_historico h
                          WHERE h."ordemPagamentoAgrupadoId" = topo.id ORDER BY h."dataReferencia" DESC, h.id DESC LIMIT 1) u ON TRUE
          WHERE n.user_id IS NOT NULL
            AND (u."statusRemessa" = $5
                 OR (u."statusRemessa" = $6 AND topo."dataPagamento"::date < $7::date
                     AND NOT EXISTS (SELECT 1 FROM detalhe_a d JOIN ordem_pagamento_agrupado_historico x ON x.id = d."ordemPagamentoAgrupadoHistoricoId"
                                      WHERE x."ordemPagamentoAgrupadoId" = topo.id)))`,
        [dataInicio, dataFim, MODAIS_PENDENTES, pagadorId, StatusRemessaEnum.NaoEfetivado, StatusRemessaEnum.Criado, dataPagamento],
      );

      const novos: IPendencia[] = await qr.query(
        `SELECT op."userId"::int AS "userId", NULL::int AS "agrupadoId", sum(op."valorGratuidade")::float AS valor
           FROM ordem_pagamento op
          WHERE op."ordemPagamentoAgrupadoGratuidadeId" IS NULL
            AND op."userId" IS NOT NULL AND op."valorGratuidade" > 0
            AND op."nomeConsorcio" = ANY($3)
            AND date_trunc('day', op."dataCaptura") BETWEEN $1::date AND $2::date
          GROUP BY op."userId"`,
        [dataInicio, dataFim, MODAIS_PENDENTES],
      );

      const porFavorecido = new Map<number, IPendencia[]>();
      for (const pendencia of [...antigos, ...novos]) {
        porFavorecido.set(pendencia.userId, [...(porFavorecido.get(pendencia.userId) ?? []), pendencia]);
      }

      const resultado: IAgruparGratuidadePendenteResult = { favorecidos: 0, ordensNovas: 0, agrupadosAntigos: 0, ignorados: 0 };
      for (const [userId, pendencias] of porFavorecido) {
        const [apto] = await qr.query(
          `SELECT id FROM "user" u
            WHERE u.id = $1 AND COALESCE(u.bloqueado, FALSE) = FALSE AND u."bankCode" IS NOT NULL
              AND COALESCE(u."bankAgency", '') <> '' AND COALESCE(u."bankAccount", '') <> ''
              AND COALESCE(u."bankAccountDigit", '') <> '' AND COALESCE(u."fullName", '') <> ''`,
          [userId],
        );
        const total = Math.round(pendencias.reduce((soma, p) => soma + p.valor * 100, 0)) / 100;
        if (!apto || !(total > 0)) {
          resultado.ignorados++;
          continue;
        }

        const paiId = await this.criarAgrupado(qr, userId, total, dataPagamento, pagadorId, null);
        const idsAntigos = pendencias.filter((p) => p.agrupadoId !== null).map((p) => p.agrupadoId);
        if (idsAntigos.length) {
          await qr.query(`UPDATE ordem_pagamento_agrupado SET "ordemPagamentoAgrupadoId" = $1 WHERE id = ANY($2::int[])`, [paiId, idsAntigos]);
          resultado.agrupadosAntigos += idsAntigos.length;
        }
        const novo = pendencias.find((p) => p.agrupadoId === null);
        if (novo) {
          const filhaId = await this.criarAgrupado(qr, userId, novo.valor, dataPagamento, pagadorId, paiId);
          const ligadas: unknown[] = await qr.query(
            `WITH ligadas AS (
               UPDATE ordem_pagamento SET "ordemPagamentoAgrupadoGratuidadeId" = $1
                WHERE "ordemPagamentoAgrupadoGratuidadeId" IS NULL AND "userId" = $2 AND "valorGratuidade" > 0
                  AND "nomeConsorcio" = ANY($5) AND date_trunc('day', "dataCaptura") BETWEEN $3::date AND $4::date
               RETURNING id)
             SELECT id FROM ligadas`,
            [filhaId, userId, dataInicio, dataFim, MODAIS_PENDENTES],
          );
          resultado.ordensNovas += ligadas.length;
        }
        resultado.favorecidos++;
      }
      return resultado;
    });
  }

  private async criarAgrupado(qr: QueryRunner, userId: number, valor: number, dataPagamento: string, pagadorId: number, paiId: number | null): Promise<number> {
    const [agrupado] = await qr.query(
      `INSERT INTO ordem_pagamento_agrupado (id, "dataPagamento", "valorTotal", "createdAt", "updatedAt", "pagadorId", "ordemPagamentoAgrupadoId")
       VALUES (nextval('ordem_pagamento_agrupado_id_seq'), $1::date, $2, now(), now(), $3, $4) RETURNING id`,
      [dataPagamento, valor, pagadorId, paiId],
    );
    await qr.query(
      `INSERT INTO ordem_pagamento_agrupado_historico
         (id, "ordemPagamentoAgrupadoId", "dataReferencia", "userBankAccountDigit", "userBankAccount", "userBankAgency", "userBankCode", "userBankAccountType", "statusRemessa")
       SELECT nextval('ordem_pagamento_agrupado_historico_id_seq'), $1, now(), u."bankAccountDigit", u."bankAccount", u."bankAgency",
              u."bankCode"::varchar, COALESCE(u."bankAccountType", 'corrente'), $3
         FROM "user" u WHERE u.id = $2`,
      [agrupado.id, userId, StatusRemessaEnum.Criado],
    );
    return Number(agrupado.id);
  }

  async consultarRemessaAberta(): Promise<IRemessaGratuidadeAberta> {
    const pai = `(SELECT h."ordemPagamentoAgrupadoId" FROM ordem_pagamento_agrupado_historico h WHERE h.id = da."ordemPagamentoAgrupadoHistoricoId")`;
    const [linha] = await this.dataSource.query(
      `SELECT (SELECT count(*) FROM header_arquivo
                WHERE status = '${HeaderArquivoStatus._2_remessaGerado}' AND "remessaName" = '${HeaderName.GRATUIDADE_PENDENTE}')::int AS arquivos,
              count(da.id) FILTER (WHERE ${ehPaiPendente(pai)})::int AS pendentes,
              count(da.id) FILTER (WHERE NOT ${ehPaiPendente(pai)})::int AS outros
         FROM ${detalhesEmAberto}`,
    );
    return linha;
  }

  /** Gratuidade pendente preparada e ainda não enviada ao banco. */
  async listarPreparados(): Promise<IPagamentoPendentePreparado[]> {
    return this.dataSource.query(
      `SELECT da.id::int AS "detalheAId", string_agg(DISTINCT o."nomeConsorcio", ', ') AS "nomeConsorcio",
              max(u."fullName") AS "nomeUsuario", p."valorTotal"::float AS "valorAgrupado", da."valorLancamento"::float AS "valorBi"
         FROM ${detalhesEmAberto}
         JOIN ordem_pagamento_agrupado_historico h ON h.id = da."ordemPagamentoAgrupadoHistoricoId"
         JOIN ordem_pagamento_agrupado p ON p.id = h."ordemPagamentoAgrupadoId"
         JOIN ordem_pagamento_agrupado f ON f."ordemPagamentoAgrupadoId" = p.id
         JOIN ordem_pagamento o ON o."ordemPagamentoAgrupadoGratuidadeId" = f.id
         LEFT JOIN "user" u ON u.id = o."userId"
        GROUP BY da.id, p."valorTotal", da."valorLancamento"
        ORDER BY "nomeConsorcio", "nomeUsuario"`,
    );
  }

  /** Dia a dia (data de captura) da gratuidade somada no agrupamento pendente. */
  async detalharPorDia(detalheAId: number): Promise<IDetalhamentoPorDia[]> {
    return this.dataSource.query(
      `SELECT date_trunc('day', o."dataCaptura")::date AS "data", sum(o."valorGratuidade")::float AS "valor",
              count(*)::int AS "quantidade", o."userId" AS "userId"
         FROM detalhe_a da
         JOIN ordem_pagamento_agrupado_historico h ON h.id = da."ordemPagamentoAgrupadoHistoricoId"
         JOIN ordem_pagamento_agrupado f ON f."ordemPagamentoAgrupadoId" = h."ordemPagamentoAgrupadoId"
         JOIN ordem_pagamento o ON o."ordemPagamentoAgrupadoGratuidadeId" = f.id
        WHERE da.id = $1
        GROUP BY 1, o."userId"
        ORDER BY 1`,
      [detalheAId],
    );
  }

  /**
   * Desfaz o que foi agrupado e ainda não foi enviado: apaga detalhes, os pais e as filhas criadas para ordens nunca
   * agrupadas (as ordens voltam a ficar soltas); os agrupados antigos só deixam de ter pai.
   */
  async limparPreparo(dataPagamento: string, pagadorId: number): Promise<ILimparPreparoResult> {
    return this.transacao(async (qr) => {
      const pais: { id: number; dataPagamento: string }[] = await qr.query(
        `SELECT a.id::int AS id, to_char(a."dataPagamento"::date, 'YYYY-MM-DD') AS "dataPagamento"
           FROM ordem_pagamento_agrupado a
          WHERE a."pagadorId" = $2 AND ${ehPaiPendente('a.id')}
            AND (a."dataPagamento"::date = $1::date
                 OR EXISTS (SELECT 1 FROM ${detalhesEmAberto}
                              JOIN ordem_pagamento_agrupado_historico h ON h.id = da."ordemPagamentoAgrupadoHistoricoId"
                             WHERE h."ordemPagamentoAgrupadoId" = a.id))
            AND NOT EXISTS (SELECT 1 FROM ordem_pagamento_agrupado_historico h
                             WHERE h."ordemPagamentoAgrupadoId" = a.id AND h."statusRemessa" NOT IN ($3, $4))
            AND NOT EXISTS (SELECT 1 FROM ordem_pagamento_agrupado_historico h
                              JOIN detalhe_a d ON d."ordemPagamentoAgrupadoHistoricoId" = h.id
                              JOIN header_lote l ON l.id = d."headerLoteId"
                              JOIN header_arquivo q ON q.id = l."headerArquivoId"
                             WHERE h."ordemPagamentoAgrupadoId" = a.id AND q.status <> '${HeaderArquivoStatus._2_remessaGerado}')`,
        [dataPagamento, pagadorId, StatusRemessaEnum.Criado, StatusRemessaEnum.PreparadoParaEnvio],
      );
      const paiIds = pais.map((p) => p.id);
      if (!paiIds.length) return { gruposRemovidos: 0, ordensDesvinculadas: 0 };

      const detalhes: { id: number; headerLoteId: number; headerArquivoId: number }[] = await qr.query(
        `SELECT d.id::int AS id, l.id::int AS "headerLoteId", l."headerArquivoId"::int AS "headerArquivoId"
           FROM detalhe_a d
           JOIN ordem_pagamento_agrupado_historico h ON h.id = d."ordemPagamentoAgrupadoHistoricoId"
           JOIN header_lote l ON l.id = d."headerLoteId"
          WHERE h."ordemPagamentoAgrupadoId" = ANY($1::int[])`,
        [paiIds],
      );
      const detalheIds = detalhes.map((d) => d.id);
      if (detalheIds.length) {
        await qr.query(`DELETE FROM detalhe_a_valor_lancamento_auditoria WHERE "detalheAId" = ANY($1::int[])`, [detalheIds]);
        await qr.query(`DELETE FROM detalhe_b WHERE "detalheAId" = ANY($1::int[])`, [detalheIds]);
        await qr.query(`DELETE FROM detalhe_a WHERE id = ANY($1::int[])`, [detalheIds]);
      }

      // Filha criada por este preparo: mesma data do pai, nunca teve pagamento e o histórico continua "Criado".
      const criadas: { id: number }[] = await qr.query(
        `SELECT f.id::int AS id FROM ordem_pagamento_agrupado f
           JOIN ordem_pagamento_agrupado p ON p.id = f."ordemPagamentoAgrupadoId"
          WHERE p.id = ANY($1::int[]) AND f."dataPagamento"::date = p."dataPagamento"::date
            AND NOT EXISTS (SELECT 1 FROM ordem_pagamento_agrupado_historico h JOIN detalhe_a d ON d."ordemPagamentoAgrupadoHistoricoId" = h.id
                             WHERE h."ordemPagamentoAgrupadoId" = f.id)
            AND NOT EXISTS (SELECT 1 FROM ordem_pagamento_agrupado_historico h WHERE h."ordemPagamentoAgrupadoId" = f.id AND h."statusRemessa" <> $2)`,
        [paiIds, StatusRemessaEnum.Criado],
      );
      const criadaIds = criadas.map((c) => c.id);
      let desvinculadas: unknown[] = [];
      if (criadaIds.length) {
        desvinculadas = await qr.query(
          `WITH soltas AS (
             UPDATE ordem_pagamento SET "ordemPagamentoAgrupadoGratuidadeId" = NULL
              WHERE "ordemPagamentoAgrupadoGratuidadeId" = ANY($1::int[]) RETURNING id)
           SELECT id FROM soltas`,
          [criadaIds],
        );
      }
      await qr.query(`UPDATE ordem_pagamento_agrupado SET "ordemPagamentoAgrupadoId" = NULL WHERE "ordemPagamentoAgrupadoId" = ANY($1::int[])`, [paiIds]);
      const apagar = [...paiIds, ...criadaIds];
      await qr.query(`DELETE FROM ordem_pagamento_agrupado_historico WHERE "ordemPagamentoAgrupadoId" = ANY($1::int[])`, [apagar]);
      await qr.query(`DELETE FROM ordem_pagamento_agrupado WHERE id = ANY($1::int[])`, [apagar]);

      for (const loteId of [...new Set(detalhes.map((d) => d.headerLoteId))]) {
        await qr.query(`DELETE FROM header_lote WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM detalhe_a WHERE "headerLoteId" = $1)`, [loteId]);
      }
      for (const arquivoId of [...new Set(detalhes.map((d) => d.headerArquivoId))]) {
        await qr.query(`DELETE FROM header_arquivo WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM header_lote WHERE "headerArquivoId" = $1)`, [arquivoId]);
      }

      return { gruposRemovidos: paiIds.length, ordensDesvinculadas: desvinculadas.length };
    });
  }

  private async transacao<T>(fn: (qr: QueryRunner) => Promise<T>): Promise<T> {
    const qr = this.dataSource.createQueryRunner();
    await qr.connect();
    await qr.startTransaction();
    try {
      const resultado = await fn(qr);
      await qr.commitTransaction();
      return resultado;
    } catch (error) {
      await qr.rollbackTransaction();
      throw error;
    } finally {
      await qr.release();
    }
  }
}
