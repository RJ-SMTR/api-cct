import { Injectable } from '@nestjs/common';
import { DataSource, QueryRunner } from 'typeorm';
import { StatusRemessaEnum } from 'src/cnab/enums/novo-remessa/status-remessa.enum';
import { HeaderArquivoStatus, HeaderName } from 'src/cnab/enums/pagamento/header-arquivo-status.enum';
import type { IPagamentoUnicoLinha } from '../service/pagamento-unico.utils';

export interface IPagamentoUnicoPreparado {
  detalheAId: number;
  nsa: number;
  nomeUsuario: string;
  nomeConsorcio: string;
  dataOrdem: string;
  valorOrdem: number;
  valorRemessa: number;
  banco: string | null;
  agencia: string | null;
  conta: string | null;
}

export interface IRemessaAberta {
  /** Arquivos MODAL preparados e ainda não enviados. */
  arquivos: number;
  pagamentosUnicos: number;
  outrosPagamentos: number;
}

export interface ILimparPagamentoUnicoResult {
  gruposRemovidos: number;
  linhasDevolvidas: number;
  copiasRemovidas: number;
}

const MARCADOR_REPAGAMENTO = 'STUC_REPAG';
const MARCADOR_DESFEITO = 'STUC_DESFEITO';

/** `idOrdemPagamento` numérico é o id do agrupado; qualquer outro texto é uma linha ainda não agrupada. */
const joinAgrupado = (linha: string, agrupado: string) =>
  `${agrupado}.id = CASE WHEN ${linha}."idOrdemPagamento" ~ '^[0-9]+$' THEN ${linha}."idOrdemPagamento"::int END`;

const ultimoHistorico = (agrupado: string) => `
  SELECT h."statusRemessa", h."motivoStatusRemessa" FROM ordem_pagamento_agrupado_historico h
   WHERE h."ordemPagamentoAgrupadoId" = ${agrupado}.id
   ORDER BY h."dataReferencia" DESC, h.id DESC LIMIT 1`;

/** Linhas de `ordem_pagamento_unico` ligadas a um detalhe A (por meio do histórico do agrupado). */
const unicoDoDetalhe = `
  SELECT 1 FROM ordem_pagamento_agrupado_historico h
    JOIN ordem_pagamento_unico u ON u."idOrdemPagamento" = h."ordemPagamentoAgrupadoId"::text
   WHERE h.id = da."ordemPagamentoAgrupadoHistoricoId"`;

const detalhesEmAberto = `
  detalhe_a da
  JOIN header_lote hl ON hl.id = da."headerLoteId"
  JOIN header_arquivo ha ON ha.id = hl."headerArquivoId"
   AND ha.status = '${HeaderArquivoStatus._2_remessaGerado}' AND ha."remessaName" = '${HeaderName.MODAL}'`;

@Injectable()
export class PagamentoUnicoRepository {
  constructor(private readonly dataSource: DataSource) {}

