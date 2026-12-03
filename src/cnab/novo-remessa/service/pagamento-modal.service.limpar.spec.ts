import { PagamentoModalService } from './pagamento-modal.service';

function montar() {
  const repository = {
    limparPreparo: jest.fn().mockResolvedValue({ gruposRemovidos: 1, ordensDesvinculadas: 1 }),
    limparPreparoGratuidade: jest.fn().mockResolvedValue({ gruposRemovidos: 2, ordensDesvinculadas: 3 }),
  };
  const service = new PagamentoModalService({} as any, repository as any, {} as any, {} as any, {} as any);
  return { service, repository };
}

describe('PagamentoModalService.limparPreparoAtual', () => {
  it('limpa a gratuidade quando ela é pedida', async () => {
    const { service, repository } = montar();
    await expect(service.limparPreparoAtual(true)).resolves.toEqual({ gruposRemovidos: 2, ordensDesvinculadas: 3 });
    expect(repository.limparPreparoGratuidade).toHaveBeenCalledWith(['STPC', 'STPL', 'TEC']);
    expect(repository.limparPreparo).not.toHaveBeenCalled();
  });

  it('sem informar o modo e sem preparo de gratuidade, limpa o normal', async () => {
    const { service, repository } = montar();
    await service.limparPreparoAtual();
    expect(repository.limparPreparo).toHaveBeenCalled();
    expect(repository.limparPreparoGratuidade).not.toHaveBeenCalled();
  });

  it('não limpa a gratuidade durante uma preparação', async () => {
    const { service, repository } = montar();
    (service as any).preparando = true;
    await expect(service.limparPreparoAtual(true)).rejects.toMatchObject({ status: 409 });
    expect(repository.limparPreparoGratuidade).not.toHaveBeenCalled();
  });
});
