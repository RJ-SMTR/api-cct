import {
  PagamentoConciliacao,
  conciliarDevolucoesDoDia,
  conciliarSaidasDoDia,
  montarBlocos,
  situacaoLegada,
  situacaoPagamento,
  tipoConciliacao,
} from './extrato-conciliacao.utils';

let seq = 0;
/** Pagamento (detalhe_a) em reais; o matcher trabalha em centavos. */
const pg = (p: Partial<PagamentoConciliacao> & { headerArquivoId: number; valor: number }): PagamentoConciliacao => ({
  detalheAId: ++seq,
  nsa: p.headerArquivoId,
  formaLancamento: '41',
  situacao: 'pago',
  intersul: false,
  ...p,
});

describe('tipoConciliacao', () => {
  it('saída de pagamentos é débito com histórico de pagamento a fornecedor', () => {
    expect(tipoConciliacao('D', 'PAGAMENTO A FORNECEDOR')).toBe('saida');
    expect(tipoConciliacao('D', 'PAG FORNEC')).toBe('saida');
  });

  it('devolução é crédito com histórico de devolução de TED ou estorno de pagamento', () => {
    expect(tipoConciliacao('C', 'DEVOLUCAO DE TED')).toBe('devolucao');
    expect(tipoConciliacao('C', 'EST PG FOR')).toBe('devolucao');
  });

  it('outros históricos não são conciliáveis', () => {
    expect(tipoConciliacao('D', 'DEBITO AUTORIZADO')).toBeNull();
    expect(tipoConciliacao('D', 'ENVIO DE TED')).toBeNull();
    expect(tipoConciliacao('C', 'PIX RECEBIDO')).toBeNull();
    expect(tipoConciliacao('C', 'PAGAMENTO A FORNECEDOR')).toBeNull();
  });
});

describe('situacaoPagamento', () => {
  it.each([
    [3, '00', false, 'pago'],
    [5, '00', false, 'pago'], // pai que pagou a pendência
    [5, '00', true, 'devolvido_repago'], // filha: a tentativa dela voltou e o pai pagou depois
    [4, '02', false, 'devolvido'],
    [4, 'AL', false, 'rejeitado'],
    [4, null, false, 'rejeitado'],
    [2, 'BD', false, 'em_aberto'],
    [1, null, false, 'em_aberto'],
    [null, null, false, 'em_aberto'],
  ])('status %s / %s / tem pai %s -> %s', (status, motivo, temPai, esperado) => {
    expect(situacaoPagamento({ status, motivo, temPai })).toBe(esperado);
  });
});

describe('situacaoLegada', () => {
  // Fluxo antigo (até 02/2025): o detalhe_a não tem histórico e a ocorrência do retorno fica em detalhe_a.ocorrenciasCnab.
  it.each([
    ['00', 3, '00'],
    ['02', 4, '02'],
    ['AL', 4, 'AL'],
    ['AE', 4, 'AE'],
    [' AM ', 4, 'AM'],
    ['BD', 2, 'BD'],
    ['', null, null],
    [null, null, null],
  ])('ocorrência %p -> status %p, motivo %p', (ocorrencia, status, motivo) => {
    expect(situacaoLegada(ocorrencia)).toEqual({ status, motivo });
  });

  it('a situação vem igual à do histórico: 02 devolvido, AL rejeitado, 00 pago', () => {
    expect(situacaoPagamento({ ...situacaoLegada('02'), temPai: false })).toBe('devolvido');
    expect(situacaoPagamento({ ...situacaoLegada('AL'), temPai: false })).toBe('rejeitado');
    expect(situacaoPagamento({ ...situacaoLegada('00'), temPai: false })).toBe('pago');
  });
});

