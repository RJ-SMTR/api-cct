import { ciclosAnteriores, cicloParaPreparoAutomatico } from './transferencia-arrecadacao.utils';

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
});
