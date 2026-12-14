import { Injectable } from '@nestjs/common';
import { sqlUserIdFavorecido } from 'src/cnab/novo-remessa/service/dashboard-pagamentos.utils';
import { situacaoLegada } from 'src/cnab/service/extrato/extrato-conciliacao.utils';
import { ContaExtrato, sqlContaExtrato } from 'src/cnab/service/extrato/extrato-dashboard.utils';
import { DataSource } from 'typeorm';

export interface LancamentoConciliacao {
  id: number;
  conta: ContaExtrato;
  /** YYYY-MM-DD */
  data: string;
  tipo: 'C' | 'D';
  valor: string;
  descricao: string;
  nsr: number;
}

export interface PagamentoConciliacaoRow {
  detalheAId: number;
  headerArquivoId: number;
  nsa: number;
  /** YYYY-MM-DD */
  dataGeracao: string | null;
  formaLancamento: string | null;
  valor: string;
  /** Vencimento, YYYY-MM-DD. */
  data: string;
  status: number | null;
  motivo: string | null;
  temPai: boolean;
  favorecidoId: number | null;
  favorecido: string | null;
  cpfCnpj: string | null;
  banco: string | null;
  agencia: string | null;
  conta: string | null;
  /** Pagamento do agrupado pai (quem pagou de novo a pendência), se houver. */
  repagamentoData: string | null;
  repagamentoNsa: number | null;
  repagamentoValor: string | null;
  repagamentoStatus: number | null;
}

/**
 * Leituras da conciliação do extrato bancário com os pagamentos (ADR 0024): o lançamento, as linhas do mesmo dia e
 * conta, e os pagamentos (detalhe_a) de um pagador por vencimento, com favorecido e situação.
 */
@Injectable()
export class ExtratoConciliacaoRepository {
  constructor(private readonly dataSource: DataSource) {}

  async findLancamento(id: number): Promise<LancamentoConciliacao | undefined> {
    const [linha] = await this.dataSource.query(
      `SELECT e.id, ${sqlContaExtrato()} AS conta, to_char(e."dataLancamento", 'YYYY-MM-DD') AS data, e."tipoLancamento" AS tipo,
              e."valorLancamento"::numeric(18,2)::text AS valor, trim(e."descricaoHistoricoBanco") AS descricao, e.nsr
         FROM extrato_detalhe_e e WHERE e.id = $1`,
      [id],
    );
    return linha;
  }

  /** Lançamentos da mesma conta de negócio no dia. */
  async findLancamentosDoDia(conta: ContaExtrato, dia: string): Promise<LancamentoConciliacao[]> {
    return this.dataSource.query(
      `SELECT e.id, ${sqlContaExtrato()} AS conta, to_char(e."dataLancamento", 'YYYY-MM-DD') AS data, e."tipoLancamento" AS tipo,
              e."valorLancamento"::numeric(18,2)::text AS valor, trim(e."descricaoHistoricoBanco") AS descricao, e.nsr
         FROM extrato_detalhe_e e
        WHERE e."dataLancamento" >= $1::date AND e."dataLancamento" < ($1::date + 1) AND ${sqlContaExtrato()} = $2
        ORDER BY e.nsr, e.id`,
      [dia, conta],
    );
  }

