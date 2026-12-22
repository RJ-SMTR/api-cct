import { HttpException, HttpStatus } from '@nestjs/common';
import { OrdemPagamentoService } from './ordem-pagamento.service';

describe('OrdemPagamentoService - sincronismo do JAE (ordem_pagamento_entidade_dia)', () => {
  beforeAll(() => {
    (global as any).__localTzOffset = (global as any).__localTzOffset ?? 0;
  });

  const linha = (id: number, extra: Record<string, unknown> = {}) => ({
    dataOrdem: '2026-12-21',
    id,
    cnpjEntidade: '48707842000104',
    valorRepasseLiquido: 1000,
    ...extra,
  });

  const build = (opcoes: { linhas?: any[]; existentes?: Map<number, any>; resultados?: string[]; usuario?: any; erroBq?: Error } = {}) => {
    const resultados = [...(opcoes.resultados ?? [])];
    const sync = {
      iniciarExecucao: jest.fn().mockResolvedValue(88),
      finalizarExecucao: jest.fn().mockResolvedValue(undefined),
      buscarPorBqIds: jest.fn().mockResolvedValue(opcoes.existentes ?? new Map()),
      vincularUsuario: jest.fn().mockResolvedValue(undefined),
      aplicar: jest.fn().mockImplementation(() => resultados.shift() ?? 'nova'),
      contagemDiariaBanco: jest.fn().mockResolvedValue(new Map()),
      salvarReconciliacao: jest.fn().mockResolvedValue(undefined),
    };
    const bigqueryOrdemEntidadeService = {
      findMany: opcoes.erroBq ? jest.fn().mockRejectedValue(opcoes.erroBq) : jest.fn().mockResolvedValue(opcoes.linhas ?? [linha(1)]),
    };
    const getOne = opcoes.usuario === null
      ? jest.fn().mockRejectedValue(new HttpException('nao achou', HttpStatus.NOT_FOUND))
      : jest.fn().mockResolvedValue(opcoes.usuario ?? { id: 3846 });
    const bigqueryOrdemPagamentoService = { getFromWeek: jest.fn().mockResolvedValue([]) };
    const ordemPagamentoRepository = { findNumeroOrdensPorIntervaloDataCaptura: jest.fn().mockResolvedValue(0), sync };
    const service = new OrdemPagamentoService(
      ordemPagamentoRepository as any,
      {} as any,
      bigqueryOrdemPagamentoService as any,
      { getOne } as any,
      bigqueryOrdemEntidadeService as any,
    );
    return { service, sync, getOne, bigqueryOrdemEntidadeService, bigqueryOrdemPagamentoService };
  };

  const d = (s: string) => new Date(`${s}T00:00:00.000Z`);

  it('JAE-02 grava a ordem do JAE com bqId negativo, JAE-<id> e o dono resolvido pelo CNPJ', async () => {
    const { service, sync, getOne } = build();

    const r = await service.sincronizarOrdensEntidade(d('2026-12-21'), d('2026-12-21'));

    expect(r.inseridas).toBe(1);
    expect(getOne).toHaveBeenCalledWith({ cpfCnpj: '48707842000104' });
    expect(sync.aplicar.mock.calls[0][0]).toMatchObject({
      bqId: -1,
      idOrdemPagamento: 'JAE-1',
      nomeConsorcio: 'JAE',
      operadoraCpfCnpj: '48707842000104',
      valor: 1000,
      userId: 3846,
    });
    expect(sync.aplicar.mock.calls[0][2]).toBe(88);
  });

  it('JAE-03 insere a ordem sem usuário quando ninguém tem esse CNPJ, sem parar o sincronismo', async () => {
    const { service, sync } = build({ usuario: null, linhas: [linha(1), linha(2)] });

    const r = await service.sincronizarOrdensEntidade(d('2026-12-21'), d('2026-12-21'));

    expect(r.inseridas).toBe(2);
    expect(r.erros).toBe(0);
    expect(sync.aplicar.mock.calls[0][0].userId).toBeUndefined();
  });

  it('JAE-03 ignora a linha sem CNPJ e conta como ignorada', async () => {
    const { service, sync } = build({ linhas: [linha(1, { cnpjEntidade: '' })] });

    const r = await service.sincronizarOrdensEntidade(d('2026-12-21'), d('2026-12-21'));

    expect(r.ignoradas).toBe(1);
    expect(sync.aplicar).not.toHaveBeenCalled();
  });

  it('JAE-04 e JAE-05 e JAE-06 repassam o resultado do sincronismo (idêntica, alterada, contida) sem inserir de novo', async () => {
    const existentes = new Map<number, any>([[-1, { id: 10, bqId: -1, userId: 3846 }], [-2, { id: 11, bqId: -2, userId: 3846 }], [-3, { id: 12, bqId: -3, userId: 3846 }]]);
    const { service, getOne } = build({
      linhas: [linha(1), linha(2), linha(3)],
      existentes,
      resultados: ['identica', 'alterada', 'contida'],
    });

    const r = await service.sincronizarOrdensEntidade(d('2026-12-21'), d('2026-12-21'));

    expect(r).toMatchObject({ inseridas: 0, identicas: 1, alteradas: 1, contidas: 1, erros: 0 });
    // o dono já está gravado: não procura de novo
    expect(getOne).not.toHaveBeenCalled();
  });

  it('JAE-07 usa só o consórcio JAE na execução e nunca pede ordens de consórcio ao BigQuery', async () => {
    const { service, sync, bigqueryOrdemPagamentoService } = build();

    await service.sincronizarOrdensEntidade(d('2026-12-21'), d('2026-12-21'));

    expect(sync.iniciarExecucao).toHaveBeenCalledWith(expect.objectContaining({ consorcios: ['JAE'] }));
    expect(bigqueryOrdemPagamentoService.getFromWeek).not.toHaveBeenCalled();
    expect(sync.salvarReconciliacao).not.toHaveBeenCalled();
  });

  it('JAE-08 não grava nada quando a consulta ao BigQuery falha', async () => {
    const { service, sync } = build({ erroBq: new Error('bq fora') });

    await expect(service.sincronizarOrdensEntidade(d('2026-12-21'), d('2026-12-21'))).rejects.toThrow('bq fora');

    expect(sync.iniciarExecucao).not.toHaveBeenCalled();
    expect(sync.aplicar).not.toHaveBeenCalled();
  });

  it('JAE-09 registra a execução com origem, janela e contagens', async () => {
    const { service, sync } = build({ linhas: [linha(1), linha(2)] });

    await service.sincronizarOrdensEntidade(d('2026-12-20'), d('2026-12-21'), { origem: 'manual', usuarioId: 45 });

    expect(sync.iniciarExecucao).toHaveBeenCalledWith(
      expect.objectContaining({ origem: 'manual', usuarioId: 45, janelaInicio: '2026-12-20', janelaFim: '2026-12-21' }),
    );
    expect(sync.finalizarExecucao).toHaveBeenCalledWith(88, 'concluida', expect.objectContaining({ encontradas: 2, novas: 2 }));
  });

  it('JAE-09 conta erro de uma ordem e segue com as outras', async () => {
    const { service, sync } = build({ linhas: [linha(1), linha(2)] });
    sync.aplicar.mockRejectedValueOnce(new Error('falhou')).mockResolvedValueOnce('nova');

    const r = await service.sincronizarOrdensEntidade(d('2026-12-21'), d('2026-12-21'));

    expect(r).toMatchObject({ erros: 1, inseridas: 1 });
  });

  it('JAE-01 o sincronismo manual com JAE na lista roda o JAE e deixa os demais consórcios fora dessa consulta', async () => {
    const { service, bigqueryOrdemEntidadeService, bigqueryOrdemPagamentoService } = build();

    await service.sincronizarOrdensPorPeriodo(d('2026-12-21'), d('2026-12-21'), ['JAE'], 45);

    expect(bigqueryOrdemEntidadeService.findMany).toHaveBeenCalledTimes(1);
    expect(bigqueryOrdemPagamentoService.getFromWeek).not.toHaveBeenCalled();
  });

  it('JAE-07 o sincronismo manual de outros consórcios não toca no JAE', async () => {
    const { service, bigqueryOrdemEntidadeService, bigqueryOrdemPagamentoService } = build();

    await service.sincronizarOrdensPorPeriodo(d('2026-12-21'), d('2026-12-21'), ['VLT'], 45);

    expect(bigqueryOrdemEntidadeService.findMany).not.toHaveBeenCalled();
    expect(bigqueryOrdemPagamentoService.getFromWeek).toHaveBeenCalledTimes(1);
  });

  it('JAE-01 o sincronismo manual sem lista roda consórcios e JAE e soma as contagens', async () => {
    const { service, bigqueryOrdemEntidadeService, bigqueryOrdemPagamentoService } = build();

    const r = await service.sincronizarOrdensPorPeriodo(d('2026-12-21'), d('2026-12-21'));

    expect(bigqueryOrdemPagamentoService.getFromWeek).toHaveBeenCalledTimes(1);
    expect(bigqueryOrdemEntidadeService.findMany).toHaveBeenCalledTimes(1);
    expect(r.encontradasNoBigQuery).toBe(1);
  });
});
