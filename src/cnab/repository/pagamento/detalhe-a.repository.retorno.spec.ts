import { DetalheARepository } from './detalhe-a.repository';

describe('DetalheARepository.getDetalheARetorno', () => {
  const executar = async (contaPagador?: string, numeroDocumentoEmpresa?: number) => {
    const queryRunner = {
      connect: jest.fn(),
      release: jest.fn(),
      query: jest.fn().mockResolvedValue([]),
    };
    const repo = new DetalheARepository(undefined as any, { createQueryRunner: () => queryRunner } as any);
    await repo.getDetalheARetorno('12345678901', 10, new Date('2026-10-16'), contaPagador, numeroDocumentoEmpresa);
    return queryRunner.query.mock.calls[0];
  };

  it('casa também a remessa de gratuidade (conta CETT), cujas ordens apontam por ordemPagamentoAgrupadoGratuidadeId', async () => {
    const [sql, params] = await executar();
    expect(sql).toContain('op."ordemPagamentoAgrupadoGratuidadeId" = opa.id');
    expect(params).toEqual(['12345678901', 10, new Date('2026-10-16'), null, null]);
  });

  it('casa a gratuidade PENDENTE: remessa no pai, ordens nas filhas pela coluna de gratuidade', async () => {
    const [sql] = await executar('000600071083');
    const ramo = sql.split('union').find((r: string) => r.includes('op."ordemPagamentoAgrupadoGratuidadeId" = filha.id'));
    expect(ramo).toContain('filha."ordemPagamentoAgrupadoId" = opa.id');
    expect(ramo).toContain('oph."statusRemessa" in (1, 2)');
    expect(ramo).toContain('da."valorLancamento" = $2');
    expect(ramo).toContain('pg.id = opa."pagadorId"');
  });

  it('casa a gratuidade PENDENTE: remessa no pai, ordens nas filhas pela coluna de gratuidade', async () => {
    const [sql] = await executar('000600071083');
    const ramo = sql.split('union').find((r: string) => r.includes('op."ordemPagamentoAgrupadoGratuidadeId" = filha.id'));
    expect(ramo).toContain('filha."ordemPagamentoAgrupadoId" = opa.id');
    expect(ramo).toContain('oph."statusRemessa" in (1, 2)');
    expect(ramo).toContain('da."valorLancamento" = $2');
    expect(ramo).toContain('pg.id = opa."pagadorId"');
  });

  it('casa o pagamento único (conta CETT) pela ordem_pagamento_unico, com o CPF/CNPJ da própria ordem única', async () => {
    const [sql, params] = await executar();
    expect(sql).toContain('ordem_pagamento_unico opu on opu."idOrdemPagamento" = opa.id::text');
    expect(sql).toContain(`opu."operadoraCpfCnpj" ilike '%' || $1`);
    expect(params).toEqual(['12345678901', 10, new Date('2026-10-16'), null, null]);
  });

  it('o ramo do pagamento único mantém as mesmas travas: status 1/2, valor, data e conta do pagador', async () => {
    const [sql] = await executar('000600071083');
    const ramoUnico = sql.split('union').find((r: string) => r.includes('ordem_pagamento_unico'));
    expect(ramoUnico).toContain('oph."statusRemessa" in (1, 2)');
    expect(ramoUnico).toContain('da."valorLancamento" = $2');
    expect(ramoUnico).toContain('da."dataVencimento"::date = $3::date');
    expect(ramoUnico).toContain('pg.id = opa."pagadorId"');
  });

  it('continua casando consórcio e guardador (normal e pendente)', async () => {
    const [sql] = await executar();
    expect(sql).toContain('op."ordemPagamentoAgrupadoId" = opa.id');
    expect(sql).toContain('og."ordemPagamentoAgrupadoId" = opa.id');
    expect(sql).toContain('filha."ordemPagamentoAgrupadoId" = opa.id');
  });
  it('rejeição devolvida no lote da conta CETT casa pelo número do documento enviado, sem afrouxar CPF, valor, data e status', async () => {
    // A Caixa devolve as rejeições em lotes da conta CETT mesmo quando a remessa saiu da conta rotativo
    // (retorno 21102026_150623, remessa NSA 1268): o filtro de conta descartava e o pagamento ficava "Preparado para envio".
    const [sql, params] = await executar('000600071083', 318986);
    expect(params).toEqual(['12345678901', 10, new Date('2026-10-16'), '600071083', 318986]);
    for (const ramo of sql.split('union')) {
      expect(ramo).toContain('da."numeroDocumentoEmpresa" = $5');
      expect(ramo).toContain('oph."statusRemessa" in (1, 2)');
      expect(ramo).toContain(`ilike '%' || $1`);
      expect(ramo).toContain('da."valorLancamento" = $2');
      expect(ramo).toContain('da."dataVencimento"::date = $3::date');
    }
  });

  it('sem número do documento, a conta do lote continua sendo exigida', async () => {
    const [, params] = await executar('000600071083');
    expect(params[4]).toBeNull();
  });

  it('filtra pela conta do pagador do lote do retorno, sem zeros à esquerda', async () => {
    const [sql, params] = await executar('000600071083');
    expect(params[3]).toBe('600071083');
    expect(sql).toContain('pg.id = opa."pagadorId"');
  });
});