  /**
   * Pagamentos (detalhe_a) do pagador com vencimento no período. `somenteDevolvidos`: só os que podem ter voltado
   * como devolução (status 5, ou 4 com ocorrência diferente de 00/BD; no fluxo antigo, sem histórico, ocorrência 02).
   * No fluxo antigo (até 02/2025) o status e o motivo vêm de detalhe_a.ocorrenciasCnab (`situacaoLegada`).
   */
  async findPagamentos(pagadorId: number, dataInicio: string, dataFim: string, somenteDevolvidos = false): Promise<PagamentoConciliacaoRow[]> {
    const filtroDevolvidos = somenteDevolvidos
      ? `AND ((h.id IS NOT NULL AND (h."statusRemessa" = 5 OR (h."statusRemessa" = 4 AND COALESCE(TRIM(h."motivoStatusRemessa"), '') NOT IN ('00', 'BD'))))
             OR (h.id IS NULL AND TRIM(da."ocorrenciasCnab") = '02'))`
      : '';
    const rows: (PagamentoConciliacaoRow & { temHistorico: boolean | string; ocorrenciasCnab: string | null })[] = await this.dataSource.query(
      `SELECT da.id AS "detalheAId", ha.id AS "headerArquivoId", ha.nsa, to_char(ha."dataGeracao", 'YYYY-MM-DD') AS "dataGeracao",
              hl."formaLancamento", da."valorLancamento"::numeric(18,2)::text AS valor,
              to_char(da."dataVencimento", 'YYYY-MM-DD') AS data,
              h."statusRemessa" AS status, NULLIF(TRIM(h."motivoStatusRemessa"), '') AS motivo,
              (h.id IS NOT NULL) AS "temHistorico", da."ocorrenciasCnab" AS "ocorrenciasCnab",
              (opa."ordemPagamentoAgrupadoId" IS NOT NULL) AS "temPai",
              u.id AS "favorecidoId", u."fullName" AS favorecido, u."cpfCnpj" AS "cpfCnpj",
              h."userBankCode" AS banco, h."userBankAgency" AS agencia,
              NULLIF(concat_ws('-', h."userBankAccount", h."userBankAccountDigit"), '') AS conta,
              rep.data AS "repagamentoData", rep.nsa AS "repagamentoNsa", rep.valor AS "repagamentoValor", rep.status AS "repagamentoStatus"
         FROM detalhe_a da
         JOIN header_lote hl ON hl.id = da."headerLoteId"
         JOIN header_arquivo ha ON ha.id = hl."headerArquivoId"
         LEFT JOIN ordem_pagamento_agrupado_historico h ON h.id = da."ordemPagamentoAgrupadoHistoricoId"
         LEFT JOIN ordem_pagamento_agrupado opa ON opa.id = h."ordemPagamentoAgrupadoId"
         LEFT JOIN "user" u ON u.id = (${sqlUserIdFavorecido('hl."pagadorId"', 'opa.id')})
         -- Pendência: o pagamento seguinte é o do agrupado pai (último histórico dele que chegou ao banco).
         LEFT JOIN LATERAL (
           SELECT to_char(pda."dataVencimento", 'YYYY-MM-DD') AS data, pha.nsa, pda."valorLancamento"::numeric(18,2)::text AS valor,
                  ph."statusRemessa" AS status
             FROM ordem_pagamento_agrupado_historico ph
             JOIN detalhe_a pda ON pda."ordemPagamentoAgrupadoHistoricoId" = ph.id
             JOIN header_lote phl ON phl.id = pda."headerLoteId"
             JOIN header_arquivo pha ON pha.id = phl."headerArquivoId"
            WHERE opa."ordemPagamentoAgrupadoId" IS NOT NULL AND ph."ordemPagamentoAgrupadoId" = opa."ordemPagamentoAgrupadoId"
            ORDER BY ph.id DESC
            LIMIT 1
         ) rep ON true
        WHERE da."dataVencimento" >= $1::date AND da."dataVencimento" < ($2::date + 1) AND hl."pagadorId" = $3
          ${filtroDevolvidos}
        ORDER BY ha.nsa, hl."formaLancamento", da.nsr, da.id`,
      [dataInicio, dataFim, pagadorId],
    );
    return rows.map(({ temHistorico, ocorrenciasCnab, ...r }) => ({
      ...r,
      ...(temHistorico === true || String(temHistorico) === 'true' ? {} : situacaoLegada(ocorrenciasCnab)),
      temPai: r.temPai === true || String(r.temPai) === 'true',
    }));
  }
}
