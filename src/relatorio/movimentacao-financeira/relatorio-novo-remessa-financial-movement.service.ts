import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import * as fs from 'fs';
import { format, parse } from 'date-fns';
import { CustomLogger } from 'src/utils/custom-logger';
import { filtrarPeloTotalDoFavorecido, pivotStucGratuidadeRows } from '../utils/stuc-gratuidade-pivot';
import { chaveOrdemAlfabeticaSql } from '../utils/ordem-alfabetica-sql';
import { StatusPagamento } from '../enum/statusRemessafinancial-movement';
import {
  buildBaseQuery,
  buildEleicaoAPagarQuery,
  buildEleicaoQuery,
  buildPendentesQuery,
  buildPendenciaPagamentoSingleDateQuery,
  buildPendenciaPagaSingleDateQuery,
  buildPendenciaPagaPasso0Query,
  buildStucGratuidadeQuery,
  buildStucGratuidadePendenciaPagaSingleDateQuery,
  buildStucGratuidadePendenciaPagamentoSingleDateQuery,
  CONSORCIO_CASE,
} from '../novo-remessa/queries/novo-remessa-query-builder';
import { IFindPublicacaoRelatorioNovoFinancialMovement } from '../interfaces/filter-publicacao-relatorio-novo-financial-movement.interface';
import {
  RelatorioFinancialMovementNovoRemessaData,
  RelatorioFinancialMovementNovoRemessaPageDto,
  RelatorioFinancialMovementNovoRemessaSummaryDto,
} from '../dtos/relatorio-financial-and-movement.dto';

import { RelatorioGuardadorFinancialMovementRepository } from './relatorio-guardador-financial-movement.repository';
import { writeFinancialMovementExport, FinancialMovementExportFormatValue } from '../utils/financial-movement-export-writer';
import { buildSelectedStatusLabels } from './financial-movement-export.utils';

type NormalizedFilter = IFindPublicacaoRelatorioNovoFinancialMovement & {
  dataInicio: Date;
  dataFim: Date;
  page?: number;
  pageSize?: number;
};

type ResolvedStatuses = {
  baseStatuses: string[] | null;
  // Seleção original do filtro, sem o corte de Pendentes/Pendencia Paga que baseStatuses
  // aplica para o fluxo normal (lá esses dois têm sub-queries próprias, unidas separadamente -
  // ver buildFinalBaseQuery). Eleição não tem essas sub-queries: filtrar Eleição por $4 usando
  // baseStatuses faz "só Pendentes/Pendencia Paga selecionados" virar $4 vazio -> null, e cair
  // no ramo "sem status selecionado" (mostra tudo, Pago incluso, mesmo não selecionado).
  allStatuses: string[] | null;
  includePendentes: boolean;
  includeBase: boolean;
  includePendenciaPaga: boolean;
  // STUC-Gratuidade continua restrito a dia único (ver resolveStatuses) - comportamento anterior
  // preservado de propósito, fora do escopo do ADR 0020.
  parentErrorStatusesSingleDate: Array<StatusPagamento.ERRO_ESTORNO | StatusPagamento.ERRO_REJEITADO>;
  // ADR 0020: mesma lista, mas sem a restrição de dia único - usada pelo fluxo normal
  // (não-STUC) em qualquer intervalo.
  parentErrorStatusesAlways: Array<StatusPagamento.ERRO_ESTORNO | StatusPagamento.ERRO_REJEITADO>;
  // ADR 0017: "A Pagar" é a união de ordens nunca agrupadas/enviadas (buildAPagarNuncaEnviadoQuery)
  // com statusRemessa IN (0,1) do fluxo normal (buildBaseQuery, que continua trazendo esse status
  // normalmente) - ver resolveStatuses.
  includeAPagarNuncaEnviado: boolean;
};

type CursorValues = {
  dataReferencia: string | null;
  nome: string | null;
  status: string | null;
  cpfCnpj: string | null;
  // Tie-breakers: "grouped" aggregates by more columns than the 4 above, so two grouped
  // rows can share the same (dataReferencia, nomes, status, cpfCnpj) tuple (e.g. the same
  // favorecido paid under two different consórcios on the same date/status). Without these,
  // a page boundary landing inside such a tie silently drops the remaining rows.
  nomeConsorcio: string | null;
  codBanco: string | null;
  dataPagamento: string | null;
  email: string | null;
};

// Tuple columns shared by the ORDER BY and the keyset WHERE comparison. COALESCE avoids
// Postgres row-comparison returning NULL (and silently excluding the row) whenever a
// tie-breaker column is NULL. Name first: reports are always in alphabetical order, whatever the
// filter, on the screen and in the export (COALESCEd now that it leads the tuple).
const CURSOR_TUPLE_COLUMNS = `
  ${chaveOrdemAlfabeticaSql('g.nomes')},
  g."dataReferencia",
  g.status,
  g."cpfCnpj",
  COALESCE(g."nomeConsorcio", ''),
  COALESCE(g."codBanco"::text, ''),
  COALESCE(to_char(g."dataPagamento", 'YYYY-MM-DD"T"HH24:MI:SS'), ''),
  COALESCE(g.email, '')
`;

@Injectable()
export class RelatorioNovoRemessaFinancialMovementService {
  private readonly logger = new CustomLogger(RelatorioNovoRemessaFinancialMovementService.name, { timestamp: true });

  // Mesma lista usada pelo Consolidado (RelatorioNovoRemessaConsolidadoRepository.CONSORCIOS)
  // para expandir "Consórcio = Todos" - sem ela, "Todos" aqui equivalia a nenhum filtro de
  // consórcio ($5 = NULL), e MODAIS_FILTER (pensado só para "Favorecido = Todos" sem Consórcio,
  // ver novo-remessa-query-builder.ts) acabava restringindo a STPC/STPL/TEC mesmo com Consórcio =
  // Todos selecionado - a Movimentação Financeira ficava sem VLT e sem os consórcios comuns
  // (Internorte, Santa Cruz etc.), divergindo do total do Consolidado (achado 2026-11-04).
  private readonly CONSORCIOS = ['VLT', 'Intersul', 'Transcarioca', 'Internorte', 'MobiRio', 'Santa Cruz', 'MOBI-Rio BUM', 'TUSE', 'STPC', 'STPL', 'TEC', 'GTU', 'JAE'];