describe('montarBlocos', () => {
  it('agrupa por arquivo e separa TED (41) de crédito em conta (01 + 05)', () => {
    const blocos = montarBlocos([
      pg({ headerArquivoId: 1296, valor: 765000 }),
      pg({ headerArquivoId: 1296, valor: 970 }),
      pg({ headerArquivoId: 1296, valor: 14225, formaLancamento: '01' }),
      pg({ headerArquivoId: 1296, valor: 85, formaLancamento: '05' }),
    ]);
    expect(blocos.map((b) => [b.headerArquivoId, b.grupo, b.qtd, b.bruto])).toEqual([
      [1296, 'TED', 2, 76597000],
      [1296, 'CREDITO_CONTA', 2, 1431000],
    ]);
  });

  it('calcula rejeitados e os 5% da Intersul em centavos', () => {
    const [b] = montarBlocos([
      pg({ headerArquivoId: 1309, valor: 2122757.9, intersul: true }),
      pg({ headerArquivoId: 1309, valor: 100, situacao: 'rejeitado' }),
    ]);
    expect(b.rejeitados).toBe(10000);
    expect(b.intersul).toBe(10613790);
  });
});

describe('conciliarSaidasDoDia', () => {
  it('10/11/2026 CETT: cada linha do banco é um bloco (TED ou crédito em conta de um arquivo)', () => {
    const blocos = montarBlocos([
      pg({ headerArquivoId: 1296, valor: 765970 }),
      pg({ headerArquivoId: 1296, valor: 14225, formaLancamento: '01' }),
      pg({ headerArquivoId: 1296, valor: 85, formaLancamento: '05' }),
      pg({ headerArquivoId: 1305, valor: 1685642.54 }),
      pg({ headerArquivoId: 1305, valor: 37007.77, formaLancamento: '01' }),
      pg({ headerArquivoId: 1305, valor: 1187.67, formaLancamento: '05' }),
    ]);
    const r = conciliarSaidasDoDia(
      [
        { id: 5205, valor: 38195.44 },
        { id: 5206, valor: 1685642.54 },
        { id: 5207, valor: 14310 },
        { id: 5208, valor: 765970 },
      ],
      blocos,
    );
    expect(r.get(5208)).toMatchObject({ situacao: 'conciliado', diferenca: 0, blocos: [{ chave: '1296|TED' }] });
    expect(r.get(5207)).toMatchObject({ situacao: 'conciliado', blocos: [{ chave: '1296|CREDITO_CONTA' }] });
    expect(r.get(5206)).toMatchObject({ situacao: 'conciliado', blocos: [{ chave: '1305|TED' }] });
    expect(r.get(5205)).toMatchObject({ situacao: 'conciliado', blocos: [{ chave: '1305|CREDITO_CONTA' }] });
  });

  it('o valor do banco inclui os pagamentos devolvidos depois', () => {
    const blocos = montarBlocos([
      pg({ headerArquivoId: 1307, valor: 4112582.75 }),
      pg({ headerArquivoId: 1307, valor: 2200, situacao: 'devolvido' }),
    ]);
    const r = conciliarSaidasDoDia([{ id: 1, valor: 4114782.75 }], blocos);
    expect(r.get(1)).toMatchObject({ situacao: 'conciliado', diferenca: 0 });
  });

  it('13/11/2026 bilhetagem: desconta os 5% da Intersul, debitados à parte (DEBITO AUTORIZADO)', () => {
    const blocos = montarBlocos([
      pg({ headerArquivoId: 1309, valor: 2122757.9, intersul: true }),
      pg({ headerArquivoId: 1309, valor: 17591939.03 }),
    ]);
    const r = conciliarSaidasDoDia([{ id: 5244, valor: 19608559.03 }], blocos);
    expect(r.get(5244)).toMatchObject({
      situacao: 'conciliado',
      diferenca: 0,
      blocos: [{ chave: '1309|TED', semIntersul: true, semRejeitados: false }],
      valorIntersulDebitoAutorizado: 106137.9,
    });
  });

  it('antes de 17/11/2026 o retorno gravava a Intersul como lote x 1,05: desconta valor - valor/1,05', () => {
    // Lote de 2.000.000,00 gravado como 2.100.000,00; o banco debitou 2.000.000,00 + o outro pagamento.
    const blocos = montarBlocos([
      pg({ headerArquivoId: 1100, valor: 2100000, intersul: true }),
      pg({ headerArquivoId: 1100, valor: 500000 }),
    ]);
    const r = conciliarSaidasDoDia([{ id: 1, valor: 2500000 }], blocos);
    expect(r.get(1)).toMatchObject({
      situacao: 'conciliado',
      diferenca: 0,
      blocos: [{ chave: '1100|TED', semIntersul: true, valorIntersul: 100000 }],
      valorIntersulDebitoAutorizado: 100000,
    });
  });

  it('03 a 08/2026: a parte debitada à parte é o DEBITO AUTORIZADO do mesmo dia (bloco com Intersul)', () => {
    // 17/03/2026: NSA 1049 = 16.618.089,49; PAG FORNEC 16.354.727,56; DEBITO AUTORIZADO 263.361,93.
    const blocos = montarBlocos([
      pg({ headerArquivoId: 1049, valor: 1586517.64, intersul: true }),
      pg({ headerArquivoId: 1049, valor: 15031571.85 }),
    ]);
    const r = conciliarSaidasDoDia([{ id: 1, valor: 16354727.56 }], blocos, [263361.93]);
    expect(r.get(1)).toMatchObject({ situacao: 'conciliado', diferenca: 0, valorIntersulDebitoAutorizado: 263361.93 });
  });

  it('o DEBITO AUTORIZADO do dia não é descontado de bloco sem Intersul', () => {
    const blocos = montarBlocos([pg({ headerArquivoId: 1048, valor: 1000 })]);
    expect(conciliarSaidasDoDia([{ id: 1, valor: 950 }], blocos, [50]).get(1)).toMatchObject({ situacao: 'aproximado', diferenca: -50 });
  });

  it('10/11/2026 bilhetagem: o banco juntou dois arquivos do mesmo dia numa linha só', () => {
    const blocos = montarBlocos([
      pg({ headerArquivoId: 1301, valor: 1997952.01, intersul: true }),
      pg({ headerArquivoId: 1301, valor: 17142742.07 }),
      pg({ headerArquivoId: 1302, valor: 4201304.88 }),
      pg({ headerArquivoId: 1302, valor: 88572.5, formaLancamento: '01' }),
      pg({ headerArquivoId: 1302, valor: 535, formaLancamento: '05' }),
    ]);
    const r = conciliarSaidasDoDia(
      [
        { id: 5219, valor: 89107.5 },
        { id: 5220, valor: 23242101.36 },
      ],
      blocos,
    );
    expect(r.get(5219)).toMatchObject({ situacao: 'conciliado', blocos: [{ chave: '1302|CREDITO_CONTA' }] });
    expect(r.get(5220)?.situacao).toBe('conciliado');
    expect(r.get(5220)?.blocos.map((b) => b.chave)).toEqual(['1301|TED', '1302|TED']);
  });

  it('desconta os rejeitados antes do débito quando é isso que fecha', () => {
    const blocos = montarBlocos([
      pg({ headerArquivoId: 1289, valor: 54831.73 }),
      pg({ headerArquivoId: 1289, valor: 16938.33, situacao: 'rejeitado' }),
    ]);
    const r = conciliarSaidasDoDia([{ id: 1, valor: 54831.73 }], blocos);
    expect(r.get(1)).toMatchObject({ situacao: 'conciliado', blocos: [{ semRejeitados: true }] });
  });

  it('23/10/2026: o banco moveu um favorecido de TED para crédito em conta -> aproximado com a diferença', () => {
    const blocos = montarBlocos([
      pg({ headerArquivoId: 1270, valor: 3628790.38 }),
      pg({ headerArquivoId: 1270, valor: 71997.5, formaLancamento: '01' }),
    ]);
    const r = conciliarSaidasDoDia(
      [
        { id: 1, valor: 3625145.38 },
        { id: 2, valor: 75642.5 },
      ],
      blocos,
    );
    expect(r.get(1)).toMatchObject({ situacao: 'aproximado', diferenca: -3645, blocos: [{ chave: '1270|TED' }] });
    expect(r.get(2)).toMatchObject({ situacao: 'aproximado', diferenca: 3645, blocos: [{ chave: '1270|CREDITO_CONTA' }] });
  });

  it('sem bloco no dia (ou longe demais do valor): sem correspondência, com os blocos do dia como candidatos', () => {
    expect(conciliarSaidasDoDia([{ id: 1, valor: 100 }], []).get(1)).toMatchObject({ situacao: 'sem_correspondencia', blocos: [] });
    const blocos = montarBlocos([pg({ headerArquivoId: 9, valor: 500 })]);
    expect(conciliarSaidasDoDia([{ id: 1, valor: 100 }], blocos).get(1)).toMatchObject({
      situacao: 'sem_correspondencia',
      candidatos: ['9|TED'],
    });
  });

  it('prefere casar todas as linhas exatas a usar um bloco "guloso"', () => {
    // A linha de 300 casaria com {100, 200} ou com {300}; a de 100+200 só fecha se {300} ficar com a outra.
    const blocos = montarBlocos([
      pg({ headerArquivoId: 1, valor: 100 }),
      pg({ headerArquivoId: 2, valor: 200 }),
      pg({ headerArquivoId: 3, valor: 300 }),
      pg({ headerArquivoId: 4, valor: 50 }),
    ]);
    const r = conciliarSaidasDoDia(
      [
        { id: 1, valor: 300 },
        { id: 2, valor: 350 },
      ],
      blocos,
    );
    expect(r.get(1)?.situacao).toBe('conciliado');
    expect(r.get(2)?.situacao).toBe('conciliado');
  });
});

