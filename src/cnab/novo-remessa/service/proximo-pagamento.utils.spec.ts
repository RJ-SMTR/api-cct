import { cicloDoDia, ciclosCandidatos, escolherCiclo, hojeEmBrasilia, montarContas, somarDias } from './proximo-pagamento.utils';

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
        { grupo: 'Santa Cruz', tipo: 'consorcio', total: 5000, agrupado: 0, ordens: 2 },
        { grupo: 'VLT', tipo: 'consorcio', total: 1000.01, agrupado: 0, ordens: 3 },
        { grupo: 'STPC', tipo: 'modal', total: 250.1, agrupado: 250.1, ordens: 40 },
      ]);
      expect(bilhetagem.grupos).toHaveLength(11);
      expect(bilhetagem.grupos[3]).toEqual({ grupo: 'GTU', tipo: 'consorcio', total: 0, agrupado: 0, ordens: 0 });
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
  });
});
