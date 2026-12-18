import { calcularDescontos, calcularDescontosDoPreparo, DescontosDoCiclo, DescontoVigente, ParcelaAgrupado } from './desconto-consorcio.utils';

const desconto = (id: number, parcial: Partial<DescontoVigente>): DescontoVigente => ({ id, descontoId: id, efeito: 'retido', forma: 'percentual', quantia: 5, ...parcial });
const pagamento = (id: number, bruto: number | string) => ({ id, bruto });

describe('calcularDescontos', () => {
  it('discounts a percentage of the gross amount', () => {
    const { pagamentos, excluido } = calcularDescontos([pagamento(1, 100000)], [desconto(10, {})]);

    expect(excluido).toBe(false);
    expect(pagamentos).toEqual([{ id: 1, bruto: 10000000, liquido: 9500000, retido: 500000, debitoAParte: 0, descontos: [{ id: 10, descontoId: 10, valor: 500000 }] }]);
  });

  it('applies each discount to the gross amount and adds them up, in any order', () => {
    const descontos = [desconto(10, {}), desconto(11, { forma: 'valor', quantia: 1000 })];

    expect(calcularDescontos([pagamento(1, 100000)], descontos).pagamentos[0].liquido).toBe(9400000);
    expect(calcularDescontos([pagamento(1, 100000)], [...descontos].reverse()).pagamentos[0].liquido).toBe(9400000);
  });

  it('separates what is withheld from what is paid by a separate debit', () => {
    const descontos = [desconto(10, { efeito: 'debito_a_parte' }), desconto(11, { forma: 'valor', quantia: 1000 })];

    expect(calcularDescontos([pagamento(1, 100000)], descontos).pagamentos[0]).toMatchObject({ liquido: 9400000, retido: 100000, debitoAParte: 500000 });
  });

  it('rounds half a cent up, without binary rounding errors', () => {
    // 1.15% of R$ 10.00 = 11.5 cents; in floating point 1000 * 1.15 / 100 is 11.499999999999998.
    expect(calcularDescontos([pagamento(1, 10)], [desconto(10, { quantia: '1.15' })]).pagamentos[0].retido).toBe(12);
  });

  it('reads the gross amount from the decimal text of the database', () => {
    expect(calcularDescontos([pagamento(1, '2152457.44520')], [desconto(10, {})]).pagamentos[0]).toMatchObject({ bruto: 215245745, liquido: 204483458 });
  });

  it('splits the discount in proportion to the gross amounts, with the leftover cents on the largest payment', () => {
    const { pagamentos } = calcularDescontos([pagamento(1, 100), pagamento(2, 200), pagamento(3, 100)], [desconto(10, { forma: 'valor', quantia: 0.99 })]);

    expect(pagamentos.map((p) => p.retido)).toEqual([24, 51, 24]);
    expect(pagamentos.reduce((s, p) => s + p.retido, 0)).toBe(99);
  });

  it('does not take again an amount in R$ already discounted in the cycle, but keeps the percentage', () => {
    const descontos = [desconto(10, {}), desconto(11, { forma: 'valor', quantia: 1000 })];

    expect(calcularDescontos([pagamento(1, 100000)], descontos, new Map([[11, 100000]])).pagamentos[0].descontos).toEqual([{ id: 10, descontoId: 10, valor: 500000 }]);
  });

  it('takes only what is left of an amount in R$ partly discounted in the cycle', () => {
    const descontos = [desconto(11, { forma: 'valor', quantia: 100 })];

    expect(calcularDescontos([pagamento(1, 1000)], descontos, new Map([[11, 5000]])).pagamentos[0].descontos).toEqual([{ id: 11, descontoId: 11, valor: 5000 }]);
  });

  it('after a change of the amount in R$, takes the new amount minus what the cycle already took', () => {
    const descontos = [{ ...desconto(12, { forma: 'valor', quantia: 2000 }), descontoId: 11 }];

    expect(calcularDescontos([pagamento(1, 100000)], descontos, new Map([[11, 100000]])).pagamentos[0].retido).toBe(100000);
  });

  it('gives the same result when computed again for the same payments', () => {
    const entrada = [pagamento(1, 333.33), pagamento(2, 666.67)];
    const descontos = [desconto(10, { quantia: 7.77 }), desconto(11, { forma: 'valor', quantia: 1.01 })];

    expect(calcularDescontos(entrada, descontos)).toEqual(calcularDescontos(entrada, descontos));
  });

  it.each([
    ['equal to', 100],
    ['greater than', 100.01],
  ])('excludes the consortium when the discounts are %s the gross amount', (_caso, quantia) => {
    expect(calcularDescontos([pagamento(1, 40), pagamento(2, 60)], [desconto(10, { forma: 'valor', quantia })])).toEqual({ excluido: true, bruto: 10000, desconto: Math.round(quantia * 100), pagamentos: [] });
  });

  it('keeps the gross amount when there is no discount', () => {
    expect(calcularDescontos([pagamento(1, 100.5)], [])).toEqual({
      excluido: false,
      bruto: 10050,
      desconto: 0,
      pagamentos: [{ id: 1, bruto: 10050, liquido: 10050, retido: 0, debitoAParte: 0, descontos: [] }],
    });
  });

  it('returns nothing to pay nor discount when there are no payments', () => {
    expect(calcularDescontos([], [desconto(10, { forma: 'valor', quantia: 10 })])).toEqual({ excluido: false, bruto: 0, desconto: 0, pagamentos: [] });
  });
});

