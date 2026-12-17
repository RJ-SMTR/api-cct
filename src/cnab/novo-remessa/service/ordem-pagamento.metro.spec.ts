import { BigqueryOrdemPagamentoRepository } from 'src/bigquery/repositories/bigquery-ordem-pagamento.repository';
import { CONSORCIOS_E_MODAIS_SINCRONIZADOS } from './ordem-pagamento.service';

describe('Sincronismo de ordens: Metrô', () => {
  it('METRO-03 é buscado no BigQuery junto com os demais, por operadora com CNPJ e com CPF', async () => {
    const query = jest.fn().mockResolvedValue([]);
    const repo = new BigqueryOrdemPagamentoRepository({ query } as any);
    await repo.findMany({ startDate: new Date('2026-12-11'), endDate: new Date('2026-12-14'), consorcioName: CONSORCIOS_E_MODAIS_SINCRONIZADOS });

    const sql: string = query.mock.calls[0][1];
    expect(sql.match(/c\.consorcio IN \([^)]*'Metrô'[^)]*\)/g)).toHaveLength(2);
  });
});
