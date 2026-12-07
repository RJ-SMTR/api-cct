import * as bcrypt from 'bcryptjs';
import { HeaderName } from 'src/cnab/enums/pagamento/header-arquivo-status.enum';
import { PagamentoPendenteGratuidadeService } from './pagamento-pendente-gratuidade.service';

function montar(aberta = { arquivos: 0, pendentes: 0, outros: 0 }) {
  const repository = {
    consultarRemessaAberta: jest.fn().mockResolvedValue(aberta),
    agrupar: jest.fn().mockResolvedValue({ favorecidos: 1, ordensNovas: 1, agrupadosAntigos: 0, ignorados: 0 }),
    listarPreparados: jest.fn().mockResolvedValue([{ detalheAId: 5 }]),
    limparPreparo: jest.fn(),
  };
  const remessa = { prepararRemessa: jest.fn(), gerarCnabText: jest.fn().mockResolvedValue([{ name: '', content: 'x' }]), enviarRemessa: jest.fn() };
  const pagador = { getAllPagador: jest.fn().mockResolvedValue({ cett: { id: 2 } }) };
  const users = { findOne: jest.fn().mockResolvedValue({ password: bcrypt.hashSync('segredo-de-teste', 4) }) };
  const detalheA = { getOne: jest.fn().mockResolvedValue({ valorLancamento: 10 }), save: jest.fn() };
  const auditoria = { registrarAuditoria: jest.fn() };
  const service = new PagamentoPendenteGratuidadeService(repository as any, remessa as any, pagador as any, users as any, detalheA as any, auditoria as any, { exigirApto: jest.fn() } as any);
  return { service, repository, remessa, detalheA };
}

const INICIO = new Date('2026-11-01T00:00:00.000Z');
const FIM = new Date('2026-11-30T23:59:59.999Z');

// O CustomLogger usa este valor para o horário; no app quem o define é o main.ts.
(global as any).__localTzOffset = (global as any).__localTzOffset ?? 0;

describe('PagamentoPendenteGratuidadeService', () => {
  it('agrupa com o pagador CETT e prepara o remessa de gratuidade', async () => {
    const { service, repository, remessa } = montar();
    await service.prepararPagamentos(INICIO, FIM);
    expect(repository.agrupar).toHaveBeenCalledWith('2026-11-01', '2026-11-30', expect.any(String), 2, undefined);
    const args = remessa.prepararRemessa.mock.calls[0];
    expect(args[3]).toEqual(['STPC', 'STPL', 'TEC']);
    expect(args[7]).toBe(true);
    expect(args[8]).toBe(HeaderName.GRATUIDADE_PENDENTE);
  });

  it('não prepara com outra remessa de gratuidade aberta', async () => {
    const { service, repository } = montar({ arquivos: 1, pendentes: 0, outros: 2 });
    await expect(service.prepararPagamentos(INICIO, FIM)).rejects.toMatchObject({ status: 409 });
    expect(repository.agrupar).not.toHaveBeenCalled();
  });

  it('não gera nem limpa quando a remessa aberta tem a gratuidade normal', async () => {
    const { service, repository, remessa } = montar({ arquivos: 1, pendentes: 1, outros: 1 });
    await expect(service.gerarRemessa()).rejects.toMatchObject({ status: 409 });
    await expect(service.limparPreparoAtual()).rejects.toMatchObject({ status: 409 });
    expect(remessa.gerarCnabText).not.toHaveBeenCalled();
    expect(repository.limparPreparo).not.toHaveBeenCalled();
  });

  it('não envia com senha errada e informa falha do SFTP', async () => {
    const { service, remessa } = montar({ arquivos: 1, pendentes: 1, outros: 0 });
    await expect(service.enviarParaBanco('errada', 1)).rejects.toMatchObject({ status: 422 });
    expect(remessa.enviarRemessa).not.toHaveBeenCalled();
    await expect(service.enviarParaBanco('segredo-de-teste', 1)).rejects.toMatchObject({ status: 502 });
  });

  it('só altera o valor de um pagamento que está preparado', async () => {
    const { service, detalheA } = montar();
    await expect(service.atualizarValorBi(99, 1, 'segredo-de-teste', 1)).rejects.toMatchObject({ status: 404 });
    expect(detalheA.save).not.toHaveBeenCalled();
    await service.atualizarValorBi(5, 12.345, 'segredo-de-teste', 1);
    expect(detalheA.save).toHaveBeenCalledWith({ id: 5, valorLancamento: 12.35 });
  });

  const aguardar = () => new Promise((resolve) => setImmediate(resolve));

  it('prepara em segundo plano e informa o andamento', async () => {
    const { service, remessa } = montar();
    service.iniciarPreparacao(INICIO, FIM);
    expect(service.getStatusPreparacao()).toEqual({ preparando: true, erro: null });
    expect(() => service.iniciarPreparacao(INICIO, FIM)).toThrow();
    await expect(service.gerarRemessa()).rejects.toMatchObject({ status: 409 });
    for (let i = 0; i < 10; i++) await aguardar();
    expect(remessa.prepararRemessa).toHaveBeenCalledTimes(1);
    expect(service.getStatusPreparacao()).toEqual({ preparando: false, erro: null });
  });

  it('guarda o erro do preparo para a tela mostrar', async () => {
    const { service, repository } = montar();
    repository.agrupar.mockRejectedValue(new Error('falha no banco'));
    service.iniciarPreparacao(INICIO, FIM);
    for (let i = 0; i < 10; i++) await aguardar();
    expect(service.getStatusPreparacao()).toEqual({ preparando: false, erro: 'falha no banco' });
  });
});
