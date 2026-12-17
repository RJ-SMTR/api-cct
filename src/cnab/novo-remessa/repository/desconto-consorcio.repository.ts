import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { sqlNormalizarGrupo } from '../service/dashboard-pagamentos.utils';
import { EfeitoDesconto, FormaDesconto, ParcelaAgrupado, centavos } from '../service/desconto-consorcio.utils';
import { DescontoAplicadoCiclo } from '../service/proximo-pagamento.utils';
import { DIAS_FOLGA_CAPTURA } from './proximo-pagamento.repository';
import { agrupadoPreparado } from './agrupado-preparado.sql';
import { semPagamentoEnviado } from './sem-pagamento-enviado.sql';

/** Version of a discount. Cycles are identified by their first day (`YYYY-MM-DD`). */
export interface VersaoDesconto {
  id: number;
  descontoId: number;
  consorcio: string;
  efeito: EfeitoDesconto;
  forma: FormaDesconto;
  quantia: string;
  descritivo: string;
  cicloInicio: string;
  cicloFim: string | null;
  encerrado: boolean;
  criadoEm: Date;
  criadoPor: string | null;
}

export interface NovaVersaoDesconto {
  /** Null creates a discount; otherwise adds a version to it. */
  descontoId: number | null;
  consorcio: string;
  efeito: EfeitoDesconto;
  forma: FormaDesconto;
  quantia: string | number;
  descritivo: string;
  cicloInicio: string;
  cicloFim: string | null;
  encerrado: boolean;
  usuarioId: number | null;
}

export interface DescontoAplicado {
  /** Id of the version. */
  id: number;
  agrupadoId: number;
  cicloInicio: string;
  /** R$. */
  valor: number;
}

const COLUNAS = `d.id, d.desconto_id AS "descontoId", d.consorcio, d.efeito, d.forma, d.quantia::text AS quantia, d.descritivo,
  d.ciclo_inicio::text AS "cicloInicio", d.ciclo_fim::text AS "cicloFim", d.encerrado, d.criado_em AS "criadoEm", u."fullName" AS "criadoPor"`;
const ORIGEM = `public.desconto_consorcio d LEFT JOIN public."user" u ON u.id = d.criado_por`;

/** Discounts by consortium (Pagamentos > Descontos). Versions are only inserted, never updated. */
@Injectable()
export class DescontoConsorcioRepository {
  constructor(private readonly dataSource: DataSource) {}

  /** Discounts valid in a cycle: the newest version already started, unless it is ended or past its last cycle. */
  async vigentes(cicloInicio: string): Promise<VersaoDesconto[]> {
    return this.dataSource.query(
      `SELECT * FROM (
         SELECT DISTINCT ON (d.desconto_id) ${COLUNAS}
           FROM ${ORIGEM}
          WHERE d.ciclo_inicio <= $1::date
          ORDER BY d.desconto_id, d.id DESC
       ) v
       WHERE NOT v.encerrado AND (v."cicloFim" IS NULL OR v."cicloFim"::date >= $1::date)
       ORDER BY v.consorcio, v."descontoId"`,
      [cicloInicio],
    );
  }

  /** Newest version of every discount. */
  async ultimasVersoes(): Promise<VersaoDesconto[]> {
    return this.dataSource.query(
      `SELECT * FROM (SELECT DISTINCT ON (d.desconto_id) ${COLUNAS} FROM ${ORIGEM} ORDER BY d.desconto_id, d.id DESC) v
       ORDER BY v.consorcio, v."descontoId"`,
    );
  }

  /** Versions of a discount, newest first. */
  async versoes(descontoId: number): Promise<VersaoDesconto[]> {
    return this.dataSource.query(`SELECT ${COLUNAS} FROM ${ORIGEM} WHERE d.desconto_id = $1 ORDER BY d.id DESC`, [descontoId]);
  }

  async inserir(versao: NovaVersaoDesconto): Promise<VersaoDesconto> {
    const [linha] = await this.dataSource.query(
      `WITH novo AS (SELECT nextval(pg_get_serial_sequence('public.desconto_consorcio', 'id')) AS id),
       d AS (
         INSERT INTO public.desconto_consorcio
           (id, desconto_id, consorcio, efeito, forma, quantia, descritivo, ciclo_inicio, ciclo_fim, encerrado, criado_por)
         SELECT novo.id, COALESCE($1::integer, novo.id), $2, $3, $4, $5::numeric, $6, $7::date, $8::date, $9, $10::integer FROM novo
         RETURNING *
       )
       SELECT ${COLUNAS} FROM d LEFT JOIN public."user" u ON u.id = d.criado_por`,
      [versao.descontoId, versao.consorcio, versao.efeito, versao.forma, versao.quantia, versao.descritivo, versao.cicloInicio, versao.cicloFim, versao.encerrado, versao.usuarioId],
    );
    return linha;
  }

