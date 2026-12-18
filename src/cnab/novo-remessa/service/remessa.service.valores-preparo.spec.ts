import { RemessaService } from './remessa.service';

/** Descontos por consórcio: quem prepara entrega os valores de cada pagamento já calculados. */
describe('RemessaService - valores calculados por quem prepara', () => {
  const USUARIO = { id: 7, fullName: 'CONSORCIO TESTE', bankCode: 104, bankAgency: '1', bankAccount: '2', bankAccountDigit: '3' };
  const agrupado = (id: number) => ({ id, valorTotal: '100000.00000', pagadorId: 1, ordemPagamentoAgrupadoId: null, dataPagamento: new Date(), ordensPagamentoAgrupadoHistorico: [{ id: id + 100 }] });

  const montar = (ids: number[], detalheExistente: any[] = []) => {
    const agrupados = ids.map(agrupado);
    const detalheA = {
      existsDetalheA: jest.fn().mockResolvedValue(detalheExistente),
      getNextNumeroDocumento: jest.fn().mockResolvedValue(1),
      save: jest.fn((d: any) => Promise.resolve({ ...d, id: d.id ?? 1 })),
    };
    const ordens = {
      getOrdens: jest.fn().mockResolvedValue(agrupados),
      getOrdemPagamentoAgrupadoChild: jest.fn().mockResolvedValue(null),
      getOrdemPagamento: jest.fn((id: number) => Promise.resolve({ userId: 7, ordemPagamentoAgrupado: agrupados.find((a) => a.id === id) })),
      getHistoricosOrdem: jest.fn().mockResolvedValue([{ id: 1 }]),
      saveStatusHistorico: jest.fn().mockResolvedValue(undefined),
    };
    const service = new RemessaService(ordens as any, { getExists: jest.fn().mockResolvedValue([{ id: 1 }]) } as any, { findByFormaLancamento: jest.fn().mockResolvedValue([{ id: 1, formaLancamento: '01' }]) } as any, detalheA as any, { findDetalheBDetalheAId: jest.fn().mockResolvedValue(null), save: jest.fn((d: any) => Promise.resolve(d)) } as any, {} as any, { getOne: jest.fn().mockResolvedValue(USUARIO) } as any, {} as any, { getOneByIdPagador: jest.fn().mockResolvedValue({ id: 1 }) } as any, {} as any);
    for (const nivel of ['warn', 'debug'] as const) jest.spyOn((service as any).logger, nivel).mockImplementation(() => undefined);
    const preparar = (valores?: Map<number, { lancamento: number; efetivado: number }>) => service.prepararRemessa(new Date('2026-12-15'), new Date('2026-12-17'), new Date('2026-12-18'), ['Intersul'], false, undefined, undefined, false, undefined, undefined, valores);
    const gravados = () => detalheA.save.mock.calls.map(([d]) => [d.valorLancamento, d.valorRealEfetivado]);
    return { preparar, gravados, ordens };
  };

  it('grava o valor da remessa e o valor a efetivar recebidos', async () => {
    const { preparar, gravados } = montar([1]);

    await preparar(new Map([[1, { lancamento: 94000, efetivado: 99000 }]]));

    expect(gravados()).toEqual([[94000, 99000]]);
  });

  it('preparo refeito: regrava os dois valores recebidos, sem aproveitar os antigos', async () => {
    const { preparar, gravados } = montar([1], [{ id: 9, valorLancamento: 95000, valorRealEfetivado: 100000 }]);

    await preparar(new Map([[1, { lancamento: 94000, efetivado: 99000 }]]));

    expect(gravados()).toEqual([[94000, 99000]]);
  });

  it('agrupamento sem valor calculado fica fora da remessa, com o motivo, em vez de sair pelo bruto', async () => {
    const { preparar, gravados, ordens } = montar([1, 2]);

    const descartes = await preparar(new Map([[1, { lancamento: 94000, efetivado: 99000 }]]));

    expect(gravados()).toEqual([[94000, 99000]]);
    expect([...descartes]).toEqual([[2, 'os descontos do agrupamento não foram calculados']]);
    expect(ordens.saveStatusHistorico).toHaveBeenCalledTimes(1);
  });

  it('sem valores calculados, grava o bruto como antes', async () => {
    const { preparar, gravados } = montar([1]);

    const descartes = await preparar();

    expect(gravados()).toEqual([['100000.00000', '100000.00000']]);
    expect(descartes.size).toBe(0);
  });
});
