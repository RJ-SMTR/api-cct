import { calcularConta, ciclosAnteriores, cicloParaPreparoAutomatico, diferencasDeAprovacao, isContaPlaceholder, pendenciaCadastroArrecadacao, rotativoPorDia, valorRotativoCentavos } from './transferencia-arrecadacao.utils';

describe('transferencia-arrecadacao.utils', () => {
  describe('cicloParaPreparoAutomatico (ARR-13)', () => {
    const sexASeg = { dataInicio: '2026-12-18', dataFim: '2026-12-21', dataPagamento: '2026-12-22' };
    const terAQui = { dataInicio: '2026-12-22', dataFim: '2026-12-24', dataPagamento: '2026-12-25' };

    it('on Monday, the last day of the Friday–Monday cycle, picks that cycle', () => {
      expect(cicloParaPreparoAutomatico('2026-12-21')).toEqual(sexASeg);
    });

    it('on Tuesday, its payment day, still picks the Friday–Monday cycle', () => {
      expect(cicloParaPreparoAutomatico('2026-12-22')).toEqual(sexASeg);
    });

    it('on Thursday, the last day of the Tuesday–Thursday cycle, picks that cycle', () => {
      expect(cicloParaPreparoAutomatico('2026-12-24')).toEqual(terAQui);
    });

    it('on Friday, its payment day, still picks the Tuesday–Thursday cycle', () => {
      expect(cicloParaPreparoAutomatico('2026-12-25')).toEqual(terAQui);
    });

    it.each([
      ['Wednesday', '2026-12-23'],
      ['Saturday', '2026-12-26'],
      ['Sunday', '2026-12-27'],
    ])('on %s no cycle has ended and is still unpaid, so it returns null', (_dia, hoje) => {
      expect(cicloParaPreparoAutomatico(hoje)).toBeNull();
    });
  });

  describe('ciclosAnteriores (ARR-50)', () => {
    const ciclo = { dataInicio: '2026-12-18', dataFim: '2026-12-21', dataPagamento: '2026-12-22' };

    it('returns the 8 previous cycles by default, newest first and contiguous', () => {
      const anteriores = ciclosAnteriores(ciclo);
      expect(anteriores).toHaveLength(8);
      expect(anteriores[0]).toEqual({ dataInicio: '2026-12-15', dataFim: '2026-12-17', dataPagamento: '2026-12-18' });
      expect(anteriores[1]).toEqual({ dataInicio: '2026-12-11', dataFim: '2026-12-14', dataPagamento: '2026-12-15' });
      expect(anteriores[7]).toEqual({ dataInicio: '2026-11-20', dataFim: '2026-11-23', dataPagamento: '2026-11-24' });
      anteriores.forEach((anterior, i) => {
        const seguinte = i === 0 ? ciclo : anteriores[i - 1];
        expect(anterior.dataPagamento).toBe(seguinte.dataInicio);
      });
    });

    it('honours a smaller limit', () => {
      expect(ciclosAnteriores(ciclo, 2).map((c) => c.dataInicio)).toEqual(['2026-12-15', '2026-12-11']);
    });
  });

  describe('rotativoPorDia', () => {
    it('splits the Rotativo per day, counting guardadores, and the days add up to valorRotativoCentavos', () => {
      const linhas = [
        { userId: 2, dataOrdem: '2026-12-20', valor: '5.005' },
        { userId: 1, dataOrdem: '2026-12-18', valor: '10.004' },
        { userId: 1, dataOrdem: '2026-12-18', valor: '0.002' },
        { userId: 3, dataOrdem: '2026-12-18', valor: 1.5 },
        { userId: 1, dataOrdem: '2026-12-19', valor: '10.004' },
      ];
      const dias = rotativoPorDia(linhas);
      expect(dias).toEqual([
        { data: '2026-12-18', guardadores: 2, centavos: 1001 + 150 },
        { data: '2026-12-19', guardadores: 1, centavos: 1000 },
        { data: '2026-12-20', guardadores: 1, centavos: 501 },
      ]);
      expect(dias.reduce((s, d) => s + d.centavos, 0)).toBe(valorRotativoCentavos(linhas));
    });

    it('gives no days without orders', () => {
      expect(rotativoPorDia([])).toEqual([]);
    });
  });

  describe('valorRotativoCentavos (ARR-07, ARR-48)', () => {
    it('rounds per guardador and day, then adds: the ARR-07 example gives R$ 25,01', () => {
      const linhas = [
        { userId: 1, dataOrdem: '2026-12-18', valor: 10.004 },
        { userId: 1, dataOrdem: '2026-12-19', valor: 10.004 },
        { userId: 2, dataOrdem: '2026-12-20', valor: 5.005 },
      ];
      expect(valorRotativoCentavos(linhas)).toBe(2501);
    });

    it('rounds each guardador and day on its own: rounding only the total would give one cent more', () => {
      const linhas = [
        { userId: 1, dataOrdem: '2026-12-18', valor: 10.004 },
        { userId: 1, dataOrdem: '2026-12-19', valor: 10.004 },
      ];
      expect(valorRotativoCentavos(linhas)).toBe(2000);
    });

    it('adds the same guardador and day before rounding', () => {
      const linhas = [
        { userId: 1, dataOrdem: '2026-12-18', valor: 0.004 },
        { userId: 1, dataOrdem: '2026-12-18', valor: 0.004 },
      ];
      expect(valorRotativoCentavos(linhas)).toBe(1);
    });

    it('rounds half up', () => {
      expect(valorRotativoCentavos([{ userId: 1, dataOrdem: '2026-12-18', valor: 0.005 }])).toBe(1);
      expect(valorRotativoCentavos([{ userId: 1, dataOrdem: '2026-12-18', valor: 0.00499 }])).toBe(0);
    });

    it('accepts the numeric strings Postgres returns, without floating-point drift', () => {
      const linhas = [
        { userId: 1, dataOrdem: '2026-12-18', valor: '0.10000' },
        { userId: 1, dataOrdem: '2026-12-18', valor: '0.20000' },
        { userId: 2, dataOrdem: '2026-12-18', valor: '123456.78901' },
      ];
      expect(valorRotativoCentavos(linhas)).toBe(30 + 12345679);
    });

    it('returns 0 for no rows', () => {
      expect(valorRotativoCentavos([])).toBe(0);
    });
  });

  describe('calcularConta (ARR-09, ARR-46, ARR-50, ARR-51, ARR-52)', () => {
    const atual = (necessario: number, jaTransferido: number) => ({ cicloInicio: '2026-12-04', necessario, jaTransferido });
    const anterior = (cicloInicio: string, necessario: number, jaTransferido: number) => ({ cicloInicio, necessario, jaTransferido });

    it('ARR-50 example: R$ 1.000,00 needed and R$ 900,00 sent in the previous cycle carry R$ 100,00 into this one', () => {
      const r = calcularConta({ ciclo: atual(0, 0), anteriores: [anterior('2026-12-01', 100000, 90000)] });
      expect(r.pendencia).toEqual([{ cicloInicio: '2026-12-01', centavos: 10000 }]);
      expect(r.pendenciaTotal).toBe(10000);
      expect(r.aTransferir).toBe(10000);
      expect(r.parcelas).toEqual([{ cicloInicioOrigem: '2026-12-01', centavos: 10000 }]);
    });

    it('first transfer of a cycle: to transfer = needed, one parcel for the cycle itself', () => {
      const r = calcularConta({ ciclo: atual(123456, 0), anteriores: [] });
      expect(r.aTransferir).toBe(123456);
      expect(r.excedente).toBe(0);
      expect(r.parcelas).toEqual([{ cicloInicioOrigem: '2026-12-04', centavos: 123456 }]);
    });

    it('complement: only the difference over what was already sent (ARR-09, ARR-45)', () => {
      const r = calcularConta({ ciclo: atual(150000, 100000), anteriores: [] });
      expect(r.aTransferir).toBe(50000);
      expect(r.parcelas).toEqual([{ cicloInicioOrigem: '2026-12-04', centavos: 50000 }]);
    });

    it('adds the cycle difference and each carried difference, one parcel per origin cycle (ARR-51)', () => {
      const r = calcularConta({
        ciclo: atual(50000, 0),
        anteriores: [anterior('2026-12-01', 30000, 20000), anterior('2026-11-27', 7000, 2000)],
      });
      expect(r.aTransferir).toBe(50000 + 10000 + 5000);
      expect(r.parcelas).toEqual([
        { cicloInicioOrigem: '2026-12-04', centavos: 50000 },
        { cicloInicioOrigem: '2026-12-01', centavos: 10000 },
        { cicloInicioOrigem: '2026-11-27', centavos: 5000 },
      ]);
      expect(r.parcelas.reduce((soma, p) => soma + p.centavos, 0)).toBe(r.aTransferir);
    });

    it('an excess is shown but never offsets the cycle or the carried differences (ARR-46)', () => {
      const r = calcularConta({ ciclo: atual(100000, 130000), anteriores: [anterior('2026-12-01', 30000, 20000)] });
      expect(r.excedente).toBe(30000);
      expect(r.aTransferir).toBe(10000);
      expect(r.parcelas).toEqual([{ cicloInicioOrigem: '2026-12-01', centavos: 10000 }]);
    });

    it('previous cycles with an excess or fully sent carry nothing', () => {
      const r = calcularConta({
        ciclo: atual(0, 0),
        anteriores: [anterior('2026-12-01', 30000, 40000), anterior('2026-11-27', 5000, 5000)],
      });
      expect(r.pendencia).toEqual([]);
      expect(r.pendenciaTotal).toBe(0);
      expect(r.aTransferir).toBe(0);
      expect(r.parcelas).toEqual([]);
    });

    it('a fully sent cycle with nothing pending has nothing to transfer and no zero-cent parcel', () => {
      const r = calcularConta({ ciclo: atual(80000, 80000), anteriores: [] });
      expect(r.aTransferir).toBe(0);
      expect(r.excedente).toBe(0);
      expect(r.parcelas).toEqual([]);
    });
  });

  describe('diferencasDeAprovacao (ARR-29)', () => {
    it('returns nothing when every account matches', () => {
      const preparado = [{ conta: 'bilhetagem' as const, centavos: 1000 }, { conta: 'rotativo' as const, centavos: 200 }];
      expect(diferencasDeAprovacao(preparado, [...preparado].reverse())).toEqual([]);
    });

    it('lists each account whose value changed, appeared or disappeared, with both values', () => {
      expect(
        diferencasDeAprovacao(
          [{ conta: 'bilhetagem', centavos: 1000 }, { conta: 'rotativo', centavos: 200 }],
          [{ conta: 'bilhetagem', centavos: 1500 }],
        ),
      ).toEqual([
        { conta: 'bilhetagem', preparado: 1000, recalculado: 1500 },
        { conta: 'rotativo', preparado: 200, recalculado: 0 },
      ]);
      expect(diferencasDeAprovacao([], [{ conta: 'rotativo', centavos: 300 }])).toEqual([{ conta: 'rotativo', preparado: 0, recalculado: 300 }]);
    });
  });

  describe('pendenciaCadastroArrecadacao (ARR-19, ARR-32)', () => {
    it('blocks a missing payer or a placeholder account first', () => {
      expect(pendenciaCadastroArrecadacao(null)).toMatch(/dados bancários/);
      expect(pendenciaCadastroArrecadacao({ conta: '000000000000', cpfCnpj: null })).toMatch(/dados bancários/);
    });

    it.each([null, '', '   ', '00000000000000'])('blocks the CPF/CNPJ %p, which goes into the CNAB header', (cpfCnpj) => {
      expect(pendenciaCadastroArrecadacao({ conta: '000611112222', cpfCnpj })).toBe('A conta Arrecadação ainda não tem o CPF/CNPJ cadastrado.');
    });

    it('lets a complete registration through', () => {
      expect(pendenciaCadastroArrecadacao({ conta: '000611112222', cpfCnpj: '546037000110' })).toBeNull();
    });
  });

  describe('isContaPlaceholder (ARR-19, ARR-32)', () => {
    it.each(['000000000000', '', '   ', null, undefined])('treats %p as placeholder', (conta) => {
      expect(isContaPlaceholder(conta)).toBe(true);
    });

    it('treats a real account as real', () => {
      expect(isContaPlaceholder('000600071084')).toBe(false);
    });
  });
});
