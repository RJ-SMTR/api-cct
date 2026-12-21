import { HttpException, HttpStatus } from '@nestjs/common';
import { RoleEnum } from 'src/roles/roles.enum';
import { TransferenciaAprovacaoService } from './transferencia-aprovacao.service';

const ARRECADACAO = { id: 4, nomeEmpresa: 'ARRECADACAO', agencia: '4064', dvAgencia: '9', conta: '000611112222', dvConta: '3', cpfCnpj: '546037000110' };
const destino = (id: number, conta: string) => ({ id, nomeEmpresa: `DESTINO ${id}`, agencia: '4064', dvAgencia: '9', conta, dvConta: '1', cpfCnpj: '546037000110' });
const MASTER = { userId: 8, roleId: RoleEnum.master };

describe('TransferenciaAprovacaoService', () => {
  const build = (cenario: {
    situacao?: string;
    dataPagamento?: string;
    preparado?: { conta: 'bilhetagem' | 'rotativo'; valorCentavos: number }[];
    recalculado?: { bilhetagem: number; rotativo: number };
    arrecadacao?: object | null;
    modoTeste?: boolean;
  } = {}) => {
    const eventos: string[] = [];
    const preparado = cenario.preparado ?? [
      { conta: 'bilhetagem', valorCentavos: 100000 },
      { conta: 'rotativo', valorCentavos: 2501 },
    ];
    const manager = { query: jest.fn(() => Promise.resolve([])) };
    const dataSource = { transaction: jest.fn((fn: (m: typeof manager) => Promise<unknown>) => fn(manager)) };
    const repository = {
      travarPreparo: jest.fn(() => {
        eventos.push('travar');
        return Promise.resolve(
          cenario.situacao === 'inexistente'
            ? null
            : { id: 77, cicloInicio: '2026-12-18', cicloFim: '2026-12-21', dataPagamento: cenario.dataPagamento ?? '2026-12-22', situacao: cenario.situacao ?? 'aguardandoAprovacao' },
        );
      }),
      preparoPorId: jest.fn(() => Promise.resolve({ id: 77, situacao: 'aguardandoAprovacao', transferencias: preparado })),
      pagadorArrecadacao: jest.fn(() => Promise.resolve(cenario.arrecadacao === undefined ? ARRECADACAO : cenario.arrecadacao)),
      pagadores: jest.fn(() => Promise.resolve([destino(1, '000600071084'), destino(3, '000566697069')])),
      cancelar: jest.fn<Promise<void>, [number, string]>(() => {
        eventos.push('cancelar');
        return Promise.resolve();
      }),
      marcarEnviando: jest.fn(() => {
        eventos.push('enviando');
        return Promise.resolve(
          preparado.map((t, i) => ({ id: i + 1, conta: t.conta, pagadorDestinoId: t.conta === 'bilhetagem' ? 1 : 3, valorCentavos: t.valorCentavos, numeroDocumento: 500 + i })),
        );
      }),
      marcarEnviado: jest.fn(() => {
        eventos.push('enviado');
        return Promise.resolve();
      }),
      marcarErroEnvio: jest.fn(() => {
        eventos.push('erroEnvio');
        return Promise.resolve();
      }),
    };
    const recalculado = cenario.recalculado ?? { bilhetagem: 100000, rotativo: 2501 };
    const calculo = {
      calcular: jest.fn(() =>
        Promise.resolve({
          ciclo: { dataInicio: '2026-12-18', dataFim: '2026-12-21', dataPagamento: '2026-12-22' },
          contas: { bilhetagem: { aTransferir: recalculado.bilhetagem }, rotativo: { aTransferir: recalculado.rotativo } },
        }),
      ),
    };
    const settings = {
      getNextNSA: jest.fn(() => {
        eventos.push('nsa');
        return Promise.resolve(321);
      }),
    };
    const sftp = {
      enviarRemessaOuFalhar: jest.fn<Promise<string>, [string]>(() => {
        eventos.push('upload');
        return Promise.resolve('/backup/remessa/smtr_prefeiturarj_211226_220000.rem');
      }),
    };
    const config = { get: jest.fn(() => cenario.modoTeste ?? false) };
    const service = new TransferenciaAprovacaoService(dataSource as any, repository as any, calculo as any, settings as any, sftp as any, config as any);
    return { service, eventos, repository, settings, sftp, calculo, manager };
  };

  const erro = async (promessa: Promise<unknown>) => {
    const e = await promessa.catch((x) => x);
    expect(e).toBeInstanceOf(HttpException);
    return e as HttpException;
  };

  it('approves: locks, takes the NSA, moves to enviando, then builds and uploads, then marks enviado (ARR-23, ARR-27, ARR-53)', async () => {
    const { service, eventos, repository, sftp, settings, manager } = build();
    await service.aprovar(77, MASTER, '2026-12-21');
    expect(eventos).toEqual(['travar', 'nsa', 'enviando', 'upload', 'enviado']);
    expect(settings.getNextNSA).toHaveBeenCalledWith(false);
    expect(manager.query).toHaveBeenCalledWith(expect.stringContaining('pg_advisory_xact_lock'), ['cnab-nsa']);
    expect(repository.marcarEnviando).toHaveBeenCalledWith(manager, 77, { nsa: 321, aprovadoPor: 8 });
    expect(repository.marcarEnviado).toHaveBeenCalledWith(77, 'smtr_prefeiturarj_211226_220000.rem');
    const arquivo = sftp.enviarRemessaOuFalhar.mock.calls[0][0];
    const linhas = arquivo.split(/\r?\n/).filter(Boolean);
    expect(linhas).toHaveLength(8);
    expect(linhas[0].slice(157, 163)).toBe('000321');
    expect(linhas[2].slice(29, 41)).toBe('000600071084');
    expect(linhas[2].slice(73, 79)).toBe('000500');
    expect(linhas[4].slice(119, 134)).toBe('000000000002501');
  });

  it('master_ti may approve too', async () => {
    const { service, eventos } = build();
    await service.aprovar(77, { userId: 8, roleId: RoleEnum.master_ti }, '2026-12-21');
    expect(eventos).toContain('enviado');
  });

  it.each([RoleEnum.admin, RoleEnum.admin_finan, RoleEnum.aprovador_financeiro])('refuses role %p with 403 even when the screen was granted (ARR-31)', async (roleId) => {
    const { service, eventos } = build();
    expect((await erro(service.aprovar(77, { userId: 8, roleId }, '2026-12-21'))).getStatus()).toBe(HttpStatus.FORBIDDEN);
    expect(eventos).toEqual([]);
  });

  it.each(['cancelado', 'enviando', 'enviado', 'erroEnvio'])('refuses a preparo in %s with 409 and sends nothing (ARR-30, ARR-33)', async (situacao) => {
    const { service, eventos } = build({ situacao });
    expect((await erro(service.aprovar(77, MASTER, '2026-12-21'))).getStatus()).toBe(HttpStatus.CONFLICT);
    expect(eventos).toEqual(['travar']);
  });

  it('still approves on the payment day itself (ARR-32)', async () => {
    const { service, sftp } = build();
    await service.aprovar(77, MASTER, '2026-12-22');
    expect(sftp.enviarRemessaOuFalhar).toHaveBeenCalledTimes(1);
  });

  it('answers 404 for an unknown preparo', async () => {
    const { service } = build({ situacao: 'inexistente' });
    expect((await erro(service.aprovar(77, MASTER, '2026-12-21'))).getStatus()).toBe(HttpStatus.NOT_FOUND);
  });

  it.each([
    ['the Arrecadação account is a placeholder', { arrecadacao: { ...ARRECADACAO, conta: '000000000000' } }, '2026-12-21'],
    ['the Arrecadação account has no CPF/CNPJ', { arrecadacao: { ...ARRECADACAO, cpfCnpj: '' } }, '2026-12-21'],
    ['the payment date has passed', {}, '2026-12-23'],
  ])('refuses with 422 without taking an NSA when %s (ARR-32)', async (_caso, cenario, hoje) => {
    const { service, eventos } = build(cenario);
    expect((await erro(service.aprovar(77, MASTER, hoje))).getStatus()).toBe(HttpStatus.UNPROCESSABLE_ENTITY);
    expect(eventos).toEqual(['travar']);
  });

  it('when a value changed: cancels the preparo, answers 409 with both values per account and takes no NSA (ARR-29)', async () => {
    const { service, eventos, repository } = build({ recalculado: { bilhetagem: 150000, rotativo: 2501 } });
    const e = await erro(service.aprovar(77, MASTER, '2026-12-21'));
    expect(e.getStatus()).toBe(HttpStatus.CONFLICT);
    expect(e.getResponse()).toMatchObject({ diferencas: [{ conta: 'bilhetagem', preparado: 100000, recalculado: 150000 }] });
    expect(eventos).toEqual(['travar', 'cancelar']);
    expect(repository.cancelar.mock.calls[0][1]).toMatch(/mud/i);
  });

  it('an account that now has something to transfer also counts as a change (ARR-29)', async () => {
    const { service } = build({ preparado: [{ conta: 'bilhetagem', valorCentavos: 100000 }], recalculado: { bilhetagem: 100000, rotativo: 10 } });
    expect((await erro(service.aprovar(77, MASTER, '2026-12-21'))).getStatus()).toBe(HttpStatus.CONFLICT);
  });

  it('marks erroEnvio and answers 502 when the upload fails (ARR-28)', async () => {
    const { service, eventos, sftp } = build();
    sftp.enviarRemessaOuFalhar.mockRejectedValueOnce(new Error('connection reset'));
    expect((await erro(service.aprovar(77, MASTER, '2026-12-21'))).getStatus()).toBe(HttpStatus.BAD_GATEWAY);
    expect(eventos).toEqual(['travar', 'nsa', 'enviando', 'erroEnvio']);
  });

  it('marks erroEnvio and answers 500 when the file cannot be built, without uploading (ARR-49)', async () => {
    const { service, eventos, repository } = build();
    repository.pagadores.mockResolvedValueOnce([]);
    expect((await erro(service.aprovar(77, MASTER, '2026-12-21'))).getStatus()).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
    expect(eventos).toEqual(['travar', 'nsa', 'enviando', 'erroEnvio']);
  });

  it('uses the test NSA and the test environment when SFTP is in test mode', async () => {
    const { service, settings, sftp } = build({ modoTeste: true });
    await service.aprovar(77, MASTER, '2026-12-21');
    expect(settings.getNextNSA).toHaveBeenCalledWith(true);
    expect(sftp.enviarRemessaOuFalhar.mock.calls[0][0].split(/\r?\n/)[0].slice(40, 41)).toBe('T');
  });
});
