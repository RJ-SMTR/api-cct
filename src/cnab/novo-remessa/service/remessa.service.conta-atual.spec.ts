import { StatusRemessaEnum } from 'src/cnab/enums/novo-remessa/status-remessa.enum';
import { RemessaService } from './remessa.service';

/**
 * The grouping copies the bank account from the user days before the payment. If the user changes the account in between, the
 * remessa must go to the current account, not to the copied one.
 */
describe('RemessaService - conta atual do cadastro no preparo', () => {
  const user = { id: 10, bankCode: 1, bankAgency: '1111', bankAccount: '22222', bankAccountDigit: '1', bankAccountType: 'corrente' };
  const contaDoCadastro = { userBankCode: '1', userBankAgency: '1111', userBankAccount: '22222', userBankAccountDigit: '1', userBankAccountType: 'corrente' };
  const historico = (extra: Record<string, any> = {}) => ({
    id: 5, userBankCode: '2', userBankAgency: '3333', userBankAccount: '44444', userBankAccountDigit: '2', userBankAccountType: 'corrente',
    statusRemessa: StatusRemessaEnum.Criado, ...extra,
  });

  // CustomLogger reads this offset, which main.ts sets at startup.
  beforeAll(() => {
    (global as any).__localTzOffset = 0;
  });

  const gerar = async (hist: any, favorecido: any = user, pagamentoUnico = false) => {
    const eventos: string[] = [];
    const agrupadoService = {
      getHistoricoUnico: jest.fn().mockResolvedValue(hist),
      salvarContaHistorico: jest.fn(() => { eventos.push('conta'); return Promise.resolve(); }),
    };
    const detalheAService = {
      existsDetalheA: jest.fn().mockResolvedValue([]),
      save: jest.fn((d: any) => { eventos.push('detalheA'); return Promise.resolve({ ...d, id: 1 }); }),
    };
    const detalheBService = { findDetalheBDetalheAId: jest.fn().mockResolvedValue(null), save: jest.fn((d: any) => Promise.resolve(d)) };
    const service = new RemessaService(
      agrupadoService as any, {} as any, {} as any, detalheAService as any, detalheBService as any,
      {} as any, {} as any, {} as any, {} as any, {} as any,
    );
    const ordem = { id: 1, valorTotal: 100, dataPagamento: new Date(), ordensPagamentoAgrupadoHistorico: pagamentoUnico ? undefined : [hist] };
    await (service as any).gerarDetalheAB({ id: 1, formaLancamento: '41' }, ordem, 1, undefined, pagamentoUnico, { value: 10 }, 100, favorecido);
    return { salvar: agrupadoService.salvarContaHistorico, eventos };
  };

  it('conta trocada após o agrupamento: grava a conta atual antes de gerar o detalhe', async () => {
    const hist = historico();
    const { salvar, eventos } = await gerar(hist);
    expect(salvar).toHaveBeenCalledTimes(1);
    expect(salvar).toHaveBeenCalledWith(5, contaDoCadastro);
    expect(eventos).toEqual(['conta', 'detalheA']);
    expect(hist).toMatchObject(contaDoCadastro);
  });

  it('vale também para o pagamento único', async () => {
    const { salvar } = await gerar(historico(), user, true);
    expect(salvar).toHaveBeenCalledWith(5, contaDoCadastro);
  });

  it('muda só o dígito ou só o tipo da conta: também atualiza', async () => {
    expect((await gerar(historico({ ...contaDoCadastro, userBankAccountDigit: '8' }))).salvar).toHaveBeenCalledTimes(1);
    expect((await gerar(historico({ ...contaDoCadastro, userBankAccountType: 'poupanca' }))).salvar).toHaveBeenCalledTimes(1);
  });

  it('conta igual à do cadastro: não grava nada', async () => {
    expect((await gerar(historico(contaDoCadastro))).salvar).not.toHaveBeenCalled();
  });

  it.each([
    StatusRemessaEnum.PreparadoParaEnvio, StatusRemessaEnum.AguardandoPagamento, StatusRemessaEnum.Efetivado,
    StatusRemessaEnum.NaoEfetivado, StatusRemessaEnum.PendenciaPaga,
  ])('status %s (já preparado, enviado ou pago): preserva a conta usada', async (statusRemessa) => {
    const hist = historico({ statusRemessa });
    expect((await gerar(hist)).salvar).not.toHaveBeenCalled();
    expect(hist.userBankCode).toBe('2');
  });

  it('cadastro incompleto: não sobrescreve a conta copiada', async () => {
    expect((await gerar(historico(), { ...user, bankAccount: null })).salvar).not.toHaveBeenCalled();
  });
});
