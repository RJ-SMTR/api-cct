import { HttpException, HttpStatus } from '@nestjs/common';
import { HeaderName } from 'src/cnab/enums/pagamento/header-arquivo-status.enum';
import { PagamentoPendenteService } from './pagamento-pendente.service';

// O CustomLogger usa este valor para o horário; no app quem o define é o main.ts.
(global as any).__localTzOffset = (global as any).__localTzOffset ?? 0;

/** Preparo de pendências de uma pessoa só. */
describe('PagamentoPendenteService: preparo individual', () => {
  const INICIO = new Date('2026-01-01T00:00:00.000Z');
  const FIM = new Date('2026-11-27T23:59:59.999Z');

  function montar() {
    const remessa = { prepararRemessa: jest.fn() };
    const pendente = { sincronizarTipoContaHistorico: jest.fn().mockResolvedValue(0), listarPreparados: jest.fn().mockResolvedValue([]) };
    const agrupado = { prepararPagamentoAgrupadosPendentes: jest.fn(), prepararPagamentoAgrupadosGuardadorPendentes: jest.fn() };
    const favorecido = { exigirApto: jest.fn(), temRemessaAberta: jest.fn().mockResolvedValue(false), buscar: jest.fn() };
    const service = new PagamentoPendenteService(remessa as any, {} as any, pendente as any, {} as any, {} as any, agrupado as any, favorecido as any);
    return { service, remessa, pendente, agrupado, favorecido };
  }

  it('agrupa, prepara e lista somente o permissionário escolhido', async () => {
    const t = montar();
    await t.service.prepararPagamentos('permissionarios', INICIO, FIM, 436);
    expect(t.favorecido.exigirApto).toHaveBeenCalledWith(436, 'permissionarios');
    expect(t.agrupado.prepararPagamentoAgrupadosPendentes.mock.calls[0][4]).toEqual(['436']);
    expect(t.remessa.prepararRemessa.mock.calls[0][6]).toEqual(['436']);
    expect(t.pendente.listarPreparados.mock.calls[0][2]).toBe(436);
  });

  it('sem permissionário, prepara todos como antes', async () => {
    const t = montar();
    await t.service.prepararPagamentos('permissionarios', INICIO, FIM);
    expect(t.favorecido.exigirApto).not.toHaveBeenCalled();
    expect(t.favorecido.temRemessaAberta).not.toHaveBeenCalled();
    expect(t.agrupado.prepararPagamentoAgrupadosPendentes.mock.calls[0][4]).toBeUndefined();
    expect(t.remessa.prepararRemessa.mock.calls[0][6]).toBeUndefined();
  });

  it('recusa quando já há remessa aberta: o arquivo misturaria outros pagamentos', async () => {
    const t = montar();
    t.favorecido.temRemessaAberta.mockResolvedValue(true);
    await expect(t.service.prepararPagamentos('permissionarios', INICIO, FIM, 436)).rejects.toMatchObject({ status: HttpStatus.CONFLICT });
    expect(t.favorecido.temRemessaAberta).toHaveBeenCalledWith(expect.any(String), HeaderName.MODAL);
    expect(t.agrupado.prepararPagamentoAgrupadosPendentes).not.toHaveBeenCalled();
    expect(t.remessa.prepararRemessa).not.toHaveBeenCalled();
  });

  it('não agrupa nada quando o permissionário não está apto', async () => {
    const t = montar();
    t.favorecido.exigirApto.mockRejectedValue(new HttpException({ error: 'Este permissionário está bloqueado.' }, HttpStatus.UNPROCESSABLE_ENTITY));
    await expect(t.service.prepararPagamentos('permissionarios', INICIO, FIM, 436)).rejects.toMatchObject({ status: HttpStatus.UNPROCESSABLE_ENTITY });
    expect(t.agrupado.prepararPagamentoAgrupadosPendentes).not.toHaveBeenCalled();
  });

  it('agrupa, prepara e lista somente o guardador escolhido', async () => {
    const t = montar();
    await t.service.prepararPagamentos('guardadores', INICIO, FIM, 2845);
    expect(t.favorecido.exigirApto).toHaveBeenCalledWith(2845, 'guardadores');
    expect(t.favorecido.temRemessaAberta).toHaveBeenCalledWith(expect.any(String), HeaderName.GUARDADOR);
    expect(t.agrupado.prepararPagamentoAgrupadosGuardadorPendentes.mock.calls[0][4]).toEqual(['2845']);
    expect(t.remessa.prepararRemessa.mock.calls[0][6]).toEqual(['2845']);
    expect(t.pendente.listarPreparados.mock.calls[0][2]).toBe(2845);
    expect(t.agrupado.prepararPagamentoAgrupadosPendentes).not.toHaveBeenCalled();
  });
});
