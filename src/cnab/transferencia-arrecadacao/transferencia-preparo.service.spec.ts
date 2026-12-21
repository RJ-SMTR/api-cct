import { HttpException, HttpStatus } from '@nestjs/common';
import { TransferenciaPreparoService } from './transferencia-preparo.service';
import { ContaCalculada } from './transferencia-arrecadacao.utils';

const conta = (aTransferir: number, parcelas = aTransferir > 0 ? [{ cicloInicioOrigem: '2026-12-18', centavos: aTransferir }] : []): ContaCalculada => ({
  necessario: aTransferir,
  jaTransferido: 0,
  pendencia: [],
  pendenciaTotal: 0,
  aTransferir,
  excedente: 0,
  parcelas,
});

const CICLO = { dataInicio: '2026-12-18', dataFim: '2026-12-21', dataPagamento: '2026-12-22' };
const ARRECADACAO = { id: 4, conta: '000611112222', nomeEmpresa: 'ARRECADACAO', cpfCnpj: '546037000110' };

describe('TransferenciaPreparoService', () => {
  const build = (cenario: { bilhetagem?: ContaCalculada; rotativo?: ContaCalculada; arrecadacao?: object | null; destinos?: number[]; ciclo?: typeof CICLO } = {}) => {
    const calculo = {
      calcular: jest.fn(() =>
        Promise.resolve({ ciclo: cenario.ciclo ?? CICLO, contas: { bilhetagem: cenario.bilhetagem ?? conta(100000), rotativo: cenario.rotativo ?? conta(2501) } }),
      ),
    };
    const repository = {
      pagadorArrecadacao: jest.fn(() => Promise.resolve(cenario.arrecadacao === undefined ? ARRECADACAO : cenario.arrecadacao)),
      pagadores: jest.fn((ids: number[]) => Promise.resolve((cenario.destinos ?? [1, 3]).filter((id) => ids.includes(id)).map((id) => ({ id })))),
      gravarPreparo: jest.fn(() => Promise.resolve(77)),
      preparoPorId: jest.fn((id: number) => Promise.resolve({ id, situacao: 'aguardandoAprovacao' })),
      limpar: jest.fn((): Promise<string | null> => Promise.resolve('aguardandoAprovacao')),
    };
    return { service: new TransferenciaPreparoService(calculo as any, repository as any), calculo, repository };
  };

  const status = async (promessa: Promise<unknown>) => {
    const erro = await promessa.catch((e) => e);
    expect(erro).toBeInstanceOf(HttpException);
    return (erro as HttpException).getStatus();
  };

  describe('preparar', () => {
    it('stores both accounts waiting for approval with the author and returns the preparo (ARR-15, ARR-16)', async () => {
      const { service, repository, calculo } = build();
      const preparo = await service.preparar('2026-12-20', { userId: 9 }, '2026-12-21');
      expect(calculo.calcular).toHaveBeenCalledWith('2026-12-20', '2026-12-21');
      expect(repository.gravarPreparo).toHaveBeenCalledWith({
        cicloInicio: '2026-12-18',
        cicloFim: '2026-12-21',
        dataPagamento: '2026-12-22',
        origem: 'manual',
        preparadoPor: 9,
        transferencias: [
          { conta: 'bilhetagem', pagadorDestinoId: 1, parcelas: [{ cicloInicioOrigem: '2026-12-18', centavos: 100000 }] },
          { conta: 'rotativo', pagadorDestinoId: 3, parcelas: [{ cicloInicioOrigem: '2026-12-18', centavos: 2501 }] },
        ],
      });
      expect(preparo).toEqual({ id: 77, situacao: 'aguardandoAprovacao' });
    });

    it('leaves out an account with nothing to transfer (ARR-47)', async () => {
      const { service, repository } = build({ bilhetagem: conta(0) });
      await service.preparar('2026-12-20', { userId: 9 }, '2026-12-21');
      expect(repository.gravarPreparo.mock.calls[0][0].transferencias.map((t: { conta: string }) => t.conta)).toEqual(['rotativo']);
    });

    it('a complement before the payment date stores only the difference, with its parcels (ARR-45, ARR-51)', async () => {
      const parcelas = [{ cicloInicioOrigem: '2026-12-18', centavos: 500 }, { cicloInicioOrigem: '2026-12-15', centavos: 100 }];
      const { service, repository } = build({ bilhetagem: conta(600, parcelas), rotativo: conta(0) });
      await service.preparar('2026-12-20', { userId: 9 }, '2026-12-22');
      expect(repository.gravarPreparo.mock.calls[0][0].transferencias).toEqual([{ conta: 'bilhetagem', pagadorDestinoId: 1, parcelas }]);
    });

    it('refuses with 422 when there is nothing to transfer (ARR-18)', async () => {
      const { service, repository } = build({ bilhetagem: conta(0), rotativo: conta(0) });
      expect(await status(service.preparar('2026-12-20', { userId: 9 }, '2026-12-21'))).toBe(HttpStatus.UNPROCESSABLE_ENTITY);
      expect(repository.gravarPreparo).not.toHaveBeenCalled();
    });

    it.each([
      ['missing', null],
      ['with the placeholder account', { ...ARRECADACAO, conta: '000000000000' }],
      ['without CPF/CNPJ', { ...ARRECADACAO, cpfCnpj: null }],
      ['with an all-zero CPF/CNPJ', { ...ARRECADACAO, cpfCnpj: '00000000000000' }],
    ])('refuses with 422 when the Arrecadação payer is %s, before computing (ARR-19)', async (_caso, arrecadacao) => {
      const { service, repository, calculo } = build({ arrecadacao });
      expect(await status(service.preparar('2026-12-20', { userId: 9 }, '2026-12-21'))).toBe(HttpStatus.UNPROCESSABLE_ENTITY);
      expect(calculo.calcular).not.toHaveBeenCalled();
      expect(repository.gravarPreparo).not.toHaveBeenCalled();
    });

    it('refuses with 422 a cycle whose payment date has passed; the payment day itself is still allowed (ARR-20)', async () => {
      const { service, repository } = build();
      expect(await status(service.preparar('2026-12-20', { userId: 9 }, '2026-12-23'))).toBe(HttpStatus.UNPROCESSABLE_ENTITY);
      expect(repository.gravarPreparo).not.toHaveBeenCalled();
      await service.preparar('2026-12-20', { userId: 9 }, '2026-12-22');
      expect(repository.gravarPreparo).toHaveBeenCalledTimes(1);
    });

    it('refuses with 422 when a destination payer is missing', async () => {
      const { service, repository } = build({ destinos: [1] });
      expect(await status(service.preparar('2026-12-20', { userId: 9 }, '2026-12-21'))).toBe(HttpStatus.UNPROCESSABLE_ENTITY);
      expect(repository.gravarPreparo).not.toHaveBeenCalled();
    });

    it('turns a calculation failure into 500 and stores nothing (ARR-21)', async () => {
      const { service, repository, calculo } = build();
      calculo.calcular.mockRejectedValueOnce(new Error('cadastro de descontos ilegível'));
      expect(await status(service.preparar('2026-12-20', { userId: 9 }, '2026-12-21'))).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
      expect(repository.gravarPreparo).not.toHaveBeenCalled();
    });

    it('keeps the 400 of an invalid date (ARR-11)', async () => {
      const { service, calculo } = build();
      calculo.calcular.mockRejectedValueOnce(new HttpException({ error: 'data inválida' }, HttpStatus.BAD_REQUEST));
      expect(await status(service.preparar('2026-02-30', { userId: 9 }, '2026-12-21'))).toBe(HttpStatus.BAD_REQUEST);
    });
  });

  describe('prepararAutomatico (ARR-13)', () => {
    it('on a day without a cycle to prepare does nothing', async () => {
      const { service, calculo } = build();
      await service.prepararAutomatico('2026-12-23');
      expect(calculo.calcular).not.toHaveBeenCalled();
    });

    it('prepares the cycle that ended, as the job', async () => {
      const { service, calculo, repository } = build();
      await service.prepararAutomatico('2026-12-21');
      expect(calculo.calcular).toHaveBeenCalledWith('2026-12-18', '2026-12-21');
      expect(repository.gravarPreparo.mock.calls[0][0]).toMatchObject({ origem: 'job', preparadoPor: null });
    });

    it('only logs a 422 (nothing to transfer, placeholder account) and does not throw (ARR-18, ARR-19)', async () => {
      const { service, repository } = build({ arrecadacao: null });
      await expect(service.prepararAutomatico('2026-12-21')).resolves.toBeUndefined();
      expect(repository.gravarPreparo).not.toHaveBeenCalled();
    });

    it('does not swallow other failures', async () => {
      const { service, calculo } = build();
      calculo.calcular.mockRejectedValueOnce(new Error('banco fora'));
      await expect(service.prepararAutomatico('2026-12-21')).rejects.toBeInstanceOf(HttpException);
    });
  });

  describe('limpar', () => {
    it('cancels a preparo waiting for approval as the logged user and returns it', async () => {
      const { service, repository } = build();
      repository.preparoPorId.mockResolvedValueOnce({ id: 77, situacao: 'cancelado' } as any);
      await expect(service.limpar(77, { userId: 7 })).resolves.toEqual({ id: 77, situacao: 'cancelado' });
      expect(repository.limpar).toHaveBeenCalledWith(77, 7);
    });

    it('answers 404 for an unknown preparo', async () => {
      const { service, repository } = build();
      repository.limpar.mockResolvedValueOnce(null);
      expect(await status(service.limpar(77, { userId: 7 }))).toBe(HttpStatus.NOT_FOUND);
    });

    it.each(['enviando', 'enviado', 'erroEnvio', 'cancelado'])('answers 409 for a preparo already %s', async (situacao) => {
      const { service, repository } = build();
      repository.limpar.mockResolvedValueOnce(situacao);
      expect(await status(service.limpar(77, { userId: 7 }))).toBe(HttpStatus.CONFLICT);
      expect(repository.preparoPorId).not.toHaveBeenCalled();
    });
  });
});
