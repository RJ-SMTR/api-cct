import { PAGADOR_ID_POR_CONTA } from '../service/dashboard-pagamentos.utils';
import { DashboardPagamentosRepository } from './dashboard-pagamentos.repository';

/** Gratuidade pendente: o pagamento fica no agrupado pai e as ordens nas filhas. */
describe('DashboardPagamentosRepository: gratuidade pendente', () => {
  const filtro = { conta: 'cett', dataInicio: '2026-12-04', dataFim: '2026-12-04', page: 1, pageSize: 50 } as any;
  const consultar = async (executar: (r: DashboardPagamentosRepository) => Promise<unknown>) => {
    const query = jest.fn().mockResolvedValue([]);
    await executar(new DashboardPagamentosRepository({ query } as any));
    return query.mock.calls.map((c) => c[0] as string).join('\n');
  };

  it('acha o nome do favorecido e o grupo pelas ordens das filhas', async () => {
    const sql = await consultar((r) => r.detalhe(filtro));
    expect(sql).toContain('JOIN ordem_pagamento op ON op."ordemPagamentoAgrupadoGratuidadeId" = f.id');
    expect(sql).toContain('JOIN ordem_pagamento op ON op."ordemPagamentoAgrupadoGratuidadeId" = a.alvo');
  });

  it('a busca por favorecido inclui o agrupado pai', async () => {
    const sql = await consultar((r) => r.detalhe({ ...filtro, busca: 'maria' }));
    expect(sql).toContain('f.id IN (SELECT op."ordemPagamentoAgrupadoGratuidadeId" FROM ordem_pagamento op');
  });

  it('a exportação traz as ordens das filhas', async () => {
    const sql = await consultar((r) => r.exportar(filtro, 10));
    expect(sql).toContain(`WHERE p.pagador_id = ${PAGADOR_ID_POR_CONTA.cett} AND f."ordemPagamentoAgrupadoId" = p.agrupado_id`);
  });
});