describe('calcularDescontosDoPreparo', () => {
  const C1 = '2026-12-11';
  const C2 = '2026-12-15';
  const parcela = (agrupadoId: number, consorcio: string, cicloInicio: string, valor: number, valorTotal = valor): ParcelaAgrupado => ({ agrupadoId, consorcio, cicloInicio, valor, valorTotal });
  const ciclo = (vigentes: DescontosDoCiclo['vigentes'] = [], jaAplicados: [number, number][] = []): DescontosDoCiclo => ({ vigentes, jaAplicados: new Map(jaAplicados) });

  it('gives the remessa amount and, for Intersul, the amount after the separate debit', () => {
    const vigentes = [
      { ...desconto(10, { efeito: 'debito_a_parte' }), consorcio: 'Intersul' },
      { ...desconto(11, { forma: 'valor', quantia: 1000 }), consorcio: 'Intersul' },
    ];

    const r = calcularDescontosDoPreparo([parcela(1, 'Intersul', C2, 100000), parcela(2, 'VLT', C2, 50.5)], new Map([[C2, ciclo(vigentes)]]));

    expect([...r.valores]).toEqual([
      [1, { lancamento: 94000, efetivado: 99000 }],
      [2, { lancamento: 50.5, efetivado: 50.5 }],
    ]);
    expect(r.aplicados).toEqual([
      { id: 10, agrupadoId: 1, cicloInicio: C2, valor: 5000 },
      { id: 11, agrupadoId: 1, cicloInicio: C2, valor: 1000 },
    ]);
    expect(r.excluidos).toEqual([]);
  });

  it('uses the discounts of each cycle when a payment holds orders of two cycles', () => {
    const ciclos = new Map([
      [
        C1,
        ciclo(
          [
            { ...desconto(10, { quantia: 5 }), consorcio: 'VLT' },
            { ...desconto(12, { forma: 'valor', quantia: 7 }), consorcio: 'VLT' },
          ],
          [[12, 700]],
        ),
      ],
      [C2, ciclo([{ ...desconto(11, { quantia: 6 }), descontoId: 10, consorcio: 'VLT' }])],
    ]);

    const r = calcularDescontosDoPreparo([parcela(1, 'VLT', C1, 100, 300), parcela(1, 'VLT', C2, 200, 300)], ciclos);

    expect(r.valores.get(1)).toEqual({ lancamento: 283, efetivado: 283 });
    expect(r.aplicados.map((a) => [a.id, a.cicloInicio, a.valor])).toEqual([
      [10, C1, 5],
      [11, C2, 12],
    ]);
  });

  it('limits the discounts of a cycle to its own orders and pays the other cycles of the payment', () => {
    // A late order of R$ 10 from a cycle that still owes R$ 1,000 of discount, in the same payment as R$ 100,000.
    const ciclos = new Map([
      [C1, ciclo([{ ...desconto(10, { quantia: 5 }), consorcio: 'Intersul' }, { ...desconto(11, { forma: 'valor', quantia: 1000 }), consorcio: 'Intersul' }])],
      [C2, ciclo()],
    ]);

    const r = calcularDescontosDoPreparo([parcela(1, 'Intersul', C1, 10, 100010), parcela(1, 'Intersul', C2, 100000, 100010)], ciclos);

    expect(r.valores.get(1)).toEqual({ lancamento: 100000, efetivado: 100000 });
    expect(r.aplicados).toEqual([
      { id: 10, agrupadoId: 1, cicloInicio: C1, valor: 0.5 },
      { id: 11, agrupadoId: 1, cicloInicio: C1, valor: 9.5 },
    ]);
    expect(r.excluidos).toEqual([]);
    expect(r.avisos).toEqual([
      { consorcio: 'Intersul', agrupados: [1], aviso: 'os descontos do ciclo de 2026-12-11 (R$ 1000.50) foram limitados ao valor das ordens desse ciclo (R$ 10.00)' },
    ]);
  });

  it('limits a separate debit as well, keeping what is withheld apart', () => {
    const ciclos = new Map([[C1, ciclo([{ ...desconto(10, { efeito: 'debito_a_parte', forma: 'valor', quantia: 30 }), consorcio: 'Intersul' }])], [C2, ciclo()]]);

    const r = calcularDescontosDoPreparo([parcela(1, 'Intersul', C1, 20, 120), parcela(1, 'Intersul', C2, 100, 120)], ciclos);

    expect(r.valores.get(1)).toEqual({ lancamento: 100, efetivado: 120 });
    expect(r.aplicados.map((a) => a.valor)).toEqual([20]);
  });

  it('leaves out, with the reason, only the consortium whose discounts reach the amount', () => {
    const vigentes = [{ ...desconto(10, { forma: 'valor', quantia: 60 }), consorcio: 'VLT' }];

    const r = calcularDescontosDoPreparo([parcela(1, 'VLT', C2, 20), parcela(2, 'VLT', C2, 40), parcela(3, 'GTU', C2, 30)], new Map([[C2, ciclo(vigentes)]]));

    expect([...r.valores.keys()]).toEqual([3]);
    expect(r.aplicados).toEqual([]);
    expect(r.excluidos).toEqual([{ consorcio: 'VLT', agrupados: [1, 2], motivo: 'os descontos do ciclo de 2026-12-15 (R$ 60.00) são maiores ou iguais ao valor (R$ 60.00)' }]);
  });

  it('fails instead of losing a discount when one payment holds orders of two consortiums', () => {
    expect(() => calcularDescontosDoPreparo([parcela(1, 'VLT', C2, 20, 50), parcela(1, 'GTU', C2, 30, 50)], new Map([[C2, ciclo()]]))).toThrow('mais de um consórcio');
  });

  it('fails instead of paying the gross amount when the discounts of a cycle were not read', () => {
    expect(() => calcularDescontosDoPreparo([parcela(1, 'VLT', C2, 20)], new Map())).toThrow('não foram lidos');
  });
});