  // Mesma restrição que RelatorioNovoRemessaConsolidadoRepository.getQueryApagarVanzeiros aplica
  // para "Favorecido = Todos": só os modais pagos avulso (STPC/STPL/TEC), nunca um favorecido de
  // consórcio comum (ver CONTEXT.md, achado 2026-11-04).
  private readonly MODAIS = ['STPC', 'STPL', 'TEC'];

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly relatorioGuardadorFinancialMovementRepository: RelatorioGuardadorFinancialMovementRepository,
  ) {}

  public async findGuardadorFinancialMovementSummary(filter: IFindPublicacaoRelatorioNovoFinancialMovement) {
    return this.relatorioGuardadorFinancialMovementRepository.findFinancialMovementSummary(filter);
  }

  public async findGuardadorFinancialMovementPage(filter: IFindPublicacaoRelatorioNovoFinancialMovement) {
    return this.relatorioGuardadorFinancialMovementRepository.findFinancialMovementPage(filter);
  }

  public async downloadGuardadorFinancialMovementExport(
    filter: IFindPublicacaoRelatorioNovoFinancialMovement & { format?: FinancialMovementExportFormatValue },
  ) {
    return writeFinancialMovementExport(
      filter.format ?? 'csv',
      'financial-movement-guardadores',
      (onRow) => this.relatorioGuardadorFinancialMovementRepository.streamFinancialMovementRows(filter, onRow),
      { dataInicio: new Date(filter.dataInicio), dataFim: new Date(filter.dataFim), statusLabels: buildSelectedStatusLabels(filter) },
    );
  }

  public async findFinancialMovementSummary(filter: IFindPublicacaoRelatorioNovoFinancialMovement) {
    const safeFilter = this.normalizeFilter(filter);
    // A agregação em SQL abaixo soma por dia (grouped.valor), não pela janela de pagamento
    // pivotada - incompatível com STUC - Gratuidade, que agrega e filtra por Valor Lançamento
    // (ver findStucGratuidadePivotedRows). Ver stuc-gratuidade-pivot.ts.
    if (safeFilter.stucGratuidade) {
      const pivotedRows = await this.findStucGratuidadePivotedRows(safeFilter);
      return this.buildStucGratuidadeSummary(pivotedRows);
    }
    const statuses = this.resolveStatuses(safeFilter);
    const innerParams = this.getInnerQueryParameters(safeFilter, safeFilter.eleicao ? statuses.allStatuses : statuses.baseStatuses);
    const finalBaseQuery = this.buildFinalBaseQuery(safeFilter, statuses);
    const { countQuery, aggregatesQuery } = this.buildSummaryQueries(finalBaseQuery, safeFilter);
    const outerParams = [safeFilter.valorMin?? null, safeFilter.valorMax?? null];
    const params = [...innerParams,...outerParams];
    const [countRows, aggregateRows] = await Promise.all([
      this.executeQuery(countQuery, params, 'COUNT'),
      this.executeQuery(aggregatesQuery, params, 'SUM'),
    ]);
    const totalCount = Number(countRows?.[0]?.count?? 0);
    const aggregates = aggregateRows?.[0]?? {};
    return new RelatorioFinancialMovementNovoRemessaSummaryDto({
      count: totalCount,
      valorTotal: Number.parseFloat((aggregates.valorTotal?? 0).toString()),
      valorPago: Number(aggregates.valorPago?? 0),
      valorEstornado: Number(aggregates.valorEstornado?? 0),
      valorRejeitado: Number(aggregates.valorRejeitado?? 0),
      valorAguardandoPagamento: Number(aggregates.valorAguardandoPagamento?? 0),
      valorAPagar: Number(aggregates.valorAPagar?? 0),
      valorPendente: Number(aggregates.valorPendente?? 0),
      valorPendenciaPaga: Number(aggregates.valorPendenciaPaga?? 0),
    });
  }

  public async findFinancialMovementPage(filter: IFindPublicacaoRelatorioNovoFinancialMovement) {
    const safeFilter = this.normalizeFilter(filter);
    if (safeFilter.stucGratuidade) return this.findStucGratuidadePage(safeFilter);
    const { query, params } = this.buildBaseDataQuery(safeFilter);
    const { currentPage, pageSize } = this.resolvePagination(safeFilter);
    const cursor = this.resolveCursor(safeFilter);
    const dataQuery = `
      ${query}
      AND (
        $8::text IS NULL
        OR (${CURSOR_TUPLE_COLUMNS}) > (
          ${chaveOrdemAlfabeticaSql('$9::text')}, to_date($8, 'DD/MM/YYYY'), $10::text, $11::text,
          COALESCE($13::text, ''), COALESCE($14::text, ''), COALESCE($15::text, ''), COALESCE($16::text, '')
        )
      )
      ORDER BY ${CURSOR_TUPLE_COLUMNS}
      LIMIT $12
    `;
    const dataParams = [
      ...params,
      cursor.dataReferencia,
      cursor.nome,
      cursor.status,
      cursor.cpfCnpj,
      pageSize,
      cursor.nomeConsorcio,
      cursor.codBanco,
      cursor.dataPagamento,
      cursor.email,
    ];
    const [rows, summary] = await Promise.all([
      this.executeQuery(dataQuery, dataParams, 'PAGE'),
      this.findFinancialMovementSummary(safeFilter),
    ]);
    const data = rows.map((row) => new RelatorioFinancialMovementNovoRemessaData(row));
    const lastRow = rows?.[rows.length - 1];
    const nextCursor = lastRow
      ? {
          dataReferencia: lastRow.dataReferencia,
          nomes: lastRow.nomes,
          status: lastRow.status,
          cpfCnpj: lastRow.cpfCnpj,
          nomeConsorcio: lastRow.consorcio,
          codBanco: lastRow.codBanco,
          dataPagamento: lastRow.dataPagamentoCursor,
          email: lastRow.email,
        }
      : null;
    return new RelatorioFinancialMovementNovoRemessaPageDto({
      ...summary,
      currentPage,
      pageSize,
      data,
      nextCursor,
    });
  }

  public async streamFinancialMovementRows(filter: IFindPublicacaoRelatorioNovoFinancialMovement, onRow: (row: RelatorioFinancialMovementNovoRemessaData) => Promise<void> | void) {
    const safeFilter = this.normalizeFilter(filter);
    if (safeFilter.stucGratuidade) {
      // A Movimentação Financeira não ganha colunas extras "Ord. de Pag. N" (ADR 0012, exclusivo
      // do Consolidado), mas cada dia da janela ainda precisa virar sua própria linha no export -
      // igual já acontece na tela (StucGratuidadeTable.js, explodeStucGratuidadeRows) e no export
      // do Consolidado. "Data Referência"/"Valor" passam a ser os do dia; "Data Pagamento" continua
      // sendo o da janela (repetido a cada linha). "valorLancamento" preserva o total da janela
      // (windowRow.valor, perdido ao sobrescrever "valor" abaixo com o valor do dia) - o export
      // STUC (financial-movement-export-writer.ts) usa os dois, igual à tela.
      const windows = await this.findStucGratuidadePivotedRows(safeFilter);
      for (const windowRow of windows) {
        for (const n of [1, 2, 3, 4] as const) {
          const dataOrdem = (windowRow as any)[`dataOrdemPagamento${n}`];
          const valorOrdem = (windowRow as any)[`valorOrdemPagamento${n}`];
          if (!dataOrdem && valorOrdem == null) continue;
          // Spread puro (sem passar de novo pelo construtor): windowRow já é uma instância com
          // "descricaoErro" calculado a partir de codigoErro (que não sobrevive na instância) -
          // reconstruir via `new RelatorioFinancialMovementNovoRemessaData({...})` recalcularia
          // sem o código original e trocaria a descrição real por "Motivo não informado".
          await onRow({ ...windowRow, dataReferencia: dataOrdem, valor: valorOrdem, valorLancamento: windowRow.valor });
        }
      }
      return;
    }
    let cursor: CursorValues = {
      dataReferencia: null,
      nome: null,
      status: null,
      cpfCnpj: null,
      nomeConsorcio: null,
      codBanco: null,
      dataPagamento: null,
      email: null,
    };
    const batchSize = 500;
    while (true) {
      const rows = await this.findFinancialMovementBatchRows(safeFilter, cursor, batchSize, 'EXPORT');
      if (!rows.length) break;
      for (const row of rows) await onRow(new RelatorioFinancialMovementNovoRemessaData(row));
      const lastRow = rows[rows.length - 1];
      cursor = {
        dataReferencia: lastRow.dataReferencia,
        nome: lastRow.nomes,
        status: lastRow.status,
        cpfCnpj: lastRow.cpfCnpj,
        nomeConsorcio: lastRow.consorcio,
        codBanco: lastRow.codBanco,
        dataPagamento: lastRow.dataPagamentoCursor,
        email: lastRow.email,
      };
      if (rows.length < batchSize) break;
    }
  }

  public async downloadFinancialMovementExport(
    filter: IFindPublicacaoRelatorioNovoFinancialMovement & { format?: FinancialMovementExportFormatValue },
  ) {
    // O DTO do controller aceita csv/xlsx/pdf (FinancialMovementExportFormat), mas até aqui só
    // csv era gerado de fato - os outros dois formatos vinham com conteúdo CSV e extensão errada.
    return writeFinancialMovementExport(
      filter.format ?? 'csv',
      'financial-movement',
      (onRow) => this.streamFinancialMovementRows(filter, onRow),
      { dataInicio: new Date(filter.dataInicio), dataFim: new Date(filter.dataFim), statusLabels: buildSelectedStatusLabels(filter) },
      Boolean(filter.stucGratuidade),
    );
  }

  public async removeGeneratedExportFile(filePath: string) {
    try { if (fs.existsSync(filePath)) await fs.promises.unlink(filePath); } catch {}
  }

  private buildBaseCte(finalBaseQuery: string) { return `WITH base AS ( ${finalBaseQuery} )`; }
  // valorMin/valorMax valem sobre o total do periodo, como no Consolidado (regra de Rayanne,
  // 2026-11-11): por consorcio quando ha filtro de consorcio, senao por favorecido - a mesma chave
  // da Movimentacao Financeira v2 (BasePagamentoRepository, "totalDoGrupo").
  private buildGroupedCte(finalBaseQuery: string, filter: NormalizedFilter) {
    const chaveDoTotal = this.hasConsorcioFilter(filter) ? '"nomeConsorcio"' : 'nomes';
    return `${this.buildBaseCte(finalBaseQuery)}, agrupado AS (SELECT "dataReferencia", nomes, email, "codBanco", "nomeBanco", "cpfCnpj", "nomeConsorcio", status, "dataPagamento", "codigoErro", SUM(valor) AS valor FROM base GROUP BY "dataReferencia", nomes, email, "codBanco", "nomeBanco", "cpfCnpj", "nomeConsorcio", status, "dataPagamento", "codigoErro"), grouped AS (SELECT agrupado.*, SUM(valor) OVER (PARTITION BY ${chaveDoTotal}) AS "totalDoGrupo" FROM agrupado)`;
  }

  private buildSummaryQueries(finalBaseQuery: string, filter: NormalizedFilter) {
    const groupedCte = this.buildGroupedCte(finalBaseQuery, filter);
    return {
      countQuery: `${groupedCte} SELECT COUNT(*)::int AS count FROM grouped WHERE 1=1 AND ($6::numeric IS NULL OR grouped."totalDoGrupo" >= $6::numeric) AND ($7::numeric IS NULL OR grouped."totalDoGrupo" <= $7::numeric)`,
      aggregatesQuery: `${groupedCte} SELECT COALESCE(SUM(valor),0) AS "valorTotal", COALESCE(SUM(CASE WHEN status='Pago' THEN valor ELSE 0 END),0) AS "valorPago", COALESCE(SUM(CASE WHEN status='Estorno' THEN valor ELSE 0 END),0) AS "valorEstornado", COALESCE(SUM(CASE WHEN status='Rejeitado' THEN valor ELSE 0 END),0) AS "valorRejeitado", COALESCE(SUM(CASE WHEN status='Aguardando Pagamento' THEN valor ELSE 0 END),0) AS "valorAguardandoPagamento", COALESCE(SUM(CASE WHEN status='A Pagar' THEN valor ELSE 0 END),0) AS "valorAPagar", COALESCE(SUM(CASE WHEN status='Pendentes' THEN valor ELSE 0 END),0) AS "valorPendente", COALESCE(SUM(CASE WHEN status='Pendencia Paga' THEN valor ELSE 0 END),0) AS "valorPendenciaPaga" FROM grouped WHERE 1=1 AND ($6::numeric IS NULL OR grouped."totalDoGrupo" >= $6::numeric) AND ($7::numeric IS NULL OR grouped."totalDoGrupo" <= $7::numeric)`,
    };
  }

  private buildBaseDataQuery(filter: NormalizedFilter) {
    const statuses = this.resolveStatuses(filter);
    const innerParams = this.getInnerQueryParameters(filter, filter.eleicao ? statuses.allStatuses : statuses.baseStatuses);
    const params = [...innerParams, filter.valorMin?? null, filter.valorMax?? null];
    const finalBaseQuery = this.buildFinalBaseQuery(filter, statuses);
    const groupedCte = this.buildGroupedCte(finalBaseQuery, filter);
    // STUC - Gratuidade usa DATE(op."dataOrdem") como dataReferencia (ver AGRUPAMENTO_GRATUIDADE
    // em novo-remessa-query-builder.ts) - uma coluna "date" pura, sem hora nem timezone. Girar
    // essa meia-noite por AT TIME ZONE 'America/Sao_Paulo' a empurra para o dia anterior (achado
    // testando contra produção: favorecido ABDON ALVIM DE QUEIROZ, janela 13-15/10/2026 aparecia
    // como 12-14/10 só na Movimentação Financeira - o Consolidado, que não faz essa conversão,
    // mostrava a data correta). O fluxo normal usa detalhe_a."dataVencimento" (um TIMESTAMP real),
    // onde a conversão de fato se aplica.
    const dataReferenciaSelect = filter.stucGratuidade
      ? `to_char(g."dataReferencia",'DD/MM/YYYY') AS "dataReferencia"`
      : `to_char(g."dataReferencia" AT TIME ZONE 'America/Sao_Paulo','DD/MM/YYYY') AS "dataReferencia"`;
    return {
      params,
      query: `${groupedCte} SELECT ${dataReferenciaSelect}, to_char(g."dataPagamento" AT TIME ZONE 'America/Sao_Paulo','DD/MM/YYYY') AS "dataPagamento", g.nomes, g.email, g."codBanco", g."nomeBanco", g."cpfCnpj", g."nomeConsorcio" AS consorcio, g.valor, g.status, g."codigoErro", to_char(g."dataPagamento", 'YYYY-MM-DD"T"HH24:MI:SS') AS "dataPagamentoCursor" FROM grouped g WHERE 1=1 AND ($6::numeric IS NULL OR g."totalDoGrupo" >= $6::numeric) AND ($7::numeric IS NULL OR g."totalDoGrupo" <= $7::numeric)`,
    };
  }

  // STUC - Gratuidade (ADR 0012): cada linha deixa de ser "um dia" e passa a ser "uma janela
  // de pagamento" (até 4 dias). O pivot muda a cardinalidade das linhas, então precisa rodar
  // sobre o conjunto completo do filtro antes de qualquer corte de página - paginação por
  // cursor/LIMIT em SQL não se aplica a este branch.
  private async findStucGratuidadePivotedRows(filter: NormalizedFilter): Promise<RelatorioFinancialMovementNovoRemessaData[]> {
    // valorMin/valorMax se referem ao Valor Lançamento (a janela de pagamento já pivotada,
    // até 4 dias somados), não ao valor de um dia isolado. Busca sem filtro de valor em SQL
    // (senão um dia abaixo do mínimo sumiria mesmo com a janela toda acima dele) e filtra
    // depois do pivot - mesma abordagem do Consolidado (findConsolidadoStucGratuidade).
    const { query, params } = this.buildBaseDataQuery({ ...filter, valorMin: undefined, valorMax: undefined });
    const dayRows = await this.executeQuery(query, params, 'STUC_PIVOT');
    const groupKeyFn = (row: any) =>
      [row.nomes, row.email, row.codBanco, row.nomeBanco, row.cpfCnpj, row.consorcio, row.status, row.codigoErro].join('::');
    let pivoted = pivotStucGratuidadeRows(
      dayRows.map((row: any) => ({ ...row, dataReferencia: parse(row.dataReferencia, 'dd/MM/yyyy', new Date()) })),
      groupKeyFn,
      (row: any) => `${row.nomes}::${row.cpfCnpj}`,
    );
    // valorMin/valorMax sobre o total do favorecido no periodo, como no Consolidado do STUC (regra
    // de Rayanne, 2026-11-11), nao sobre cada janela.
    pivoted = filtrarPeloTotalDoFavorecido(pivoted, (row: any) => `${row.nomes}::${row.cpfCnpj}`, filter.valorMin, filter.valorMax);
    pivoted = [...pivoted].sort((a: any, b: any) => {
      const porNome = String(a.nomes ?? '').localeCompare(String(b.nomes ?? ''), 'pt-BR');
      if (porNome !== 0) return porNome;
      return String(a.dataPagamentoCursor ?? '').localeCompare(String(b.dataPagamentoCursor ?? ''));
    });
    return pivoted.map(
      (row) =>
        new RelatorioFinancialMovementNovoRemessaData({
          ...row,
          dataOrdemPagamento1: row.dataOrdemPagamento1 ? format(row.dataOrdemPagamento1, 'dd/MM/yyyy') : null,
          dataOrdemPagamento2: row.dataOrdemPagamento2 ? format(row.dataOrdemPagamento2, 'dd/MM/yyyy') : null,
          dataOrdemPagamento3: row.dataOrdemPagamento3 ? format(row.dataOrdemPagamento3, 'dd/MM/yyyy') : null,
          dataOrdemPagamento4: row.dataOrdemPagamento4 ? format(row.dataOrdemPagamento4, 'dd/MM/yyyy') : null,
        } as any),
    );
  }

  // Soma por status a partir das linhas já pivotadas (e já filtradas por valorMin/valorMax,
  // se houver) - evita repetir em SQL uma agregação que só faz sentido por Valor Lançamento.
  // STUC - Gratuidade nunca inclui buildPendentesQuery (ver buildFinalBaseQuery), então não
  // há status 'Pendentes' aqui.
  private buildStucGratuidadeSummary(rows: RelatorioFinancialMovementNovoRemessaData[]): RelatorioFinancialMovementNovoRemessaSummaryDto {
    const sumByStatus = (status: string) =>
      rows.filter((r) => r.status === status).reduce((acc, r) => acc + (r.valor ?? 0), 0);
    return new RelatorioFinancialMovementNovoRemessaSummaryDto({
      count: rows.length,
      valorTotal: rows.reduce((acc, r) => acc + (r.valor ?? 0), 0),
      valorPago: sumByStatus('Pago'),
      valorEstornado: sumByStatus('Estorno'),
      valorRejeitado: sumByStatus('Rejeitado'),
      valorAguardandoPagamento: sumByStatus('Aguardando Pagamento'),
      valorAPagar: sumByStatus('A Pagar'),
      valorPendente: 0,
      valorPendenciaPaga: sumByStatus('Pendencia Paga'),
    });
  }

  private async findStucGratuidadePage(filter: NormalizedFilter) {
    const { currentPage, pageSize } = this.resolvePagination(filter);
    const pivotedRows = await this.findStucGratuidadePivotedRows(filter);
    const summary = this.buildStucGratuidadeSummary(pivotedRows);
    const start = (currentPage - 1) * pageSize;
    const data = pivotedRows.slice(start, start + pageSize);
    const hasNext = start + pageSize < pivotedRows.length;
    return new RelatorioFinancialMovementNovoRemessaPageDto({
      ...summary,
      currentPage,
      pageSize,
      data,
      nextCursor: hasNext ? String(currentPage + 1) : null,
    });
  }

  private async findFinancialMovementBatchRows(filter: NormalizedFilter, cursor: CursorValues, limit: number, label: string) {
    const { query, params } = this.buildBaseDataQuery(filter);
    const dataQuery = `
      ${query}
      AND (
        $8::text IS NULL
        OR (${CURSOR_TUPLE_COLUMNS}) > (
          ${chaveOrdemAlfabeticaSql('$9::text')}, to_date($8, 'DD/MM/YYYY'), $10::text, $11::text,
          COALESCE($13::text, ''), COALESCE($14::text, ''), COALESCE($15::text, ''), COALESCE($16::text, '')
        )
      )
      ORDER BY ${CURSOR_TUPLE_COLUMNS}
      LIMIT $12
    `;
    return this.executeQuery(dataQuery, [
      ...params,
      cursor.dataReferencia,
      cursor.nome,
      cursor.status,
      cursor.cpfCnpj,
      limit,
      cursor.nomeConsorcio,
      cursor.codBanco,
      cursor.dataPagamento,
      cursor.email,
    ], label);
  }

  private normalizeFilter(filter: IFindPublicacaoRelatorioNovoFinancialMovement): NormalizedFilter {
    // ADR 0014: sem nenhum favorecido selecionado (nem userIds, nem "Todos" marcado), o filtro de
    // favorecido deve se comportar como "Todos" - caso contrário NOT_CPF_FILTER (abaixo, nas
    // queries que leem todosVanzeiros) não entra, e os CNPJs dos próprios consórcios aparecem
    // misturados com os vanzeiros individuais, diferente de marcar "Todos" explicitamente.
    const todosVanzeiros = filter.todosVanzeiros || !filter.userIds?.length;
    return {...filter, todosVanzeiros, dataInicio: new Date(filter.dataInicio), dataFim: new Date(filter.dataFim), page: filter.page? Number(filter.page) : undefined, pageSize: filter.pageSize? Number(filter.pageSize) : undefined };
  }

  private resolveStatuses(filter: NormalizedFilter): ResolvedStatuses {
    const all = this.getStatusParaFiltro(filter);
    if (!all?.length) {
      // "Todos": sem filtro de status, buildBaseQuery continua sem filtro algum (mostra
      // statusRemessa IN (0,1) como antes) E a nova consulta "nunca enviada" entra também -
      // nenhuma das duas populações deve ficar de fora da visão sem filtro (ADR 0017).
      return { baseStatuses: null, allStatuses: null, includePendentes: false, includeBase: true, includePendenciaPaga: false, parentErrorStatusesSingleDate: [], parentErrorStatusesAlways: [], includeAPagarNuncaEnviado: true };
    }
    const isSingle = this.isSingleDate(filter);
    const includePendentes = all.includes(StatusPagamento.PENDENTES);
    // Pendencia Paga é consultada pela data de pagamento em qualquer intervalo (ADR 0001), não só em dia único.
    const includePendenciaPaga = all.includes(StatusPagamento.PENDENCIA_PAGA);
    // ADR 0008 só cobriu dia único (gap específico: Estorno/Rejeitado de primeiro nível somem
    // no JOIN com o pai) - STUC-Gratuidade (buildStucGratuidadePendenciaPagamentoSingleDateQuery,
    // ver buildFinalBaseQuery/filter.stucGratuidade abaixo) continua restrito a isSingle,
    // comportamento anterior preservado de propósito (fora do escopo do ADR 0020).
    const parentErrorStatusesSingleDate = isSingle
      ? all.filter((status): status is StatusPagamento.ERRO_ESTORNO | StatusPagamento.ERRO_REJEITADO => status === StatusPagamento.ERRO_ESTORNO || status === StatusPagamento.ERRO_REJEITADO)
      : [];
    // ADR 0020: Erro/Rejeitado/Estorno no fluxo normal (não-STUC) segue a mesma regra do
    // Consolidado - só mostra o que ainda seria pago de novo (pendenciaRejeitadaPermissionario,
    // via buildPendenciaPagamentoSingleDateQuery/buildPendenciaPagamentoTemplate, cujo WHERE já é
    // por BETWEEN $1 AND $2, não por um dia só) - em qualquer intervalo, não só dia único. Sem
    // isso, buildBaseQuery (STATUS_CASE puro) mostrava toda rejeição histórica, mesmo a já
    // substituída por um pagamento de sucesso posterior, divergindo do Consolidado para o mesmo
    // filtro (achado 2026-11-06).
    const parentErrorStatusesAlways = all.filter((status): status is StatusPagamento.ERRO_ESTORNO | StatusPagamento.ERRO_REJEITADO => status === StatusPagamento.ERRO_ESTORNO || status === StatusPagamento.ERRO_REJEITADO);
    // ADR 0017: "A Pagar" é a união de duas populações - statusRemessa IN (0,1), já servido por
    // buildBaseQuery (STATUS_CASE), permanece em baseStatuses (não é removido); a nova consulta
    // "nunca enviada" (buildAPagarNuncaEnviadoQuery) soma a outra metade. Pedir só "A Pagar" não
    // zera includeBase: baseStatuses carrega ['A Pagar'] e STATUS_CASE = ANY($4) filtra certo.
    const includeAPagarNuncaEnviado = all.includes(StatusPagamento.A_PAGAR);
    let baseStatuses = all.filter((s) => s!== StatusPagamento.PENDENTES);
    // Pendencia Paga nunca pertence à base por vencimento (ela é identificada pela data de pagamento).
    baseStatuses = baseStatuses.filter((s) => s!== StatusPagamento.PENDENCIA_PAGA);
    // Sai da base so o que outra consulta cobre. No STUC, Estorno/Rejeitado so tem consulta propria
    // em dia unico; num intervalo eles continuam na base, como o Consolidado do STUC (sem isso o
    // relatorio ficava vazio para Estorno/Rejeitado de mais de um dia - achado 2026-11-11).
    const tratadosForaDaBase = filter.stucGratuidade ? parentErrorStatusesSingleDate : parentErrorStatusesAlways;
    baseStatuses = baseStatuses.filter((s) => !tratadosForaDaBase.includes(s as StatusPagamento.ERRO_ESTORNO | StatusPagamento.ERRO_REJEITADO));
    return { baseStatuses: baseStatuses.length? baseStatuses : null, allStatuses: all, includePendentes, includeBase: baseStatuses.length > 0, includePendenciaPaga, parentErrorStatusesSingleDate, parentErrorStatusesAlways, includeAPagarNuncaEnviado };
  }

  private buildFinalBaseQuery(filter: NormalizedFilter, statuses: ResolvedStatuses): string {
    const raw = (() => {
      // STUC - Gratuidade lê de uma fonte diferente (valorGratuidade / agrupamento de
      // gratuidade), mutuamente exclusiva com Eleição/Desativados/Pendentes na UI. Nunca
      // inclui buildPendentesQuery: "OPs atrasadas" não existe para esse fluxo.
      if (filter.stucGratuidade) {
        const q: string[] = [];
        if (statuses.includeBase) q.push(this.buildStucGratuidadeQuery(filter));
        if (statuses.includePendenciaPaga) q.push(this.buildStucGratuidadePendenciaPagaSingleDateQuery(filter));
        if (statuses.parentErrorStatusesSingleDate.length) q.push(this.buildStucGratuidadePendenciaPagamentoSingleDateQuery(filter, statuses.parentErrorStatusesSingleDate));
        if (!q.length) return `${this.buildStucGratuidadeQuery(filter)} AND FALSE`;
        return q.join('\nUNION ALL\n');
      }
      // Eleição é uma fonte própria (ordem_pagamento_unico), não um corte do fluxo normal: ao
      // selecioná-la, o relatório deve trazer só o que vem dela, mesmo com status junto no
      // filtro - nunca misturar com buildBaseQuery/Pendencia Paga/Pendentes (acharam esse
      // vazamento testando Eleição + Pago: voltava também lançamentos do fluxo normal que não
      // têm nenhuma relação com a Eleição).
      if (filter.eleicao) return this.buildEleicaoQuery(filter);
      const q: string[] = [];
      if (statuses.includeBase) q.push(this.buildBaseQuery(filter));
      if (statuses.includeAPagarNuncaEnviado) q.push(this.buildAPagarNuncaEnviadoQuery(filter));
      if (statuses.includePendenciaPaga) {
        q.push(this.buildPendenciaPagaSingleDateQuery(filter));
        q.push(this.buildPendenciaPagaPasso0Query(filter));
      }
      // ADR 0020: qualquer intervalo, não só dia único (parentErrorStatusesSingleDate é só para
      // STUC-Gratuidade - ver comentário no tipo ResolvedStatuses).
      if (statuses.parentErrorStatusesAlways.length) q.push(this.buildPendenciaPagamentoSingleDateQuery(filter, statuses.parentErrorStatusesAlways));
      if (statuses.includePendentes) q.push(this.buildPendentesQuery(filter));
      // Nenhuma consulta selecionada para o filtro: não deve trazer linhas (antes caía em todos os status).
      if (!q.length) return `${this.buildBaseQuery(filter)} AND FALSE`;
      return q.join('\nUNION ALL\n');
    })();
    // REMOVE $6 e $7 internos -> substitui por literais tipados que não filtram
    return raw
     .replace(/\$6::numeric/g, '-9999999999.99::numeric')
     .replace(/\$7::numeric/g, '9999999999.99::numeric')
     .replace(/\$6(?!\d)/g, '-9999999999.99::numeric')
     .replace(/\$7(?!\d)/g, '9999999999.99::numeric');
  }

  private hasConsorcioFilter(filter: NormalizedFilter): boolean {
    return Boolean(filter.consorcioNome?.length) || Boolean(filter.todosConsorcios);
  }

  // ADR 0017: "A Pagar" = ordens nunca agrupadas/enviadas em remessa, mesma lógica de
  // RelatorioNovoRemessaConsolidadoRepository.getQueryApagarVanzeiros/getWhereApagar (incluindo o
  // ajuste de dataInicio por getDataMinima() abaixo) - não RelatorioNovoRemessaConsolidadoRepository
  // em si, que não é tocado por esta correção. Vai em literais de string (não bind $1/$2), porque
  // o $1/$2 compartilhado da união inteira carrega a data pedida sem esse ajuste, usada por todas
  // as outras sub-queries.
  private buildAPagarNuncaEnviadoQuery(filter: NormalizedFilter): string {
    const dataMinima = this.getDataMinima();
    let dataInicio = this.toQueryDate(filter.dataInicio);
    if (dataMinima && dataMinima.getTime() >= filter.dataInicio.getTime()) {
      dataInicio = dataMinima.toISOString().slice(0, 10);
    }
    const dataFim = this.toQueryDate(filter.dataFim);

    // $1-$5 não são usados para filtrar aqui (a data efetiva vai como literal, ajustada por
    // getDataMinima() - ver comentário acima do método) - mas precisam aparecer tipados em algum
    // lugar da query final, senão o Postgres recusa a preparação quando só $6+ são referenciados
    // noutra sub-query da união (erro "could not determine data type of parameter $1"). Mesmo
    // truque de no-op já usado em buildPendenciaPagaTemplate (`AND ($4::text[] IS NULL OR TRUE)`).
    let where = `
      ((op."ordemPagamentoAgrupadoId" IS NULL) OR (da.id IS NULL))
      AND (pu."bloqueado" IS NULL OR pu."bloqueado" = false)
      AND op."dataCaptura" >= '${dataInicio}'::date
      AND op."dataCaptura" < '${dataFim}'::date + interval '1 day'
      AND ($1::date IS NULL OR TRUE)
      AND ($2::date IS NULL OR TRUE)
      AND ($3::integer[] IS NULL OR TRUE)
      AND ($4::text[] IS NULL OR TRUE)
      AND ($5::text[] IS NULL OR TRUE)
    `;

    if (filter.userIds?.length) {
      where += ` AND pu."id" IN (${filter.userIds.map((id) => Number(id)).join(',')})`;
    } else if (filter.todosVanzeiros) {
      where += ` AND op."nomeConsorcio" IN ('${this.MODAIS.join(`','`)}') AND length(op."operadoraCpfCnpj") <= 11`;
    }

    if (filter.consorcioNome?.length) {
      const placeholders = filter.consorcioNome.map((c) => c.trim().toUpperCase().replace(/'/g, `''`)).join(`','`);
      where += ` AND UPPER(TRIM(${CONSORCIO_CASE})) IN ('${placeholders}')`;
    } else if (filter.todosConsorcios) {
      where += ` AND op."nomeConsorcio" IN ('${this.CONSORCIOS.join(`','`)}')`;
    }

    return `
      SELECT
        op."dataCaptura" AS "dataReferencia",
        opa.id,
        pu."fullName" AS nomes,
        pu.email,
        pu."bankCode" AS "codBanco",
        bc.name AS "nomeBanco",
        pu."cpfCnpj" AS "cpfCnpj",
        ${CONSORCIO_CASE} AS "nomeConsorcio",
        ROUND(op."valor"::numeric, 2) AS valor,
        NULL::timestamp AS "dataPagamento",
        'A Pagar' AS status,
        NULL::text AS "codigoErro"
      FROM ordem_pagamento op
      LEFT JOIN ordem_pagamento_agrupado opa ON op."ordemPagamentoAgrupadoId" = opa.id
      LEFT JOIN public."user" pu ON pu."id" = op."userId"
      LEFT JOIN ordem_pagamento_agrupado_historico oph ON opa."id" = oph."ordemPagamentoAgrupadoId"
      LEFT JOIN detalhe_a da ON da."ordemPagamentoAgrupadoHistoricoId" = oph.id
      LEFT JOIN bank bc ON bc.code = pu."bankCode"
      WHERE ${where}
    `;
  }

  private getDataMinima(hoje = new Date()) {
    const dia = hoje.getDay();
    const data = new Date(hoje);
    data.setHours(0, 0, 0, 0);
    if ([2, 3, 4].includes(dia)) {
      data.setDate(data.getDate() - (dia - 2));
      return data;
    }
    if ([6, 0, 1, 5].includes(dia)) {
      let diff = 0;
      if (dia === 0) diff = 1;
      if (dia === 1) diff = 2;
      if (dia === 5) diff = 3;
      data.setDate(data.getDate() - diff);
      return data;
    }
  }
  // ADR 0017 cobriu só a sub-query "nunca enviada" (buildAPagarNuncaEnviadoQuery, que já filtra
  // pu."bloqueado"); as demais aqui nunca excluíam favorecido bloqueado fora do modo
  // "Desativados" - bloqueado aparecia em Pago, Aguardando, A Pagar (metade statusRemessa 0/1),
  // Rejeitado/Estorno, Pendência Paga, STUC-Gratuidade, Eleição e Pendentes (achado 2026-11-06,
  // auditoria após o fix do ADR 0017). Mesmo padrão já usado pelo modo "Desativados": o
  // service anexa a condição de bloqueado ao final do SQL de cada consulta.
  private buildBaseQuery(filter: NormalizedFilter): string {
    return `${buildBaseQuery({ todosVanzeiros: filter.todosVanzeiros, consorcioFilterParamIndex: 5, hasConsorcioFilter: this.hasConsorcioFilter(filter) }).trim()} ${filter.desativados ? 'AND pu.bloqueado = true' : 'AND (pu.bloqueado IS NULL OR pu.bloqueado = false)'}`;
  }
  // Eleicao paga/enviada e Eleicao "A Pagar" (ordem ainda nao agrupada), cada uma com a condicao de
  // bloqueado no proprio ramo da uniao.
  private buildEleicaoQuery(filter: NormalizedFilter): string {
    const params = { todosVanzeiros: filter.todosVanzeiros, consorcioFilterParamIndex: 5, hasConsorcioFilter: this.hasConsorcioFilter(filter) };
    return [buildEleicaoQuery(params), buildEleicaoAPagarQuery(params)].map((query) => `${query.trim()} ${filter.desativados ? 'AND pu.bloqueado = true' : 'AND (pu.bloqueado IS NULL OR pu.bloqueado = false)'}`).join('\nUNION ALL\n');
  }

  private buildStucGratuidadeQuery(filter: NormalizedFilter): string {
    return `${buildStucGratuidadeQuery({ todosVanzeiros: filter.todosVanzeiros, consorcioFilterParamIndex: 5, hasConsorcioFilter: this.hasConsorcioFilter(filter) }).trim()} ${filter.desativados ? 'AND pu.bloqueado = true' : 'AND (pu.bloqueado IS NULL OR pu.bloqueado = false)'}`;
  }
  private buildStucGratuidadePendenciaPagaSingleDateQuery(filter: NormalizedFilter): string {
    return `${buildStucGratuidadePendenciaPagaSingleDateQuery({ todosVanzeiros: filter.todosVanzeiros, consorcioFilterParamIndex: 5, hasConsorcioFilter: this.hasConsorcioFilter(filter) }).trim()} ${filter.desativados ? 'AND pu.bloqueado = true' : 'AND (pu.bloqueado IS NULL OR pu.bloqueado = false)'}`;
  }
  private buildStucGratuidadePendenciaPagamentoSingleDateQuery(filter: NormalizedFilter, statuses: Array<StatusPagamento.ERRO_ESTORNO | StatusPagamento.ERRO_REJEITADO>): string {
    return `${buildStucGratuidadePendenciaPagamentoSingleDateQuery({ todosVanzeiros: filter.todosVanzeiros, consorcioFilterParamIndex: 5, parentErrorStatuses: statuses, hasConsorcioFilter: this.hasConsorcioFilter(filter), desativados: filter.desativados }).trim()}`;
  }
  private buildPendentesQuery(filter: NormalizedFilter): string {
    return `${buildPendentesQuery({ todosVanzeiros: filter.todosVanzeiros, consorcioFilterParamIndex: 5 } as any).trim()} ${filter.desativados ? 'AND pu.bloqueado = true' : 'AND (pu.bloqueado IS NULL OR pu.bloqueado = false)'}`;
  }
  private buildPendenciaPagaSingleDateQuery(filter: NormalizedFilter): string {
    return `${buildPendenciaPagaSingleDateQuery({ todosVanzeiros: filter.todosVanzeiros, consorcioFilterParamIndex: 5, hasConsorcioFilter: this.hasConsorcioFilter(filter) }).trim()} ${filter.desativados ? 'AND pu.bloqueado = true' : 'AND (pu.bloqueado IS NULL OR pu.bloqueado = false)'}`;
  }
  private buildPendenciaPagaPasso0Query(filter: NormalizedFilter): string {
    return `${buildPendenciaPagaPasso0Query({ todosVanzeiros: filter.todosVanzeiros, consorcioFilterParamIndex: 5, hasConsorcioFilter: this.hasConsorcioFilter(filter) }).trim()} ${filter.desativados ? 'AND pu.bloqueado = true' : 'AND (pu.bloqueado IS NULL OR pu.bloqueado = false)'}`;
  }
  private buildPendenciaPagamentoSingleDateQuery(filter: NormalizedFilter, statuses: Array<StatusPagamento.ERRO_ESTORNO | StatusPagamento.ERRO_REJEITADO>): string {
    return `${buildPendenciaPagamentoSingleDateQuery({ todosVanzeiros: filter.todosVanzeiros, consorcioFilterParamIndex: 5, parentErrorStatuses: statuses, hasConsorcioFilter: this.hasConsorcioFilter(filter), desativados: filter.desativados }).trim()}`;
  }
  private isSingleDate(filter: NormalizedFilter): boolean { return this.toQueryDate(filter.dataInicio) === this.toQueryDate(filter.dataFim); }
  private resolvePagination(filter: NormalizedFilter) {
    const cp = Number(filter.page); const ps = Number(filter.pageSize);
    return { currentPage: Number.isInteger(cp) && cp > 0? cp : 1, pageSize: Number.isInteger(ps) && ps > 0? ps : 50 };
  }
  private resolveCursor(filter: NormalizedFilter): CursorValues {
    const has = Boolean(filter.cursorDataReferencia) && Boolean(filter.cursorNome) && Boolean(filter.cursorStatus) && Boolean(filter.cursorCpfCnpj);
    if (!has) return { dataReferencia: null, nome: null, status: null, cpfCnpj: null, nomeConsorcio: null, codBanco: null, dataPagamento: null, email: null };
    return {
      dataReferencia: filter.cursorDataReferencia?? null,
      nome: filter.cursorNome?? null,
      status: filter.cursorStatus?? null,
      cpfCnpj: filter.cursorCpfCnpj?? null,
      nomeConsorcio: filter.cursorNomeConsorcio?? null,
      codBanco: filter.cursorCodBanco?? null,
      dataPagamento: filter.cursorDataPagamento?? null,
      email: filter.cursorEmail?? null,
    };
  }
  private getStatusParaFiltro(filter: any): string[] | null {
    const statuses: string[] = [];
    const mapping = [{ cond: filter.pago, vals: [StatusPagamento.PAGO] }, { cond: filter.erro, vals: [StatusPagamento.ERRO_ESTORNO, StatusPagamento.ERRO_REJEITADO] }, { cond: filter.estorno, vals: [StatusPagamento.ERRO_ESTORNO] }, { cond: filter.rejeitado, vals: [StatusPagamento.ERRO_REJEITADO] }, { cond: filter.emProcessamento, vals: [StatusPagamento.AGUARDANDO_PAGAMENTO] }, { cond: filter.pendenciaPaga, vals: [StatusPagamento.PENDENCIA_PAGA] }, { cond: filter.pendentes, vals: [StatusPagamento.PENDENTES] }, { cond: filter.aPagar, vals: [StatusPagamento.A_PAGAR] }];
    for (const i of mapping) if (i.cond) statuses.push(...i.vals);
    return statuses.length? [...new Set(statuses)] : null;
  }
  private getInnerQueryParameters(filter: NormalizedFilter, selectedStatuses: string[] | null): any[] {
    // "Todos" (sem nenhum consorcioNome específico) expande para a mesma lista fixa do
    // Consolidado (this.CONSORCIOS, com GTU) em vez de ficar NULL (sem filtro nenhum) - NULL
    // deixava "Consórcio = Todos" indistinguível de "nenhum consórcio selecionado" e sujeito a
    // MODAIS_FILTER (ver buildTodosVanzeirosFilter em novo-remessa-query-builder.ts).
    // Eleição + "Todos": o total da Eleição, sem cortar pela lista (regra de Rayanne, 2026-11-11).
    // O "consorcio" gravado na ordem de Eleição muitas vezes não é o do favorecido (STPC/STPL/TEC
    // vêm do permitCode), e a lista deixava cerca de R$ 304 mil de fora em out/2026 nos dois relatórios.
    // hasConsorcioFilter continua verdadeiro, então MODAIS_FILTER/NOT_CPF_FILTER seguem fora.
    const consorcioNome = filter.consorcioNome?.length
      ? filter.consorcioNome.map((n) => n.toUpperCase().trim())
      : filter.todosConsorcios && !filter.eleicao
      ? this.CONSORCIOS.map((n) => n.toUpperCase().trim())
      : null;
    return [this.toQueryDate(filter.dataInicio), this.toQueryDate(filter.dataFim), filter.userIds?.length? filter.userIds : null, selectedStatuses, consorcioNome];
  }
  private getQueryParameters(filter: NormalizedFilter, selectedStatuses: string[] | null): any[] { return this.getInnerQueryParameters(filter, selectedStatuses); }
  private toQueryDate(date: Date): string { return date.toISOString().slice(0, 10); }
  private async executeQuery<T = any>(query: string, params: any[], label: string): Promise<T[]> {
    try { return await this.dataSource.query(query, params); } catch (error) { this.logger.error(`Erro ao executar a query (${label})`, error); throw error; }
  }
}
