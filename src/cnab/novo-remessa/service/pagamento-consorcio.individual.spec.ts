import { PagamentoConsorcioService } from './pagamento-consorcio.service';

function montar(aguardando: string[] = []) {
  const remessa = { prepararRemessa: jest.fn() };
  const repo = {
    consorciosAguardandoEnvio: jest.fn().mockResolvedValue(aguardando),
    sincronizarTipoContaHistorico: jest.fn().mockResolvedValue(0),
    listarPreparados: jest.fn().mockResolvedValue([]),
  };
  const agrupado = { prepararPagamentoAgrupados: jest.fn() };
  const servico = new PagamentoConsorcioService(remessa as any, {} as any, repo as any, {} as any, agrupado as any);
  return { servico, remessa, repo, agrupado };
}

const INICIO = new Date('2026-12-11T03:00:00Z');
const FIM = new Date('2026-12-14T03:00:00Z');

describe('PagamentoConsorcioService: pagamento de um consórcio só', () => {
  beforeAll(() => {
    global.__localTzOffset = 0;
  });

  it('agrupa e prepara apenas o consórcio escolhido', async () => {
    const m = montar();
    await m.servico.prepararPagamentos(INICIO, FIM, 'VLT');
    expect(m.agrupado.prepararPagamentoAgrupados.mock.calls[0][4]).toEqual(['VLT']);
    expect(m.remessa.prepararRemessa.mock.calls[0][3]).toEqual(['VLT']);
    expect(m.repo.consorciosAguardandoEnvio.mock.calls[0][0]).not.toContain('VLT');
  });

  it('sem escolha, continua preparando todos', async () => {
    const m = montar(['Intersul']);
    await m.servico.prepararPagamentos(INICIO, FIM);
    expect(m.remessa.prepararRemessa.mock.calls[0][3]).toHaveLength(9);
    expect(m.repo.consorciosAguardandoEnvio).not.toHaveBeenCalled();
  });

  it('não prepara se outro consórcio espera envio, nem se o nome não existe', async () => {
    const m = montar(['Intersul']);
    await expect(m.servico.prepararPagamentos(INICIO, FIM, 'VLT')).rejects.toMatchObject({ status: 409 });
    await expect(m.servico.prepararPagamentos(INICIO, FIM, "x' or 1=1")).rejects.toMatchObject({ status: 422 });
    expect(m.agrupado.prepararPagamentoAgrupados).not.toHaveBeenCalled();
    expect(m.remessa.prepararRemessa).not.toHaveBeenCalled();
  });
});