  /** Todas as linhas do período (datas 'YYYY-MM-DD'), inclusive as pagas. Só leitura. */
  async listarLinhas(dataInicio: string, dataFim: string): Promise<IPagamentoUnicoLinha[]> {
    return this.dataSource.query(
      `SELECT u.id, u.operadora, u."operadoraCpfCnpj" AS "cpfCnpj", u."idOperadora", u.consorcio,
              to_char(u."dataOrdem"::date, 'YYYY-MM-DD') AS "dataOrdem",
              COALESCE(u."valorTotalTransacaoLiquido", 0)::float AS valor,
              a.id::int AS "agrupadoId", a."ordemPagamentoAgrupadoId"::int AS "agrupadoPaiId",
              to_char(a."dataPagamento"::date, 'YYYY-MM-DD') AS "dataPagamento",
              h."statusRemessa"::int AS status, h."motivoStatusRemessa" AS motivo,
              EXISTS (SELECT 1 FROM ordem_pagamento_agrupado_historico x
                        JOIN detalhe_a d ON d."ordemPagamentoAgrupadoHistoricoId" = x.id
                       WHERE x."ordemPagamentoAgrupadoId" = a.id) AS "temDetalhe",
              c.cadastros, c.bloqueado, c."semDadosBancarios", c."usuarioCpfId",
              COALESCE(
                (SELECT p.id FROM "user" p WHERE p."permitCode" = u."idOperadora" ORDER BY p.id LIMIT 1),
                (SELECT y.user_id FROM user_permit_code_history y WHERE y.permit_code = u."idOperadora" LIMIT 1)
              )::int AS "usuarioCodigoId",
              CASE WHEN h."statusRemessa" = $3 THEN EXISTS (
                SELECT 1 FROM ordem_pagamento_unico v
                  LEFT JOIN ordem_pagamento_agrupado va ON ${joinAgrupado('v', 'va')}
                  LEFT JOIN LATERAL (${ultimoHistorico('va')}) vh ON TRUE
                 WHERE v.id <> u.id AND v."idOperadora" = u."idOperadora" AND v."dataOrdem" = u."dataOrdem"
                   AND v.consorcio IS NOT DISTINCT FROM u.consorcio
                   AND vh."statusRemessa" IS DISTINCT FROM $3
              ) ELSE FALSE END AS "temIrmaAtiva"
         FROM ordem_pagamento_unico u
         LEFT JOIN ordem_pagamento_agrupado a ON ${joinAgrupado('u', 'a')}
         LEFT JOIN LATERAL (${ultimoHistorico('a')}) h ON TRUE
         LEFT JOIN LATERAL (
           SELECT count(*)::int AS cadastros,
                  COALESCE(bool_or(s.bloqueado IS TRUE), FALSE) AS bloqueado,
                  COALESCE(bool_or(s."bankAccount" IS NULL OR s."bankAgency" IS NULL
                                   OR s."bankCode" IS NULL OR s."bankAccountDigit" IS NULL), FALSE) AS "semDadosBancarios",
                  min(s.id)::int AS "usuarioCpfId"
             FROM "user" s WHERE s."cpfCnpj" = u."operadoraCpfCnpj"
         ) c ON TRUE
        WHERE u."dataOrdem"::date BETWEEN $1::date AND $2::date
        ORDER BY u.operadora, u.id`,
      [dataInicio, dataFim, StatusRemessaEnum.NaoEfetivado],
    );
  }

  /**
   * Em uma única transação: copia as rejeitadas escolhidas como linhas novas, chama a procedure (que agrupa tudo que
   * está sem agrupamento no período) e liga o agrupado rejeitado ao novo, para o retorno marcar o antigo como pago.
   */
  async agrupar(dataInicio: string, dataFim: string, dataPagamento: string, pagadorId: number, rejeitadosIds: number[]): Promise<void> {
    await this.transacao(async (qr) => {
      const copias: { origemId: number; copiaId: number }[] = [];
      if (rejeitadosIds.length) {
        // Colunas lidas do catálogo: a tabela não tem entidade nem migration no projeto. O id fica por conta do banco.
        const colunas: { nome: string }[] = await qr.query(
          `SELECT quote_ident(column_name) AS nome FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'ordem_pagamento_unico' AND column_name <> 'id'
            ORDER BY ordinal_position`,
        );
        const destino = colunas.map((c) => c.nome).join(', ');
        const origem = colunas.map((c) => (c.nome === '"idOrdemPagamento"' ? `'${MARCADOR_REPAGAMENTO}'` : c.nome)).join(', ');
        for (const origemId of rejeitadosIds) {
          const [copia] = await qr.query(
            `INSERT INTO public.ordem_pagamento_unico (${destino})
             SELECT ${origem} FROM public.ordem_pagamento_unico WHERE id = $1 RETURNING id`,
            [origemId],
          );
          copias.push({ origemId, copiaId: Number(copia.id) });
        }
      }

      // Sempre com o schema: existe uma versão antiga em `public_old` que reagrupa também o que já foi pago.
      await qr.query(`CALL public.p_agrupar_ordem_pagamento_unico($1::date, $2::date, $3::date, $4::int)`, [dataInicio, dataFim, dataPagamento, pagadorId]);

      for (const { origemId, copiaId } of copias) {
        const ligados = await qr.query(
          `WITH ligado AS (
             UPDATE ordem_pagamento_agrupado a SET "ordemPagamentoAgrupadoId" = c."idOrdemPagamento"::int
               FROM ordem_pagamento_unico o, ordem_pagamento_unico c
              WHERE o.id = $1 AND c.id = $2 AND a.id::text = o."idOrdemPagamento"
                AND c."idOrdemPagamento" ~ '^[0-9]+$' AND a."ordemPagamentoAgrupadoId" IS NULL
             RETURNING a.id)
           SELECT id FROM ligado`,
          [origemId, copiaId],
        );
        if (ligados.length !== 1) {
          throw new Error(`Não foi possível agrupar a nova tentativa da linha ${origemId}. Nada foi gravado.`);
        }
      }

      // A procedure não grava o tipo de conta (poupança Caixa) no histórico.
      await qr.query(
        `UPDATE ordem_pagamento_agrupado_historico h SET "userBankAccountType" = s."bankAccountType"
           FROM ordem_pagamento_agrupado a
           JOIN ordem_pagamento_unico u ON u."idOrdemPagamento" = a.id::text
           JOIN "user" s ON s."cpfCnpj" = u."operadoraCpfCnpj"
          WHERE h."ordemPagamentoAgrupadoId" = a.id AND h."statusRemessa" = $3 AND a."dataPagamento"::date = $4::date
            AND u."dataOrdem"::date BETWEEN $1::date AND $2::date`,
        [dataInicio, dataFim, StatusRemessaEnum.Criado, dataPagamento],
      );
    });
  }

