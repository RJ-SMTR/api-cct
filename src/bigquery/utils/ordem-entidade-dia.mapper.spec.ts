import { entidadeDiaParaOrdem, NOME_CONSORCIO_JAE } from './ordem-entidade-dia.mapper';

describe('entidadeDiaParaOrdem', () => {
  const linha = { dataOrdem: '2026-12-21', id: 1, cnpjEntidade: '48707842000104', valorRepasseLiquido: 1000 };

  it('JAE-02 grava o consórcio JAE, o id negativo e o idOrdemPagamento JAE-<id>', () => {
    const ordem = entidadeDiaParaOrdem(linha);
    expect(ordem.consorcio).toBe(NOME_CONSORCIO_JAE);
    expect(ordem.id).toBe(-1);
    expect(ordem.idOrdemPagamento).toBe('JAE-1');
    expect(ordem.dataOrdem).toBe('2026-12-21');
    expect(ordem.operadoraCpfCnpj).toBe('48707842000104');
    expect(ordem.valorTotalTransacaoLiquido).toBe(1000);
  });

  it('JAE-02 nunca devolve um id positivo, que colidiria com o bqId das ordens de consórcio', () => {
    expect(entidadeDiaParaOrdem({ ...linha, id: 987654 }).id).toBe(-987654);
  });

  it('JAE-02 usa data_ordem à meia-noite de Brasília como dataCaptura, que é o que o agrupamento filtra', () => {
    const ordem = entidadeDiaParaOrdem(linha);
    expect(new Date(ordem.dataCaptura).toISOString()).toBe('2026-12-21T03:00:00.000Z');
  });

  it('JAE-02 arredonda o valor para 2 casas', () => {
    expect(entidadeDiaParaOrdem({ ...linha, valorRepasseLiquido: 1234.5678 }).valorTotalTransacaoLiquido).toBe(1234.57);
    expect(entidadeDiaParaOrdem({ ...linha, valorRepasseLiquido: '1000.0' }).valorTotalTransacaoLiquido).toBe(1000);
  });

  it('JAE-03 compara só os dígitos do CNPJ (máscara e espaços não contam)', () => {
    expect(entidadeDiaParaOrdem({ ...linha, cnpjEntidade: ' 48.707.842/0001-04 ' }).operadoraCpfCnpj).toBe('48707842000104');
  });

  it('JAE-03 deixa o CNPJ nulo quando a linha não traz documento, para a ordem ser ignorada pelo sincronismo', () => {
    expect(entidadeDiaParaOrdem({ ...linha, cnpjEntidade: '' }).operadoraCpfCnpj).toBeNull();
  });

  it('JAE-02 não leva gratuidade nem consórcio de origem', () => {
    const ordem = entidadeDiaParaOrdem(linha);
    expect(ordem.valorGratuidade).toBeNull();
    expect(ordem.idConsorcio).toBeNull();
  });
});
