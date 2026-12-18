import { TransferenciaRetornoService } from './transferencia-retorno.service';

const ARRECADACAO = { id: 4, conta: '000611112222' };
const DESTINOS = [
  { id: 1, conta: '000600071084' },
  { id: 3, conta: '000566697069' },
];

/** Minimal parsed CNAB record: only the fields the return reads. */
const registro = (args: { numeroDocumento?: string; ocorrencia?: string; contaDestino?: string }) =>
  ({
    detalheA: {
      numeroDocumentoEmpresa: { value: args.numeroDocumento ?? '000055' },
      ocorrencias: { value: (args.ocorrencia ?? '00').padEnd(10, ' ') },
      contaCorrenteDestino: { value: args.contaDestino ?? '000600071084' },
    },
  }) as any;

describe('TransferenciaRetornoService.tratarRegistro', () => {
  const build = (achada: { id: number; situacao: string } | null = { id: 9, situacao: 'enviado' }, arrecadacao: object | null = ARRECADACAO) => {
    const repository = {
      pagadorArrecadacao: jest.fn(() => Promise.resolve(arrecadacao)),
      pagadores: jest.fn(() => Promise.resolve(DESTINOS)),
      acharParaRetorno: jest.fn(() => Promise.resolve(achada ? { preparoId: 1, conta: 'bilhetagem', ...achada } : null)),
      registrarRetorno: jest.fn(() => Promise.resolve()),
    };
    const service = new TransferenciaRetornoService(repository as any);
    const warn = jest.spyOn((service as any).logger, 'warn').mockImplementation(() => undefined);
    return { service, repository, warn };
  };

  it('leaves a payee line of another account to the usual matching', async () => {
    const { service, repository } = build();
    expect(await service.tratarRegistro('000600071083', registro({ contaDestino: '000012345678' }), '00')).toBe(false);
    expect(repository.acharParaRetorno).not.toHaveBeenCalled();
  });

  it.each([
    ['00', 'efetivado'],
    ['BD', 'efetivado'],
    ['AL', 'rejeitado'],
    ['ANHO', 'rejeitado'],
  ])('in an Arrecadação lot, occurrence %s marks the transfer %s (ARR-34, ARR-35)', async (ocorrencia, situacao) => {
    const { service, repository, warn } = build();
    // A destination that is neither Bilhetagem nor Rotativo: only the lot account identifies the line.
    expect(await service.tratarRegistro('000611112222', registro({ ocorrencia, contaDestino: '000012345678' }), '00')).toBe(true);
    expect(warn).not.toHaveBeenCalled();
    expect(repository.acharParaRetorno).toHaveBeenCalledWith(55);
    expect(repository.registrarRetorno).toHaveBeenCalledWith(9, situacao, ocorrencia);
  });

  it('a rejected lot rejects the transfer with the lot occurrence', async () => {
    const { service, repository } = build();
    await service.tratarRegistro('611112222', registro({ ocorrencia: '00' }), 'AH');
    expect(repository.registrarRetorno).toHaveBeenCalledWith(9, 'rejeitado', 'AH');
  });

  it('also recognises a transfer line returned in a lot of another account, by its Bilhetagem or Rotativo destination', async () => {
    const { service, repository } = build();
    expect(await service.tratarRegistro('000600071083', registro({ contaDestino: '000566697069', ocorrencia: 'AL' }), '00')).toBe(true);
    expect(repository.registrarRetorno).toHaveBeenCalledWith(9, 'rejeitado', 'AL');
  });

  it.each(['enviando', 'erroEnvio'])('updates a transfer that was %s and warns: its sending was uncertain', async (situacao) => {
    const { service, repository, warn } = build({ id: 9, situacao });
    await service.tratarRegistro('000611112222', registro({}), '00');
    expect(repository.registrarRetorno).toHaveBeenCalledWith(9, 'efetivado', '00');
    expect(warn).toHaveBeenCalled();
  });

  it('without a matching transfer only warns, and still keeps the line away from payees (ARR-36)', async () => {
    const { service, repository, warn } = build(null);
    expect(await service.tratarRegistro('000611112222', registro({}), '00')).toBe(true);
    expect(repository.registrarRetorno).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
  });

  it('never takes a lot as Arrecadação while the account is the placeholder', async () => {
    const { service } = build(undefined, { id: 4, conta: '000000000000' });
    expect(await service.tratarRegistro('000000000000', registro({ contaDestino: '000012345678' }), '00')).toBe(false);
  });

  it('reads the payers once for many lines', async () => {
    const { service, repository } = build();
    for (let i = 0; i < 5; i++) await service.tratarRegistro('000600071083', registro({ contaDestino: '000012345678' }), '00');
    expect(repository.pagadorArrecadacao).toHaveBeenCalledTimes(1);
  });
});