  /**
   * Whether the consortium has a payment already sent to the bank with orders between the two days (`ate` null: no end).
   * `dataCaptura` is filtered only to reach its index; the cycle is given by `dataOrdem`.
   */
  async temPagamentoEnviado(consorcio: string, de: string, ate: string | null): Promise<boolean> {
    const [linha] = await this.dataSource.query(
      `SELECT EXISTS (
         SELECT 1
           FROM ordem_pagamento op
          WHERE op."dataCaptura"::date >= $2::date
            AND op."dataOrdem" >= $2::date
            AND ($3::date IS NULL OR (op."dataCaptura"::date <= $3::date + ${DIAS_FOLGA_CAPTURA} AND op."dataOrdem" <= $3::date))
            AND ${sqlNormalizarGrupo('op."nomeConsorcio"')} = $1
            AND op."ordemPagamentoAgrupadoId" IS NOT NULL
            AND NOT (${semPagamentoEnviado('op."ordemPagamentoAgrupadoId"')})
       ) AS enviado`,
      [consorcio, de, ate],
    );
    return linha.enviado;
  }

  /** Orders of the payments, added up by consortium and cycle (Friday to Monday, Tuesday to Thursday) of `dataOrdem`. */
  async parcelasPorCiclo(agrupados: number[]): Promise<ParcelaAgrupado[]> {
    return this.dataSource.query(
      `SELECT o.agrupado AS "agrupadoId", o.consorcio,
              (o.dia - CASE WHEN EXTRACT(DOW FROM o.dia) IN (2, 3, 4) THEN EXTRACT(DOW FROM o.dia)::int - 2
                            ELSE (EXTRACT(DOW FROM o.dia)::int + 2) % 7 END)::text AS "cicloInicio",
              SUM(o.valor)::text AS valor, opa."valorTotal"::text AS "valorTotal"
         FROM (SELECT op."ordemPagamentoAgrupadoId" AS agrupado, ${sqlNormalizarGrupo('op."nomeConsorcio"')} AS consorcio,
                      COALESCE(op."dataOrdem"::date, op."dataCaptura"::date) AS dia, op.valor
                 FROM ordem_pagamento op
                WHERE op."ordemPagamentoAgrupadoId" = ANY($1::integer[])) o
         JOIN ordem_pagamento_agrupado opa ON opa.id = o.agrupado
        GROUP BY 1, 2, 3, 5
        ORDER BY 1, 3`,
      [agrupados],
    );
  }

  /** Cents of each `descontoId` already taken in the cycle from payments other than `agrupadosIgnorados`. */
  async aplicadosNoCiclo(cicloInicio: string, agrupadosIgnorados: number[]): Promise<Map<number, number>> {
    const linhas: { descontoId: number; valor: string }[] = await this.dataSource.query(
      `SELECT d.desconto_id AS "descontoId", SUM(a.valor)::text AS valor
         FROM public.desconto_consorcio_aplicado a
         JOIN public.desconto_consorcio d ON d.id = a.desconto_consorcio_id
        WHERE a.ciclo_inicio = $1::date AND a.ordem_pagamento_agrupado_id <> ALL($2::integer[])
        GROUP BY 1
        ORDER BY 1`,
      [cicloInicio, agrupadosIgnorados],
    );
    return new Map(linhas.map((l) => [l.descontoId, centavos(l.valor)]));
  }

  /** What each discount version took from the cycle's prepared payments. */
  async aplicadosDoCiclo(cicloInicio: string): Promise<DescontoAplicadoCiclo[]> {
    return this.dataSource.query(
      `SELECT d.id, d.desconto_id AS "descontoId", d.consorcio, d.efeito, d.forma, d.quantia::text AS quantia, d.descritivo, SUM(a.valor)::text AS valor
         FROM public.desconto_consorcio_aplicado a
         JOIN public.desconto_consorcio d ON d.id = a.desconto_consorcio_id
        WHERE a.ciclo_inicio = $1::date AND ${agrupadoPreparado('a.ordem_pagamento_agrupado_id')}
        GROUP BY d.id
        ORDER BY d.consorcio, d.desconto_id, d.id`,
      [cicloInicio],
    );
  }

  /** Records what was taken from each payment, replacing what an interrupted preparation left in `agrupados`. */
  async gravarAplicados(agrupados: number[], aplicados: DescontoAplicado[]): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      await manager.query(`DELETE FROM public.desconto_consorcio_aplicado WHERE ordem_pagamento_agrupado_id = ANY($1::integer[])`, [agrupados]);
      await manager.query(
        `INSERT INTO public.desconto_consorcio_aplicado (ciclo_inicio, desconto_consorcio_id, ordem_pagamento_agrupado_id, valor)
         SELECT * FROM unnest($1::date[], $2::integer[], $3::integer[], $4::numeric[])`,
        [aplicados.map((a) => a.cicloInicio), aplicados.map((a) => a.id), aplicados.map((a) => a.agrupadoId), aplicados.map((a) => a.valor)],
      );
    });
  }
}
