import { HttpException } from '@nestjs/common';
import { ProximoPagamentoService } from './proximo-pagamento.service';

describe('ProximoPagamentoService', () => {
  const SEM_OPA = { dataPagamento: null, remetido: false };

  /** `situacoes`: situation of each cycle by its first day. */
  const build = (situacoes: Record<string, { dataPagamento: string | null; remetido: boolean }> = {}) => {
    const repo = {
      valoresDoCiclo: jest.fn().mockResolvedValue([
        { conta: 'bilhetagem', grupo: 'VLT', total: '100.00', agrupado: null, ordens: '2' },
        { conta: 'cett', grupo: 'STPL', total: '10.00', agrupado: '10.00', ordens: '1' },
      ]),
      situacaoDoCiclo: jest.fn((ciclo: { dataInicio: string }) => Promise.resolve(situacoes[ciclo.dataInicio] ?? SEM_OPA)),
      pagadores: jest.fn().mockResolvedValue([]),
      inserirDesconto: jest.fn().mockResolvedValue(undefined),
    };
    const descontos = { vigentes: jest.fn().mockResolvedValue([]) };
    return { service: new ProximoPagamentoService(repo as any, descontos as any), repo, descontos };
  };

  afterEach(() => jest.useRealTimers());

  it.each([
    ['data', { data: '2026-02-30' }],
    ['data', { data: '16/11/2026' }],
    ['hoje', { hoje: '2026-13-01' }],
  ])('rejects an invalid %s before querying', async (_campo, query) => {
    const { service, repo } = build();

    await expect(service.proximoPagamento(query)).rejects.toBeInstanceOf(HttpException);
    expect(repo.valoresDoCiclo).not.toHaveBeenCalled();
  });

  it('with a day, returns exactly that cycle, with the payment date written on the OPAs (holiday of 20/11)', async () => {
    const { service, repo } = build({ '2026-11-17': { dataPagamento: '2026-11-23', remetido: true } });

    const resposta = await service.proximoPagamento({ data: '2026-11-19', hoje: '2026-12-01' });

    expect(resposta).toMatchObject({
      ciclo: { dataInicio: '2026-11-17', dataFim: '2026-11-19' },
      dataPagamento: '2026-11-23',
      origemDataPagamento: 'opa',
      dataPagamentoCalculada: '2026-11-20',
      remetido: true,
      cicloAnterior: '2026-11-16',
      cicloSeguinte: '2026-11-20',
    });
    expect(repo.valoresDoCiclo).toHaveBeenCalledWith({ dataInicio: '2026-11-17', dataFim: '2026-11-19' });
  });

  it('without a day, on Saturday 21/11 shows the payment of Monday 23/11 (previous cycle still pending)', async () => {
    const { service } = build({ '2026-11-17': { dataPagamento: '2026-11-23', remetido: false } });

    const resposta = await service.proximoPagamento({ hoje: '2026-11-21' });

    expect(resposta.ciclo).toEqual({ dataInicio: '2026-11-17', dataFim: '2026-11-19' });
    expect(resposta.dataPagamento).toBe('2026-11-23');
  });

  it('without a day, once the payment of 23/11 was sent, shows the next one, with the computed date when there is no OPA yet', async () => {
    const { service } = build({ '2026-11-17': { dataPagamento: '2026-11-23', remetido: true } });

    const resposta = await service.proximoPagamento({ hoje: '2026-11-23' });

    expect(resposta).toMatchObject({
      ciclo: { dataInicio: '2026-11-20', dataFim: '2026-11-23' },
      dataPagamento: '2026-11-24',
      origemDataPagamento: 'prevista',
      remetido: false,
    });
  });

  it('without any parameter, uses the Brasília date (21:30 BRT on Monday 07/12 is still Monday)', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-08T00:30:00.000Z'), doNotFake: ['nextTick', 'setImmediate'] });
    const { service } = build({ '2026-12-01': { dataPagamento: '2026-12-04', remetido: true } });

    const resposta = await service.proximoPagamento({});

    expect(resposta.ciclo).toEqual({ dataInicio: '2026-12-04', dataFim: '2026-12-07' });
    expect(resposta.dataPagamento).toBe('2026-12-08');
  });

  it('returns Bilhetagem and CETT only, with CETT as a forecast', async () => {
    const { service } = build();

    const resposta = await service.proximoPagamento({ data: '2026-11-16' });

    expect(resposta.contas.map((c) => [c.conta, c.total, c.previsao])).toEqual([
      ['bilhetagem', 100, false],
      ['cett', 10, true],
    ]);
  });

  it('applies the discounts registered for the cycle shown', async () => {
    const { service, descontos } = build();
    descontos.vigentes.mockResolvedValue([{ id: 2, descontoId: 1, consorcio: 'VLT', efeito: 'retido', forma: 'percentual', quantia: '5.00', descritivo: 'Desconto judicial' }]);

    const [bilhetagem] = (await service.proximoPagamento({ data: '2026-11-19' })).contas;

    expect(descontos.vigentes).toHaveBeenCalledWith('2026-11-17');
    expect(bilhetagem).toMatchObject({ total: 100, desconto: 5, totalComDesconto: 95 });
  });

  it('fails instead of showing the gross amount when the discounts cannot be read', async () => {
    const { service, descontos } = build();
    descontos.vigentes.mockRejectedValue(new Error('banco fora'));

    await expect(service.proximoPagamento({ data: '2026-11-19' })).rejects.toThrow('banco fora');
  });

  describe('salvarDesconto', () => {
    it('derives the percent from the group total in the cycle and records it from the cycle start, with the user', async () => {
      const { service, repo, descontos } = build();

      await service.salvarDesconto({ data: '2026-11-19', conta: 'bilhetagem', grupo: 'VLT', valorFinal: 95 }, 42);

      expect(repo.valoresDoCiclo).toHaveBeenCalledWith({ dataInicio: '2026-11-17', dataFim: '2026-11-19' });
      expect(repo.inserirDesconto).toHaveBeenCalledWith({
        conta: 'bilhetagem',
        grupo: 'VLT',
        percentual: 5,
        vigenteDesde: '2026-11-17',
        valorBase: 100,
        valorFinal: 95,
        usuarioId: 42,
      });
      // Returns the same cycle recomputed with the valid discounts of its start.
      expect(descontos.vigentes).toHaveBeenCalledWith('2026-11-17');
    });

    it.each([
      ['an unknown group', { grupo: 'Inexistente', valorFinal: 1 }],
      ['a final value above the total', { grupo: 'VLT', valorFinal: 100.01 }],
      ['a group without value in the cycle', { grupo: 'GTU', valorFinal: 0 }],
    ])('rejects %s without recording anything', async (_caso, entrada) => {
      const { service, repo } = build();

      await expect(service.salvarDesconto({ data: '2026-11-19', conta: 'bilhetagem', ...entrada }, 42)).rejects.toBeInstanceOf(HttpException);
      expect(repo.inserirDesconto).not.toHaveBeenCalled();
    });
  });
});