  async consultarRemessaAberta(): Promise<IRemessaAberta> {
    const [linha] = await this.dataSource.query(
      `SELECT (SELECT count(*) FROM header_arquivo
                WHERE status = '${HeaderArquivoStatus._2_remessaGerado}' AND "remessaName" = '${HeaderName.MODAL}')::int AS arquivos,
              count(da.id) FILTER (WHERE EXISTS (${unicoDoDetalhe}))::int AS "pagamentosUnicos",
              count(da.id) FILTER (WHERE NOT EXISTS (${unicoDoDetalhe}))::int AS "outrosPagamentos"
         FROM ${detalhesEmAberto}`,
    );
    return linha;
  }

  /** Pagamentos únicos preparados e ainda não enviados ao banco. */
  async listarPreparados(): Promise<IPagamentoUnicoPreparado[]> {
    return this.dataSource.query(
      `SELECT da.id::int AS "detalheAId", ha.nsa::int AS nsa,
              string_agg(DISTINCT u.operadora, ', ') AS "nomeUsuario",
              string_agg(DISTINCT u.consorcio, ', ') AS "nomeConsorcio",
              to_char(min(u."dataOrdem"::date), 'YYYY-MM-DD') AS "dataOrdem",
              sum(u."valorTotalTransacaoLiquido")::float AS "valorOrdem",
              da."valorLancamento"::float AS "valorRemessa",
              h."userBankCode"::text AS banco, h."userBankAgency" AS agencia,
              h."userBankAccount" || '-' || h."userBankAccountDigit" AS conta
         FROM ${detalhesEmAberto}
         JOIN ordem_pagamento_agrupado_historico h ON h.id = da."ordemPagamentoAgrupadoHistoricoId"
         JOIN ordem_pagamento_unico u ON u."idOrdemPagamento" = h."ordemPagamentoAgrupadoId"::text
        GROUP BY da.id, ha.nsa, h."userBankCode", h."userBankAgency", h."userBankAccount", h."userBankAccountDigit"
        ORDER BY "nomeUsuario"`,
    );
  }

