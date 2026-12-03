import { PagamentoConsorcioRepository } from './pagamento-consorcio.repository';
import { PagamentoGuardadorRepository } from './pagamento-guardador.repository';
import { PagamentoPendenteRepository } from './pagamento-pendente.repository';

/** O histórico continua "preparado" entre o envio e o retorno: só o status do arquivo diz o que ainda pode ser desfeito. */
describe('limpar preparo nunca apaga pagamento já enviado ao banco', () => {
  const HOJE = new Date('2026-12-03T03:00:00Z');

  const montar = () => {
    const consultas: string[] = [];
    const qr = {
      connect: jest.fn(),
      startTransaction: jest.fn(),
      commitTransaction: jest.fn(),
      rollbackTransaction: jest.fn(),
      release: jest.fn(),
      query: jest.fn((sql: string) => {
        consultas.push(sql);
        return Promise.resolve([]);
      }),
    };
    return { dataSource: { createQueryRunner: () => qr } as any, consultas };
  };

  it.each([
    ['consórcios e modais', (ds: any) => new PagamentoConsorcioRepository(undefined as any, ds).limparPreparo(HOJE, ['STPC']), 'opa.id'],
    ['guardadores', (ds: any) => new PagamentoGuardadorRepository(undefined as any, ds).limparPreparo(HOJE), 'opa.id'],
    ['pendentes', (ds: any) => new PagamentoPendenteRepository(ds).limparPreparo('permissionarios', HOJE), 'p.opa_id'],
  ])('%s: a seleção do que apagar exclui arquivo que não está em remessaGerado', async (_nome, limpar, agrupado) => {
    const { dataSource, consultas } = montar();

    await limpar(dataSource);

    expect(consultas[0]).toContain(`env_h."ordemPagamentoAgrupadoId" = ${agrupado}`);
    expect(consultas[0]).toContain("env_a.status IS DISTINCT FROM 'remessaGerado'");
    // sem nada a apagar, nenhuma outra consulta roda
    expect(consultas).toHaveLength(1);
  });
});
