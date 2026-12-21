import { PagamentoConsorcioService } from './pagamento-consorcio.service';

function montar(aguardando: string[] = []) {
  const remessa = { prepararRemessa: jest.fn().mockResolvedValue(new Map()) };
  const repo = {
    consorciosAguardandoEnvio: jest.fn().mockResolvedValue(aguardando),
    sincronizarTipoContaHistorico: jest.fn().mockResolvedValue(0),
    listarPreparados: jest.fn().mockResolvedValue([]),
  };
  const agrupado = { prepararPagamentoAgrupados: jest.fn(), getOrdens: jest.fn().mockResolvedValue([]) };
  // Sem desconto cadastrado: o preparo segue pelo valor de hoje.
  const descontos = { vigentes: jest.fn().mockResolvedValue([]), parcelasPorCiclo: jest.fn().mockResolvedValue([]), aplicadosNoCiclo: jest.fn(), gravarAplicados: jest.fn() };
  const servico = new PagamentoConsorcioService(remessa as any, {} as any, repo as any, {} as any, agrupado as any, descontos as any);
  return { servico, remessa, repo, agrupado, descontos };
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

  it('sem escolha, prepara todos menos o Metrô', async () => {
    const m = montar();
    await m.servico.prepararPagamentos(INICIO, FIM);
    expect(m.agrupado.prepararPagamentoAgrupados.mock.calls[0][4]).toHaveLength(10);
    expect(m.remessa.prepararRemessa.mock.calls[0][3]).not.toContain('Metrô');
    expect(m.repo.consorciosAguardandoEnvio).not.toHaveBeenCalled();
  });

  it('o Metrô é preparado sozinho', async () => {
    const m = montar();
    await m.servico.prepararPagamentos(INICIO, FIM, 'Metrô');
    expect(m.agrupado.prepararPagamentoAgrupados.mock.calls[0][4]).toEqual(['Metrô']);
    expect(m.remessa.prepararRemessa.mock.calls[0][3]).toEqual(['Metrô']);
    expect(m.remessa.prepararRemessa.mock.calls[0][8]).toBe('METRO');
  });

  it('o Metrô preparado sozinho só calcula desconto sobre os agrupamentos do Metrô', async () => {
    const m = montar();
    m.agrupado.getOrdens.mockResolvedValue([{ id: 7 }]);
    await m.servico.prepararPagamentos(INICIO, FIM, 'Metrô');
    expect(m.agrupado.getOrdens).toHaveBeenCalledWith(INICIO, FIM, ['Metrô']);
    expect(m.descontos.parcelasPorCiclo).toHaveBeenCalledWith([7]);
    expect(m.descontos.gravarAplicados).toHaveBeenCalledWith([7], []);
  });

  it('sem escolha, os descontos são calculados sobre os consórcios de todos, sem o Metrô', async () => {
    const m = montar();
    await m.servico.prepararPagamentos(INICIO, FIM);
    const consorcios = m.agrupado.getOrdens.mock.calls[0][2];
    expect(consorcios).toHaveLength(10);
    expect(consorcios).not.toContain('Metrô');
  });

  it('o Metrô não é travado por consórcio esperando envio: o arquivo é outro', async () => {
    const m = montar(['VLT']);
    await m.servico.prepararPagamentos(INICIO, FIM, 'Metrô');
    expect(m.remessa.prepararRemessa).toHaveBeenCalled();
  });

  it('METRO-14 gera o arquivo do Metrô separado do arquivo dos consórcios', async () => {
    const m = montar();
    Object.assign(m.remessa, { gerarCnabText: jest.fn().mockResolvedValue([]) });
    await m.servico.gerarRemessa('Metrô');
    await m.servico.gerarRemessa();
    const chamadas = (m.remessa as any).gerarCnabText.mock.calls;
    expect([chamadas[0][0], chamadas[0][3]]).toEqual(['METRO', ['Metrô']]);
    expect(chamadas[1][0]).toBe('CONSORCIO');
    expect(chamadas[1][3]).not.toContain('Metrô');
  });

  it('não prepara se outro consórcio espera envio, nem se o nome não existe', async () => {
    const m = montar(['Intersul']);
    await expect(m.servico.prepararPagamentos(INICIO, FIM, 'VLT')).rejects.toMatchObject({ status: 409 });
    await expect(m.servico.prepararPagamentos(INICIO, FIM, "x' or 1=1")).rejects.toMatchObject({ status: 422 });
    expect(m.agrupado.prepararPagamentoAgrupados).not.toHaveBeenCalled();
    expect(m.remessa.prepararRemessa).not.toHaveBeenCalled();
  });
});
