import { calcularDescontosDoPreparo } from './desconto-consorcio.utils';
import { ContaProximoPagamentoResposta, DescontoConsorcioCiclo, cicloDoDia, ciclosCandidatos, escolherCiclo, hojeEmBrasilia, montarContas, somarDias } from './proximo-pagamento.utils';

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
        { grupo: 'Santa Cruz', tipo: 'consorcio', total: 5000, agrupado: 0, ordens: 2, retido: 0, debitoAParte: 0, foraDaRemessa: false, descontos: [], totalComDesconto: 5000 },
        { grupo: 'VLT', tipo: 'consorcio', total: 1000.01, agrupado: 0, ordens: 3, retido: 0, debitoAParte: 0, foraDaRemessa: false, descontos: [], totalComDesconto: 1000.01 },
        { grupo: 'STPC', tipo: 'modal', total: 250.1, agrupado: 250.1, ordens: 40, retido: 0, debitoAParte: 0, foraDaRemessa: false, descontos: [], totalComDesconto: 250.1 },
      ]);
      expect(bilhetagem.grupos).toHaveLength(11);
      expect(bilhetagem.grupos[3]).toEqual({ grupo: 'GTU', tipo: 'consorcio', total: 0, agrupado: 0, ordens: 0, retido: 0, debitoAParte: 0, foraDaRemessa: false, descontos: [], totalComDesconto: 0 });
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

    const desconto = (descontoId: number, consorcio: string, parcial: Partial<DescontoConsorcioCiclo> = {}): DescontoConsorcioCiclo => ({ id: descontoId + 100, descontoId, consorcio, efeito: 'retido', forma: 'percentual', quantia: '5.00', descritivo: 'Desconto judicial', ...parcial });
    const grupoDe = (conta: ContaProximoPagamentoResposta, nome: string) => conta.grupos.find((g) => g.grupo === nome);

    it('applies the discounts of each consortium and sums the account from the rounded groups', () => {
      const [bilhetagem] = montarContas(linhas, pagadores, [desconto(1, 'Santa Cruz'), desconto(2, 'Santa Cruz', { forma: 'valor', quantia: '100.50', descritivo: 'Multa' })]);

      expect(grupoDe(bilhetagem, 'Santa Cruz')).toMatchObject({
        total: 5000,
        retido: 350.5,
        debitoAParte: 0,
        foraDaRemessa: false,
        totalComDesconto: 4649.5,
        descontos: [
          { descontoId: 1, descritivo: 'Desconto judicial', efeito: 'retido', forma: 'percentual', quantia: 5, valor: 250 },
          { descontoId: 2, descritivo: 'Multa', efeito: 'retido', forma: 'valor', quantia: 100.5, valor: 100.5 },
        ],
      });
      expect(grupoDe(bilhetagem, 'VLT')).toMatchObject({ retido: 0, descontos: [], totalComDesconto: 1000.01 });
      expect(bilhetagem).toMatchObject({ total: 6250.11, desconto: 350.5, debitoAParte: 0, totalComDesconto: 5899.61 });
    });

    it('a separate debit is shown but does not reduce what the account needs', () => {
      const intersul = [{ conta: 'bilhetagem' as const, grupo: 'Intersul', total: '100000', agrupado: null, ordens: '1' }];

      const [bilhetagem] = montarContas(intersul, pagadores, [desconto(1, 'Intersul', { efeito: 'debito_a_parte' }), desconto(2, 'Intersul', { forma: 'valor', quantia: '1000' })]);

      expect(grupoDe(bilhetagem, 'Intersul')).toMatchObject({ total: 100000, retido: 1000, debitoAParte: 5000, totalComDesconto: 99000 });
      expect(bilhetagem).toMatchObject({ desconto: 1000, debitoAParte: 5000, totalComDesconto: 99000 });
    });

    it('a consortium whose discounts reach its total is out of the remessa and needs nothing', () => {
      const [bilhetagem] = montarContas(linhas, pagadores, [desconto(1, 'VLT', { forma: 'valor', quantia: '1000.01' })]);

      expect(grupoDe(bilhetagem, 'VLT')).toMatchObject({ total: 1000.01, foraDaRemessa: true, retido: 0, totalComDesconto: 0, descontos: [{ descontoId: 1, valor: null }] });
      expect(bilhetagem).toMatchObject({ total: 6250.11, desconto: 0, totalComDesconto: 5250.1 });
    });

    it('keeps listing the discounts of a consortium without orders yet, taking nothing', () => {
      const [bilhetagem] = montarContas(linhas, pagadores, [desconto(1, 'GTU')]);

      expect(grupoDe(bilhetagem, 'GTU')).toMatchObject({ total: 0, foraDaRemessa: false, totalComDesconto: 0, descontos: [{ descontoId: 1, valor: null }] });
    });

    describe('when the cycle is already prepared', () => {
      const intersul = (total: string) => [{ conta: 'bilhetagem' as const, grupo: 'Intersul', total, agrupado: total, ordens: '2' }];
      const aplicado = (descontoId: number, valor: string, parcial: Partial<DescontoConsorcioCiclo> = {}) => ({ ...desconto(descontoId, 'Intersul', parcial), valor });
      const contas = (total: string, vigentes: DescontoConsorcioCiclo[], preparado: string, aplicados: ReturnType<typeof aplicado>[]) => montarContas(intersul(total), pagadores, vigentes, { valores: [{ grupo: 'Intersul', preparado }], aplicados });

      it('uses what was taken in the preparation, not the discount changed afterwards', () => {
        const [bilhetagem] = contas('100000', [desconto(1, 'Intersul', { id: 200, forma: 'valor', quantia: '2000' })], '100000', [aplicado(1, '1000', { forma: 'valor', quantia: '1000' })]);

        expect(grupoDe(bilhetagem, 'Intersul')).toMatchObject({ retido: 1000, totalComDesconto: 99000, foraDaRemessa: false, descontos: [{ descontoId: 1, quantia: 1000, valor: 1000 }] });
        expect(bilhetagem).toMatchObject({ desconto: 1000, totalComDesconto: 99000 });
      });

      it('keeps a separate debit ended after the preparation and ignores a discount created after it', () => {
        const [bilhetagem] = contas('100000', [desconto(2, 'Intersul')], '100000', [aplicado(1, '5000', { efeito: 'debito_a_parte' })]);

        const grupo = grupoDe(bilhetagem, 'Intersul');
        expect(grupo).toMatchObject({ retido: 0, debitoAParte: 5000, totalComDesconto: 100000 });
        expect(grupo.descontos.map((d) => d.descontoId)).toEqual([1]);
      });

      it('a discount that would reach the total does not take a prepared payment out of the remessa', () => {
        const [bilhetagem] = contas('100', [desconto(1, 'Intersul', { forma: 'valor', quantia: '500' })], '100', []);

        expect(grupoDe(bilhetagem, 'Intersul')).toMatchObject({ foraDaRemessa: false, retido: 0, totalComDesconto: 100, descontos: [] });
      });

      it('orders still to prepare get the current discounts, with an amount in R$ taken once per cycle', () => {
        const fixo = { forma: 'valor' as const, quantia: '1000' };
        const [bilhetagem] = contas('100500', [desconto(1, 'Intersul', fixo), desconto(2, 'Intersul')], '100000', [aplicado(1, '1000', fixo), aplicado(2, '5000')]);

        expect(grupoDe(bilhetagem, 'Intersul')).toMatchObject({
          retido: 6025,
          totalComDesconto: 94475,
          descontos: [
            { descontoId: 1, valor: 1000 },
            { descontoId: 2, valor: 5025 },
          ],
        });
      });

      it('orders still to prepare take only what is left of an amount in R$ partly taken', () => {
        const fixo = { forma: 'valor' as const, quantia: '1000' };
        const [bilhetagem] = contas('150000', [desconto(1, 'Intersul', fixo)], '100000', [aplicado(1, '400', fixo)]);

        expect(grupoDe(bilhetagem, 'Intersul')).toMatchObject({ retido: 1000, totalComDesconto: 149000, descontos: [{ descontoId: 1, valor: 1000 }] });
      });

      it('counts the gross amount of the rest when its discounts reach it, so the account is never short', () => {
        const [bilhetagem] = contas('100050', [desconto(1, 'Intersul', { forma: 'valor', quantia: '80' })], '100000', []);

        expect(grupoDe(bilhetagem, 'Intersul')).toMatchObject({ foraDaRemessa: false, retido: 0, totalComDesconto: 100050, descontos: [{ descontoId: 1, valor: null }] });
      });
    });

    it('never discounts modais nor gratuidade', () => {
      const [bilhetagem, cett] = montarContas(linhas, pagadores, [desconto(1, 'STPC'), desconto(2, 'STPL')]);

      expect(grupoDe(bilhetagem, 'STPC')).toMatchObject({ descontos: [], totalComDesconto: 250.1 });
      expect(cett).toMatchObject({ total: 80.5, desconto: 0, totalComDesconto: 80.5 });
    });

    it.each(['0.01', '1000.005', '4290023.18', '123456789.994'])('gives the same amounts as the remessa for the same orders (total %s)', (total) => {
      const descontos = [desconto(1, 'Intersul', { efeito: 'debito_a_parte' }), desconto(2, 'Intersul', { quantia: '3.33' }), desconto(3, 'Intersul', { forma: 'valor', quantia: '250.07' })];
      const cicloInicio = '2026-12-15';

      const grupo = grupoDe(montarContas([{ conta: 'bilhetagem', grupo: 'Intersul', total, agrupado: null, ordens: '1' }], [], descontos)[0], 'Intersul');
      const preparo = calcularDescontosDoPreparo([{ agrupadoId: 1, consorcio: 'Intersul', cicloInicio, valor: total, valorTotal: total }], new Map([[cicloInicio, { vigentes: descontos, jaAplicados: new Map() }]]));

      expect(grupo.foraDaRemessa).toBe(preparo.excluidos.length === 1);
      expect(grupo.totalComDesconto).toBe(preparo.valores.get(1)?.efetivado ?? 0);
      expect(grupo.totalComDesconto - grupo.debitoAParte).toBeCloseTo(preparo.valores.get(1)?.lancamento ?? 0, 2);
    });
  });
});
