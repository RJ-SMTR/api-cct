import { ExtratoDashboardService } from './extrato-dashboard.service';

describe('Extrato: não enviado por pendência de cadastro', () => {
  const periodo = { dataInicio: '2026-12-01', dataFim: '2026-12-30' };

  it('o resumo traz quantidade e valor das ordens pendentes na Bilhetagem e na CETT', async () => {
    const query = jest.fn(async (sql: string) => {
      if (!sql.includes('pendentes')) return [];
      return [sql.includes('op."valorGratuidade" > 0') ? { qtd: 2, valor: 15 } : { qtd: 3, valor: 90.5 }];
    });
    const service = new ExtratoDashboardService({ query } as any);

    const { contas } = await service.resumo(periodo);

    const porConta = Object.fromEntries(contas.map((c) => [c.conta, c.pendenciaCadastro]));
    expect(porConta.bilhetagem).toEqual({ qtd: 3, valor: 90.5 });
    expect(porConta.cett).toEqual({ qtd: 2, valor: 15 });
    expect(porConta.rotativo).toBeUndefined();
  });

  it('o detalhe pagina as ordens do período com o motivo', async () => {
    const linha = { id: 1, motivo: 'Dados bancários incompletos', faltando: 'agência', valor: 10 };
    const query = jest.fn().mockResolvedValueOnce([{ qtd: 30, valor: 300 }]).mockResolvedValueOnce([linha]);
    const service = new ExtratoDashboardService({ query } as any);

    const resposta = await service.pendenciaCadastro({ ...periodo, conta: 'bilhetagem', page: 2, pageSize: 25 });

    expect(resposta).toEqual({ total: 30, valorTotal: 300, cicloInicio: '2026-11-27', cicloFim: '2026-12-28', page: 2, pageSize: 25, itens: [linha] });
    expect(query.mock.calls[1][0]).toContain('LIMIT 25 OFFSET 25');
    expect(query.mock.calls[1][1]).toEqual(['2026-11-27', '2026-12-28']);
  });

  it.each([
    ['terça: de sexta a segunda', '2026-12-29', '2026-12-25', '2026-12-28'],
    ['sexta: de terça a quinta', '2026-12-18', '2026-12-15', '2026-12-17'],
  ])('na %s', async (_nome, dia, inicio, fim) => {
    const query = jest.fn().mockResolvedValue([{ qtd: 1, valor: 1 }]);
    const service = new ExtratoDashboardService({ query } as any);

    await service.pendenciaCadastro({ dataInicio: dia, dataFim: dia, conta: 'bilhetagem' });

    expect(query.mock.calls.map((c) => c[1])).toEqual([[inicio, fim], [inicio, fim]]);
  });

  it('sem terça nem sexta no período não há pendência', async () => {
    const query = jest.fn();
    const service = new ExtratoDashboardService({ query } as any);

    const resposta = await service.pendenciaCadastro({ dataInicio: '2026-12-30', dataFim: '2026-12-30', conta: 'cett' });

    expect(resposta).toMatchObject({ total: 0, itens: [] });
    expect(query).not.toHaveBeenCalled();
  });

  it('recusa conta que não paga ordens e período inválido', async () => {
    const service = new ExtratoDashboardService({ query: jest.fn() } as any);

    await expect(service.pendenciaCadastro({ ...periodo, conta: 'rotativo' })).rejects.toThrow();
    await expect(service.pendenciaCadastro({ dataInicio: 'x', dataFim: 'y', conta: 'cett' })).rejects.toThrow();
  });
});
