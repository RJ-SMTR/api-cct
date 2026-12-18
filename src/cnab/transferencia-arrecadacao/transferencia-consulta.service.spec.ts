import { TransferenciaConsultaService } from './transferencia-consulta.service';

describe('TransferenciaConsultaService', () => {
  const build = () => {
    const calculo = { calcular: jest.fn(() => Promise.resolve({ ciclo: { dataInicio: '2026-12-18', dataFim: '2026-12-21', dataPagamento: '2026-12-22' }, contas: {} })) };
    const repository = { preparoAtual: jest.fn(() => Promise.resolve({ id: 5 })), historico: jest.fn(() => Promise.resolve([{ id: 5 }])) };
    return { service: new TransferenciaConsultaService(calculo as any, repository as any), calculo, repository };
  };

  it('returns the cycle values with the current preparo of that cycle (ARR-05)', async () => {
    const { service, calculo, repository } = build();
    const resposta = await service.consultar('2026-12-20');
    expect(calculo.calcular).toHaveBeenCalledWith('2026-12-20');
    expect(repository.preparoAtual).toHaveBeenCalledWith('2026-12-18');
    expect(resposta).toMatchObject({ ciclo: { dataInicio: '2026-12-18' }, preparo: { id: 5 } });
  });

  it('without a date uses today in Brasília', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-22T01:30:00.000Z'));
    try {
      const { service, calculo } = build();
      await service.consultar();
      expect(calculo.calcular).toHaveBeenCalledWith('2026-12-21');
    } finally {
      jest.useRealTimers();
    }
  });

  it('lists the history (ARR-10)', async () => {
    const { service } = build();
    expect(await service.historico()).toEqual([{ id: 5 }]);
  });
});
