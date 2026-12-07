import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { CONSORCIOS_BILHETAGEM, MODAIS_BILHETAGEM, PAGADOR_ID_POR_CONTA, sqlNormalizarGrupo } from '../service/dashboard-pagamentos.utils';
import { ContaProximoPagamento, LinhaDescontoGrupo, LinhaPagador, LinhaValorCiclo, SituacaoPagamentoCiclo } from '../service/proximo-pagamento.utils';

/** Payment cycle as `YYYY-MM-DD` days (inclusive). */
export interface FiltroCiclo {
  dataInicio: string;
  dataFim: string;
}

/**
 * Capture window used only to reach the `idx_op_data_captura_date` index: a day's orders are captured on that day or
 * later (in 2026 never before, and at most one day later, holidays included). The filter that counts is `dataOrdem`.
 * Orders without `dataCaptura` (48 in 2026, from January and August, all already grouped) are left out.
 */
export const DIAS_FOLGA_CAPTURA = 7;

/** Upper-case names accepted in `nomeConsorcio` for Bilhetagem; `MOBI-Rio BUM` counts as MobiRio. */
const NOMES_BILHETAGEM = [...CONSORCIOS_BILHETAGEM, ...MODAIS_BILHETAGEM, 'MOBI-Rio BUM'].map((n) => n.toUpperCase());
const NOMES_MODAIS = MODAIS_BILHETAGEM.map((n) => n.toUpperCase());

const FILTRO_CICLO = `op."dataCaptura"::date BETWEEN $1::date AND ($2::date + ${DIAS_FOLGA_CAPTURA})
        AND op."dataOrdem" BETWEEN $1::date AND $2::date`;

/**
 * Queries of the "Próximo pagamento" view: how much each paying account needs for a cycle's payment.
 * The amount is the sum of the cycle's orders, not of the OPAs: on the eve only the modais are grouped (the
 * consórcios are grouped on payment day), and the orders' sum matches the next day's OPAs.
 */
@Injectable()
export class ProximoPagamentoRepository {
  constructor(private readonly dataSource: DataSource) {}

  /** Bilhetagem: `valor` of consórcios and modais. CETT: `valorGratuidade` of the modais. */
  async valoresDoCiclo(ciclo: FiltroCiclo): Promise<LinhaValorCiclo[]> {
    const grupo = sqlNormalizarGrupo('op."nomeConsorcio"');
    const sql = `
      SELECT 'bilhetagem' AS conta,
             ${grupo} AS grupo,
             SUM(op.valor) AS total,
             SUM(op.valor) FILTER (WHERE op."ordemPagamentoAgrupadoId" IS NOT NULL) AS agrupado,
             COUNT(*) AS ordens
      FROM ordem_pagamento op
      WHERE ${FILTRO_CICLO}
        AND UPPER(TRIM(op."nomeConsorcio")) = ANY($3::text[])
      GROUP BY 2
      UNION ALL
      SELECT 'cett' AS conta,
             ${grupo} AS grupo,
             SUM(op."valorGratuidade") AS total,
             SUM(op."valorGratuidade") FILTER (WHERE op."ordemPagamentoAgrupadoGratuidadeId" IS NOT NULL) AS agrupado,
             COUNT(*) AS ordens
      FROM ordem_pagamento op
      WHERE ${FILTRO_CICLO}
        AND op."valorGratuidade" IS NOT NULL
        AND UPPER(TRIM(op."nomeConsorcio")) = ANY($4::text[])
      GROUP BY 2`;
    return this.dataSource.query(sql, [ciclo.dataInicio, ciclo.dataFim, NOMES_BILHETAGEM, NOMES_MODAIS]);
  }

  /**
   * Payment date written on the cycle's Bilhetagem OPAs, and whether any of them was already sent to the bank.
   * The modais are grouped during the cycle, so the date exists from the first day; on holidays it differs from the
   * computed one (17–19/11/2026 was written as 23/11). The most frequent date is used so a resent OPA does not move it.
   */
  async situacaoDoCiclo(ciclo: FiltroCiclo): Promise<SituacaoPagamentoCiclo> {
    const sql = `
      WITH opas AS (
        SELECT DISTINCT opa.id, opa."dataPagamento"::date AS data_pagamento
        FROM ordem_pagamento op
        JOIN ordem_pagamento_agrupado opa ON opa.id = op."ordemPagamentoAgrupadoId"
        WHERE ${FILTRO_CICLO}
          AND opa."pagadorId" = $3
      )
      SELECT (SELECT mode() WITHIN GROUP (ORDER BY data_pagamento) FROM opas)::text AS "dataPagamento",
             EXISTS (
               SELECT 1
               FROM ordem_pagamento_agrupado_historico h
               JOIN opas ON opas.id = h."ordemPagamentoAgrupadoId"
               WHERE h."statusRemessa" >= 1
             ) AS remetido`;
    const [linha] = await this.dataSource.query(sql, [ciclo.dataInicio, ciclo.dataFim, PAGADOR_ID_POR_CONTA.bilhetagem]);
    return { dataPagamento: linha?.dataPagamento ?? null, remetido: Boolean(linha?.remetido) };
  }

  async pagadores(ids: number[]): Promise<LinhaPagador[]> {
    return this.dataSource.query(`SELECT id, "nomeEmpresa", agencia, "dvAgencia", conta, "dvConta" FROM pagador WHERE id = ANY($1::int[]) ORDER BY id`, [ids]);
  }

  /** Discount valid in the cycle starting on `dataInicio`: per group, the newest row with `vigente_desde <= dataInicio`. */
  async descontosVigentes(dataInicio: string): Promise<LinhaDescontoGrupo[]> {
    return this.dataSource.query(
      `SELECT DISTINCT ON (d.conta, d.grupo)
              d.conta, d.grupo, d.percentual::text AS percentual, d.vigente_desde::text AS "vigenteDesde",
              d.created_at AS "alteradoEm", u."fullName" AS "alteradoPor"
         FROM desconto_grupo_pagamento d
         LEFT JOIN "user" u ON u.id = d.created_by
        WHERE d.vigente_desde <= $1::date
        ORDER BY d.conta, d.grupo, d.vigente_desde DESC, d.id DESC`,
      [dataInicio],
    );
  }

  /** Appends a discount row (history is never updated). Percent 0 ends the discount from `vigenteDesde` on. */
  async inserirDesconto(desconto: {
    conta: ContaProximoPagamento;
    grupo: string;
    percentual: number;
    vigenteDesde: string;
    valorBase: number;
    valorFinal: number;
    usuarioId: number | null;
  }): Promise<void> {
    await this.dataSource.query(
      `INSERT INTO desconto_grupo_pagamento (conta, grupo, percentual, vigente_desde, valor_base, valor_final, created_by)
       VALUES ($1, $2, $3, $4::date, $5, $6, $7)`,
      [desconto.conta, desconto.grupo, desconto.percentual.toFixed(12), desconto.vigenteDesde, desconto.valorBase, desconto.valorFinal, desconto.usuarioId],
    );
  }
}