describe('conciliarSaidasDoDia - CETT, fluxo antigo (2024)', () => {
  it('05/11/2024: NSA 461 TED sem os 13 AL + NSA 462 numa linha; o crédito em conta da 461 na outra', () => {
    const blocos = montarBlocos([
      pg({ headerArquivoId: 461, valor: 764260 }),
      pg({ headerArquivoId: 461, valor: 51500, situacao: 'devolvido' }), // 50 x 1.030, voltam como EST PG FOR
      pg({ headerArquivoId: 461, valor: 13390, situacao: 'rejeitado' }), // 13 x 1.030 (AL)
      pg({ headerArquivoId: 461, valor: 10300, formaLancamento: '01' }),
      pg({ headerArquivoId: 462, valor: 1030 }),
    ]);
    const r = conciliarSaidasDoDia(
      [
        { id: 1572, valor: 816790 },
        { id: 1573, valor: 10300 },
      ],
      blocos,
    );
    expect(r.get(1572)).toMatchObject({ situacao: 'conciliado', diferenca: 0, blocos: [{ chave: '461|TED', semRejeitados: true }, { chave: '462|TED' }] });
    expect(r.get(1573)).toMatchObject({ situacao: 'conciliado', blocos: [{ chave: '461|CREDITO_CONTA' }] });
  });

  it('22/11/2024: NSA 470 TED sem os 8 AL', () => {
    const blocos = montarBlocos([
      pg({ headerArquivoId: 470, valor: 54590 }),
      pg({ headerArquivoId: 470, valor: 23690, situacao: 'devolvido' }),
      pg({ headerArquivoId: 470, valor: 8240, situacao: 'rejeitado' }),
    ]);
    expect(conciliarSaidasDoDia([{ id: 1271, valor: 78280 }], blocos).get(1271)).toMatchObject({
      situacao: 'conciliado',
      diferenca: 0,
      blocos: [{ chave: '470|TED', semRejeitados: true }],
    });
  });

  it('fluxo antigo da bilhetagem (21/01/2025): arquivo todo AL que o banco debitou ainda fecha pelo bruto', () => {
    const blocos = montarBlocos([
      pg({ headerArquivoId: 604, valor: 92362.59 }),
      pg({ headerArquivoId: 604, valor: 741.86, formaLancamento: '01', situacao: 'rejeitado' }),
      pg({ headerArquivoId: 609, valor: 32966.69 }),
    ]);
    expect(conciliarSaidasDoDia([{ id: 1378, valor: 741.86 }], blocos).get(1378)).toMatchObject({
      situacao: 'conciliado',
      blocos: [{ chave: '604|CREDITO_CONTA', semRejeitados: false }],
    });
  });

  it('06/12/2024: empate exato prefere o bloco pago ao arquivo todo rejeitado (AL)', () => {
    const blocos = montarBlocos([
      ...[542, 543, 544, 545, 546].map((h) => pg({ headerArquivoId: h, valor: 1030, situacao: 'rejeitado' })),
      pg({ headerArquivoId: 544, valor: 1030, formaLancamento: '01', situacao: 'rejeitado' }),
      pg({ headerArquivoId: 547, valor: 27810 }),
      pg({ headerArquivoId: 547, valor: 1030, formaLancamento: '01' }),
    ]);
    const r = conciliarSaidasDoDia(
      [
        { id: 2101, valor: 27810 },
        { id: 2102, valor: 1030 },
      ],
      blocos,
    );
    expect(r.get(2101)).toMatchObject({ situacao: 'conciliado', blocos: [{ chave: '547|TED' }] });
    expect(r.get(2101).blocos).toHaveLength(1);
    expect(r.get(2102)).toMatchObject({ situacao: 'conciliado', blocos: [{ chave: '547|CREDITO_CONTA' }] });
    expect(r.get(2102).blocos).toHaveLength(1);
  });
});

