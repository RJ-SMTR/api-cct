import { DashboardPagamentosRepository } from './dashboard-pagamentos.repository';

describe('DashboardPagamentosRepository: conta bancária do detalhe', () => {
  const consulta = async () => {
    const query = jest.fn().mockResolvedValue([]);
    await new DashboardPagamentosRepository({ query } as any).detalhe({ conta: 'cett', dataInicio: '2026-01-01', dataFim: '2026-12-03', page: 1, pageSize: 50 } as any);
    return query.mock.calls[1][0] as string;
  };

  it('vem do histórico do agrupado, nunca do cadastro atual do usuário', async () => {
    const sql = await consulta();
    expect(sql).toContain('oph."userBankCode"');
    expect(sql).not.toMatch(/u."bank/);
  });

  it('na pendência paga, é a do histórico do agrupado pai que pagou', async () => {
    const sql = await consulta();
    expect(sql).toContain('ph."ordemPagamentoAgrupadoId" = opa."ordemPagamentoAgrupadoId"');
    expect(sql).toContain('ELSE pago."userBankCode" END AS banco');
  });
});
