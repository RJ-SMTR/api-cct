import { BigqueryOrdemPagamentoRepository } from './bigquery-ordem-pagamento.repository';

describe('BigqueryOrdemPagamentoRepository - Metrô', () => {
  const filtro = { startDate: new Date('2026-12-01'), endDate: new Date('2026-12-29') };

  const criar = (linhas: any[]) => {
    const bigquery = { query: jest.fn().mockResolvedValue(linhas) };
    return { bigquery, repositorio: new BigqueryOrdemPagamentoRepository(bigquery as any) };
  };

  it('filtra o Metrô no BigQuery por "METRÔ" nas duas partes da consulta, sem mudar os outros nomes', async () => {
    const { bigquery, repositorio } = criar([]);

    await repositorio.findMany({ ...filtro, consorcioName: ['VLT', 'Santa Cruz', 'Metrô'] });

    const sql: string = bigquery.query.mock.calls[0][1];
    expect(sql.split("c.consorcio IN ('VLT', 'Santa Cruz', 'METRÔ')")).toHaveLength(3);
  });

  it('grava o consórcio como "Metrô", que é o nome usado no resto do sistema', async () => {
    const zero = { toNumber: () => 0 };
    const valores = Object.fromEntries(
      ['Debito', 'DescontoTaxa', 'Especie', 'Gratuidade', 'Integracao', 'RateioCredito', 'RateioDebito', 'TotalTransacaoBruto', 'TotalTransacaoLiquido'].map((c) => [`valor${c}`, zero]),
    );
    const { repositorio } = criar([{ consorcio: 'METRÔ', ...valores }, { consorcio: 'VLT', ...valores }]);

    const ordens = await repositorio.findMany(filtro);

    expect(ordens.map((o) => o.consorcio)).toEqual(['Metrô', 'VLT']);
  });
});
