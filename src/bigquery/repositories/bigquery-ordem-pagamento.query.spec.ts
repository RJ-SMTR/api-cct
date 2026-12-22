import { BigqueryService } from '../bigquery.service';
import { BigqueryOrdemPagamentoRepository } from './bigquery-ordem-pagamento.repository';

/**
 * Hotfix: ajustes negativos (estorno) do BigQuery também são ordens e entram no pagamento do consórcio.
 * Em 21/12/2026 uma ordem de -4,512 da Santa Cruz foi ignorada e o pagamento saiu R$ 4,51 acima do BI.
 */
describe('BigqueryOrdemPagamentoRepository: consulta de ordens', () => {
  const montar = (args: object) => {
    const repo = new BigqueryOrdemPagamentoRepository({} as BigqueryService);
    return (repo as any).getQuery({ startDate: new Date('2026-12-18'), endDate: new Date('2026-12-21'), ...args }) as string;
  };

  it('does not filter out orders with a negative or zero net value, for consortia and for operators', () => {
    const sql = montar({ consorcioName: ['Santa Cruz'] });
    expect(sql).not.toMatch(/valor_total_transacao_liquido\s*>/);
    expect(sql).toContain("o.tipo_documento = 'CNPJ'");
    expect(sql).toContain("o.tipo_documento = 'CPF'");
  });

  it('keeps the other filters: capture window, STPC excluded and the consortium list', () => {
    const sql = montar({ consorcioName: ['Santa Cruz'] });
    expect(sql).toContain("date(t.datetime_captura) BETWEEN '2026-12-18' AND '2026-12-21'");
    expect(sql).toContain("c.consorcio <> 'STPC'");
    expect(sql).toContain("c.consorcio IN ('Santa Cruz')");
  });
});