describe('conciliarDevolucoesDoDia', () => {
  const c = (detalheAId: number, valor: number, data = '2026-11-10') => ({ detalheAId, valor, data });

  it('um candidato de mesmo valor no dia: conciliado', () => {
    const r = conciliarDevolucoesDoDia('2026-11-10', [{ id: 1, valor: 2200 }], [c(10, 2200), c(11, 50)]);
    expect(r.get(1)).toEqual({ situacao: 'conciliado', detalheAIds: [10] });
  });

  it('valores repetidos no dia não têm desempate: ambíguo, com todos os candidatos', () => {
    const r = conciliarDevolucoesDoDia(
      '2026-11-05',
      [
        { id: 1, valor: 8.26 },
        { id: 2, valor: 8.26 },
      ],
      [c(10, 8.26, '2026-11-05'), c(11, 8.26, '2026-11-05')],
    );
    expect(r.get(1)).toEqual({ situacao: 'ambiguo', detalheAIds: [10, 11] });
    expect(r.get(2)).toEqual({ situacao: 'ambiguo', detalheAIds: [10, 11] });
  });

  it('sem candidato no dia: procura até 7 dias antes e marca como aproximado', () => {
    const r = conciliarDevolucoesDoDia('2026-11-10', [{ id: 1, valor: 715 }], [c(10, 715, '2026-11-06'), c(11, 715, '2026-11-01')]);
    expect(r.get(1)).toEqual({ situacao: 'aproximado', detalheAIds: [10] });
  });

  it('sem candidato nenhum: sem correspondência', () => {
    expect(conciliarDevolucoesDoDia('2026-11-10', [{ id: 1, valor: 60.6 }], []).get(1)).toEqual({
      situacao: 'sem_correspondencia',
      detalheAIds: [],
    });
  });
});
