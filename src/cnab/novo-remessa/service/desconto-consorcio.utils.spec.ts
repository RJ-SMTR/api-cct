import { calcularDescontos, DescontoVigente } from './desconto-consorcio.utils';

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

    expect(calcularDescontos([pagamento(1, 100000)], descontos, [10, 11]).pagamentos[0].descontos).toEqual([{ id: 10, descontoId: 10, valor: 500000 }]);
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
