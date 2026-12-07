import { cicloDoDia, ciclosCandidatos, descontoEmCentavos, escolherCiclo, hojeEmBrasilia, montarContas, percentualDoValorFinal, somarDias } from './proximo-pagamento.utils';

describe('proximo-pagamento.utils', () => {
  describe('hojeEmBrasilia', () => {
    it('at 21:30 BRT on Monday it is still Monday, although UTC is already Tuesday', () => {
      expect(hojeEmBrasilia(new Date('2026-12-08T00:30:00.000Z'))).toBe('2026-12-07');
    });
  });

  describe('cicloDoDia', () => {
    it.each([
      ['2026-11-19', { dataInicio: '2026-11-17', dataFim: '2026-11-19', dataPagamento: '2026-11-20' }],
      ['2026-11-21', { dataInicio: '2026-11-20', dataFim: '2026-11-23', dataPagamento: '2026-11-24' }],
      ['2026-12-07', { dataInicio: '2026-12-04', dataFim: '2026-12-07', dataPagamento: '2026-12-08' }],
    ])('%s belongs to the cycle %o', (dia, esperado) => {
      expect(cicloDoDia(dia)).toEqual(esperado);
    });
  });

  describe('somarDias', () => {
    it('crosses month and year boundaries', () => {
      expect(somarDias('2026-12-31', 1)).toBe('2027-01-01');
      expect(somarDias('2026-12-01', -1)).toBe('2026-11-30');
    });
  });

  describe('ciclosCandidatos', () => {
    it('returns the previous cycle and the cycle containing today', () => {
      const { anterior, atual } = ciclosCandidatos('2026-11-21');
      expect(anterior).toEqual({ dataInicio: '2026-11-17', dataFim: '2026-11-19', dataPagamento: '2026-11-20' });
      expect(atual).toEqual({ dataInicio: '2026-11-20', dataFim: '2026-11-23', dataPagamento: '2026-11-24' });
    });
  });

  describe('escolherCiclo', () => {
    // Banco de 23/11/2026: o ciclo de 17 a 19/11 (feriado de 20/11) foi gravado nas OPAs para 23/11.
    const situacaoAnterior = (dataPagamento: string | null, remetido: boolean) => ({ dataPagamento, remetido });

    it('on Saturday 21/11 shows the previous cycle, still to be paid on Monday 23/11', () => {
      expect(escolherCiclo('2026-11-21', situacaoAnterior('2026-11-23', false))).toBe('anterior');
    });

    it('on 23/11, before the remessa is sent, still shows the payment of 23/11', () => {
      expect(escolherCiclo('2026-11-23', situacaoAnterior('2026-11-23', false))).toBe('anterior');
    });

    it('on 23/11, after the remessa is sent, moves on to the payment of 24/11', () => {
      expect(escolherCiclo('2026-11-23', situacaoAnterior('2026-11-23', true))).toBe('atual');
    });

    it('on Monday 07/12 shows the cycle of 04 to 07/12, because the previous one was paid on Friday 04/12', () => {
      expect(escolherCiclo('2026-12-07', situacaoAnterior('2026-12-04', true))).toBe('atual');
    });

    it('uses the computed date of the previous cycle when it has no OPA', () => {
      // Ciclo de 01 a 03/12, pagamento calculado 04/12; hoje sexta 04/12, nada enviado.
      expect(escolherCiclo('2026-12-04', situacaoAnterior(null, false))).toBe('anterior');
      expect(escolherCiclo('2026-12-05', situacaoAnterior(null, false))).toBe('atual');
    });
  });

  describe('montarContas', () => {
    const pagadores = [
      { id: 1, nomeEmpresa: 'CONTA BILHETAGEM – CB', agencia: '4064', dvAgencia: '9', conta: '000600071084', dvConta: '8' },
      { id: 2, nomeEmpresa: 'CETT CTA ESTAB TARIFARIA TRANSP', agencia: '4064', dvAgencia: '9', conta: '000600071083', dvConta: '0' },
      { id: 3, nomeEmpresa: 'CONTA ROTATIVO', agencia: '4064', dvAgencia: '9', conta: '000566697069', dvConta: '7' },
    ];
    // Valores como o driver do pg devolve (numeric em texto, count em texto).
    const linhas = [
      { conta: 'bilhetagem' as const, grupo: 'VLT', total: '1000.005', agrupado: null, ordens: '3' },
      { conta: 'bilhetagem' as const, grupo: 'STPC', total: '250.10', agrupado: '250.10', ordens: '40' },
      { conta: 'bilhetagem' as const, grupo: 'Santa Cruz', total: '5000', agrupado: '0', ordens: '2' },
      { conta: 'cett' as const, grupo: 'STPL', total: '80.5', agrupado: '20.25', ordens: '10' },
    ];

    it('returns only Bilhetagem and CETT, never Rotativo', () => {
      expect(montarContas(linhas, pagadores).map((c) => c.conta)).toEqual(['bilhetagem', 'cett']);
    });

    it('sums the account from its groups and keeps the grouped part', () => {
      const [bilhetagem] = montarContas(linhas, pagadores);
      expect(bilhetagem.total).toBe(6250.11);
      expect(bilhetagem.agrupado).toBe(250.1);
      expect(bilhetagem.ordens).toBe(45);
    });

    it('lists every expected group, largest first, with zero for groups without orders', () => {
      const [bilhetagem, cett] = montarContas(linhas, pagadores);
      expect(bilhetagem.grupos.slice(0, 3)).toEqual([
        { grupo: 'Santa Cruz', tipo: 'consorcio', total: 5000, agrupado: 0, ordens: 2, desconto: null, totalComDesconto: 5000 },
        { grupo: 'VLT', tipo: 'consorcio', total: 1000.01, agrupado: 0, ordens: 3, desconto: null, totalComDesconto: 1000.01 },
        { grupo: 'STPC', tipo: 'modal', total: 250.1, agrupado: 250.1, ordens: 40, desconto: null, totalComDesconto: 250.1 },
      ]);
      expect(bilhetagem.grupos).toHaveLength(11);
      expect(bilhetagem.grupos[3]).toEqual({ grupo: 'GTU', tipo: 'consorcio', total: 0, agrupado: 0, ordens: 0, desconto: null, totalComDesconto: 0 });
      expect(cett.grupos.map((g) => g.grupo)).toEqual(['STPL', 'STPC', 'TEC']);
    });

    it('marks CETT as a forecast and shows agency and account with check digits', () => {
      const [bilhetagem, cett] = montarContas(linhas, pagadores);
      expect(bilhetagem).toMatchObject({ nome: 'Conta Bilhetagem', agencia: '4064-9', numeroConta: '000600071084-8', previsao: false });
      expect(cett).toMatchObject({ nome: 'Conta CETT', agencia: '4064-9', numeroConta: '000600071083-0', previsao: true });
    });

    it('returns zeroed accounts when the cycle has no orders', () => {
      const [bilhetagem, cett] = montarContas([], []);
      expect(bilhetagem).toMatchObject({ total: 0, agrupado: 0, ordens: 0, agencia: null, numeroConta: null });
      expect(cett.total).toBe(0);
    });

    it('without discounts, what the account needs is its total', () => {
      const [bilhetagem] = montarContas(linhas, pagadores);
      expect(bilhetagem).toMatchObject({ total: 6250.11, desconto: 0, totalComDesconto: 6250.11 });
    });

    it('applies the valid discount of each group and sums the account from the rounded groups', () => {
      const descontos = [
        { conta: 'bilhetagem' as const, grupo: 'Santa Cruz', percentual: '5.000000000000', vigenteDesde: '2026-12-04', alteradoEm: new Date('2026-12-07T13:00:00.000Z'), alteradoPor: 'Fulana' },
        { conta: 'bilhetagem' as const, grupo: 'VLT', percentual: '0.000000000000', vigenteDesde: '2026-12-04', alteradoEm: null, alteradoPor: null },
        // Same group name in another account must not leak into Bilhetagem.
        { conta: 'cett' as const, grupo: 'STPC', percentual: '50', vigenteDesde: '2026-12-01', alteradoEm: null, alteradoPor: null },
      ];
      const [bilhetagem] = montarContas(linhas, pagadores, descontos);
      const santaCruz = bilhetagem.grupos.find((g) => g.grupo === 'Santa Cruz');
      expect(santaCruz).toMatchObject({ total: 5000, totalComDesconto: 4750 });
      expect(santaCruz.desconto).toEqual({ percentual: 5, valor: 250, vigenteDesde: '2026-12-04', alteradoEm: '2026-12-07T13:00:00.000Z', alteradoPor: 'Fulana' });
      // Percent 0 ends the discount: no discount shown.
      expect(bilhetagem.grupos.find((g) => g.grupo === 'VLT').desconto).toBeNull();
      expect(bilhetagem.grupos.find((g) => g.grupo === 'STPC').desconto).toBeNull();
      expect(bilhetagem).toMatchObject({ total: 6250.11, desconto: 250, totalComDesconto: 6000.11 });
    });
  });

  describe('desconto a partir do valor final', () => {
    it.each([
      [4290023.18, 4075522.02],
      [3678659.65, 3494726.67],
      [1000.01, 950.01],
      [0.03, 0.01],
      [123456789.99, 0.01],
      [5000, 5000],
      [5000, 0],
    ])('total %p typed as %p comes back to exactly the typed cents', (total, valorFinal) => {
      const percentual = percentualDoValorFinal(total, valorFinal);
      const totalCentavos = Math.round(total * 100);
      expect(totalCentavos - descontoEmCentavos(totalCentavos, percentual)).toBe(Math.round(valorFinal * 100));
    });

    it('5% of Intersul: 100.000,00 typed as 95.000,00 is stored as 5%', () => {
      expect(percentualDoValorFinal(100000, 95000)).toBe(5);
    });

    it('rejects a final value above the total, below zero, or a group without value', () => {
      expect(() => percentualDoValorFinal(100, 100.01)).toThrow();
      expect(() => percentualDoValorFinal(100, -1)).toThrow();
      expect(() => percentualDoValorFinal(0, 0)).toThrow();
    });

    it('never discounts more than the total nor anything without a positive percent', () => {
      expect(descontoEmCentavos(1000, 100)).toBe(1000);
      expect(descontoEmCentavos(1000, 0)).toBe(0);
      expect(descontoEmCentavos(0, 5)).toBe(0);
    });
  });
});