  /**
   * Desfaz o que foi agrupado hoje e ainda não foi enviado: apaga detalhes, históricos e agrupados, remove as cópias
   * de rejeitadas (soltando o agrupado antigo) e devolve as demais linhas para "não agrupada".
   */
  async limparPreparo(dataPagamento: string, pagadorId: number): Promise<ILimparPagamentoUnicoResult> {
    return this.transacao(async (qr) => {
      const grupos: { id: number }[] = await qr.query(
        `SELECT a.id::int AS id FROM ordem_pagamento_agrupado a
          WHERE a."pagadorId" = $2
            -- de hoje, ou de outro dia que ficou preparado em um arquivo ainda não enviado
            AND (a."dataPagamento"::date = $1::date
                 OR EXISTS (SELECT 1 FROM ${detalhesEmAberto}
                              JOIN ordem_pagamento_agrupado_historico h ON h.id = da."ordemPagamentoAgrupadoHistoricoId"
                             WHERE h."ordemPagamentoAgrupadoId" = a.id))
            AND EXISTS (SELECT 1 FROM ordem_pagamento_unico u WHERE u."idOrdemPagamento" = a.id::text)
            AND NOT EXISTS (SELECT 1 FROM ordem_pagamento_agrupado_historico h
                             WHERE h."ordemPagamentoAgrupadoId" = a.id AND h."statusRemessa" NOT IN ($3, $4))
            AND NOT EXISTS (SELECT 1 FROM ordem_pagamento_agrupado_historico h
                              JOIN detalhe_a da ON da."ordemPagamentoAgrupadoHistoricoId" = h.id
                              JOIN header_lote hl ON hl.id = da."headerLoteId"
                              JOIN header_arquivo ha ON ha.id = hl."headerArquivoId"
                             WHERE h."ordemPagamentoAgrupadoId" = a.id AND ha.status <> '${HeaderArquivoStatus._2_remessaGerado}')`,
        [dataPagamento, pagadorId, StatusRemessaEnum.Criado, StatusRemessaEnum.PreparadoParaEnvio],
      );
      const ids = grupos.map((g) => g.id);
      if (!ids.length) return { gruposRemovidos: 0, linhasDevolvidas: 0, copiasRemovidas: 0 };

      const detalhes: { id: number; headerLoteId: number; headerArquivoId: number }[] = await qr.query(
        `SELECT da.id::int AS id, hl.id::int AS "headerLoteId", hl."headerArquivoId"::int AS "headerArquivoId"
           FROM detalhe_a da
           JOIN ordem_pagamento_agrupado_historico h ON h.id = da."ordemPagamentoAgrupadoHistoricoId"
           JOIN header_lote hl ON hl.id = da."headerLoteId"
          WHERE h."ordemPagamentoAgrupadoId" = ANY($1::int[])`,
        [ids],
      );
      const detalheIds = detalhes.map((d) => d.id);
      if (detalheIds.length) {
        await qr.query(`DELETE FROM detalhe_a_valor_lancamento_auditoria WHERE "detalheAId" = ANY($1::int[])`, [detalheIds]);
        await qr.query(`DELETE FROM detalhe_b WHERE "detalheAId" = ANY($1::int[])`, [detalheIds]);
        await qr.query(`DELETE FROM detalhe_a WHERE id = ANY($1::int[])`, [detalheIds]);
      }

      // Cópia = linha de um grupo novo que tem como filho um rejeitado com linha do mesmo código, data e consórcio.
      const copias: { id: number }[] = await qr.query(
        `WITH apagadas AS (
           DELETE FROM ordem_pagamento_unico c
            USING ordem_pagamento_agrupado filho, ordem_pagamento_unico o
            WHERE filho."ordemPagamentoAgrupadoId" = ANY($1::int[])
              AND c."idOrdemPagamento" = filho."ordemPagamentoAgrupadoId"::text
              AND o."idOrdemPagamento" = filho.id::text
              AND o."idOperadora" = c."idOperadora" AND o."dataOrdem" = c."dataOrdem"
              AND o.consorcio IS NOT DISTINCT FROM c.consorcio
           RETURNING c.id)
         SELECT id FROM apagadas`,
        [ids],
      );
      await qr.query(`UPDATE ordem_pagamento_agrupado SET "ordemPagamentoAgrupadoId" = NULL WHERE "ordemPagamentoAgrupadoId" = ANY($1::int[])`, [ids]);
      const devolvidas: { id: number }[] = await qr.query(
        `WITH soltas AS (
           UPDATE ordem_pagamento_unico SET "idOrdemPagamento" = '${MARCADOR_DESFEITO}'
            WHERE "idOrdemPagamento" = ANY($1::text[]) RETURNING id)
         SELECT id FROM soltas`,
        [ids.map(String)],
      );
      await qr.query(`DELETE FROM ordem_pagamento_agrupado_historico WHERE "ordemPagamentoAgrupadoId" = ANY($1::int[])`, [ids]);
      await qr.query(`DELETE FROM ordem_pagamento_agrupado WHERE id = ANY($1::int[])`, [ids]);

      for (const loteId of [...new Set(detalhes.map((d) => d.headerLoteId))]) {
        await qr.query(`DELETE FROM header_lote WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM detalhe_a WHERE "headerLoteId" = $1)`, [loteId]);
      }
      for (const arquivoId of [...new Set(detalhes.map((d) => d.headerArquivoId))]) {
        await qr.query(`DELETE FROM header_arquivo WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM header_lote WHERE "headerArquivoId" = $1)`, [arquivoId]);
      }

      return { gruposRemovidos: ids.length, linhasDevolvidas: devolvidas.length, copiasRemovidas: copias.length };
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
