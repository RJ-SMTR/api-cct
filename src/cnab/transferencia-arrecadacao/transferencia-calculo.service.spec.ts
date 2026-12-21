import { HttpException, HttpStatus } from '@nestjs/common';
import { cicloDoDia } from '../novo-remessa/service/proximo-pagamento.utils';
import { TransferenciaCalculoService } from './transferencia-calculo.service';

describe('TransferenciaCalculoService', () => {
  /**
   * `bilhetagem`: R$ needed by the Bilhetagem account per cycle start; `pagamento`: payment date on the OPAs.
   * `transferido`: cents already transferred per account and origin cycle.
   */
  const build = (cenario: {
    bilhetagem?: Record<string, number>;
    pagamento?: Record<string, string>;
    guardador?: Record<string, { userId: number; dataOrdem: string; valor: string }[]>;
    transferido?: Partial<Record<'bilhetagem' | 'rotativo', Record<string, number>>>;
    primeiro?: string | null;
    grupos?: object[];
  }) => {
    const proximoPagamento = {
      proximoPagamento: jest.fn(({ data }: { data: string }) => {
        const ciclo = cicloDoDia(data);
        return Promise.resolve({
          ciclo: { dataInicio: ciclo.dataInicio, dataFim: ciclo.dataFim },
          dataPagamento: cenario.pagamento?.[ciclo.dataInicio] ?? ciclo.dataPagamento,
          contas: [
            { conta: 'bilhetagem', totalComDesconto: cenario.bilhetagem?.[ciclo.dataInicio] ?? 0, grupos: cenario.grupos ?? [] },
            { conta: 'cett', totalComDesconto: 999999 },
          ],
        });
      }),
    };
    const repository = {
      linhasGuardador: jest.fn((inicio: string) => Promise.resolve(cenario.guardador?.[inicio] ?? [])),
      jaTransferidoPorCiclo: jest.fn((conta: 'bilhetagem' | 'rotativo', ciclos: string[]) =>
        Promise.resolve(new Map(ciclos.map((c) => [c, cenario.transferido?.[conta]?.[c] ?? 0]))),
      ),
      primeiroCicloRegistrado: jest.fn(() => Promise.resolve(cenario.primeiro === undefined ? null : cenario.primeiro)),
    };
    return { service: new TransferenciaCalculoService(proximoPagamento as any, repository as any), proximoPagamento, repository };
  };

  it('Bilhetagem needs what "Próximo pagamento" shows for the Bilhetagem account of the same cycle, in cents (ARR-06)', async () => {
    const { service, proximoPagamento } = build({ bilhetagem: { '2026-12-18': 1234567.89 }, pagamento: { '2026-12-18': '2026-12-23' } });
    const calculo = await service.calcular('2026-12-20', '2026-12-21');
    expect(proximoPagamento.proximoPagamento).toHaveBeenCalledWith({ data: '2026-12-20' });
    expect(calculo.ciclo).toEqual({ dataInicio: '2026-12-18', dataFim: '2026-12-21', dataPagamento: '2026-12-23' });
    expect(calculo.contas.bilhetagem).toMatchObject({ necessario: 123456789, aTransferir: 123456789, parcelas: [{ cicloInicioOrigem: '2026-12-18', centavos: 123456789 }] });
  });

  it('Rotativo needs the guardador orders of the cycle rounded per guardador and day (ARR-07)', async () => {
    const { service, repository } = build({
      guardador: {
        '2026-12-18': [
          { userId: 1, dataOrdem: '2026-12-18', valor: '10.004' },
          { userId: 1, dataOrdem: '2026-12-19', valor: '10.004' },
          { userId: 2, dataOrdem: '2026-12-20', valor: '5.005' },
        ],
      },
    });
    const calculo = await service.calcular('2026-12-18', '2026-12-21');
    expect(repository.linhasGuardador).toHaveBeenCalledWith('2026-12-18', '2026-12-21');
    expect(calculo.contas.rotativo).toMatchObject({ necessario: 2501, aTransferir: 2501 });
  });

  it('subtracts what was already transferred for the cycle and shows an excess (ARR-08, ARR-09)', async () => {
    const { service } = build({
      bilhetagem: { '2026-12-18': 1000 },
      transferido: { bilhetagem: { '2026-12-18': 80000 }, rotativo: { '2026-12-18': 500 } },
    });
    const { contas } = await service.calcular('2026-12-18', '2026-12-21');
    expect(contas.bilhetagem).toMatchObject({ necessario: 100000, jaTransferido: 80000, aTransferir: 20000, excedente: 0 });
    expect(contas.rotativo).toMatchObject({ necessario: 0, jaTransferido: 500, aTransferir: 0, excedente: 500 });
  });

  it('carries the shortfall of earlier paid cycles, from the first registered cycle on (ARR-50, ARR-51)', async () => {
    const { service, repository } = build({
      primeiro: '2026-12-11',
      bilhetagem: { '2026-12-15': 1000, '2026-12-11': 500, '2026-12-08': 7777 },
      transferido: { bilhetagem: { '2026-12-15': 90000, '2026-12-11': 50000 } },
      guardador: { '2026-12-11': [{ userId: 1, dataOrdem: '2026-12-12', valor: '3.00' }] },
    });
    const { contas } = await service.calcular('2026-12-18', '2026-12-19');
    expect(contas.bilhetagem.pendencia).toEqual([{ cicloInicio: '2026-12-15', centavos: 10000 }]);
    expect(contas.bilhetagem.aTransferir).toBe(10000);
    expect(contas.rotativo.pendencia).toEqual([{ cicloInicio: '2026-12-11', centavos: 300 }]);
    expect(repository.jaTransferidoPorCiclo).toHaveBeenCalledWith('bilhetagem', ['2026-12-18', '2026-12-15', '2026-12-11']);
  });

  it('leaves out an earlier cycle whose payment date is today or later: it can still be complemented itself (ARR-50, ARR-52)', async () => {
    const { service } = build({ primeiro: '2026-12-01', bilhetagem: { '2026-12-15': 1000 }, pagamento: { '2026-12-15': '2026-12-21' } });
    const { contas } = await service.calcular('2026-12-18', '2026-12-21');
    expect(contas.bilhetagem.pendencia).toEqual([]);
  });

  it('looks at no earlier cycle before any transfer was registered', async () => {
    const { service, proximoPagamento } = build({ primeiro: null, bilhetagem: { '2026-12-15': 1000 } });
    const { contas } = await service.calcular('2026-12-18', '2026-12-30');
    expect(contas.bilhetagem.pendencia).toEqual([]);
    expect(proximoPagamento.proximoPagamento).toHaveBeenCalledTimes(1);
  });

  it('looks back at most 8 cycles', async () => {
    const { service, proximoPagamento } = build({ primeiro: '2026-01-02' });
    await service.calcular('2026-12-18', '2026-12-30');
    expect(proximoPagamento.proximoPagamento).toHaveBeenCalledTimes(1 + 8);
  });

  it.each(['2026-02-30', '2026-13-45', '18/12/2026', '', 'x'])('rejects the invalid date %p with 400 before querying (ARR-11)', async (data) => {
    const { service, proximoPagamento } = build({});
    const erro = await service.calcular(data, '2026-12-21').catch((e) => e);
    expect(erro).toBeInstanceOf(HttpException);
    expect(erro.getStatus()).toBe(HttpStatus.BAD_REQUEST);
    expect(proximoPagamento.proximoPagamento).not.toHaveBeenCalled();
  });

  it('propagates a failure of "Próximo pagamento" (ARR-21)', async () => {
    const { service, proximoPagamento } = build({});
    proximoPagamento.proximoPagamento.mockRejectedValueOnce(new Error('cadastro de descontos ilegível'));
    await expect(service.calcular('2026-12-18', '2026-12-21')).rejects.toThrow('cadastro de descontos ilegível');
  });

  describe('detalhar', () => {
    const grupo = (nome: string, total: number, retido: number, descontos: object[] = []) => ({
      grupo: nome,
      tipo: 'consorcio',
      total,
      agrupado: total,
      ordens: 3,
      retido,
      debitoAParte: 0,
      foraDaRemessa: false,
      descontos,
      totalComDesconto: Math.round((total - retido) * 100) / 100,
    });

    it('lists each Bilhetagem group with its discounts and each Rotativo day, in cents, adding up to the "necessário"', async () => {
      const { service, proximoPagamento, repository } = build({
        bilhetagem: { '2026-12-18': 1450.5 },
        pagamento: { '2026-12-18': '2026-12-23' },
        grupos: [
          grupo('Internorte', 1000.25, 100, [{ descontoId: 9, descritivo: 'Acordo', efeito: 'reter', forma: 'fixo', quantia: 100, valor: 100 }]),
          { ...grupo('VLT', 550.25, 0), tipo: 'modal' },
        ],
        guardador: { '2026-12-18': [{ userId: 1, dataOrdem: '2026-12-19', valor: '10.004' }] },
      });
      const detalhe = await service.detalhar('2026-12-20');
      expect(proximoPagamento.proximoPagamento).toHaveBeenCalledWith({ data: '2026-12-20' });
      expect(repository.linhasGuardador).toHaveBeenCalledWith('2026-12-18', '2026-12-21');
      expect(detalhe.ciclo).toEqual({ dataInicio: '2026-12-18', dataFim: '2026-12-21', dataPagamento: '2026-12-23' });
      expect(detalhe.bilhetagem.necessario).toBe(145050);
      expect(detalhe.bilhetagem.grupos).toEqual([
        expect.objectContaining({ grupo: 'Internorte', tipo: 'consorcio', total: 100025, retido: 10000, necessario: 90025, descontos: [expect.objectContaining({ descontoId: 9, valor: 10000, quantia: 100 })] }),
        expect.objectContaining({ grupo: 'VLT', tipo: 'modal', total: 55025, retido: 0, necessario: 55025, descontos: [] }),
      ]);
      expect(detalhe.bilhetagem.grupos.reduce((s, g) => s + g.necessario, 0)).toBe(detalhe.bilhetagem.necessario);
      expect(detalhe.rotativo).toEqual({ necessario: 1000, dias: [{ data: '2026-12-19', guardadores: 1, centavos: 1000 }] });
    });

    it('keeps a discount with nothing taken as null', async () => {
      const { service } = build({ grupos: [grupo('Santa Cruz', 0, 0, [{ descontoId: 1, descritivo: 'x', efeito: 'reter', forma: 'fixo', quantia: 50, valor: null }])] });
      const { bilhetagem } = await service.detalhar('2026-12-18');
      expect(bilhetagem.grupos[0].descontos[0].valor).toBeNull();
    });

    it('rejects an invalid date with 400 before querying', async () => {
      const { service, proximoPagamento } = build({});
      const erro = await service.detalhar('2026-02-30').catch((e) => e);
      expect(erro.getStatus()).toBe(HttpStatus.BAD_REQUEST);
      expect(proximoPagamento.proximoPagamento).not.toHaveBeenCalled();
    });
  });
});
