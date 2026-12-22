import { PagamentoConsorcioService } from './pagamento-consorcio.service';
import { CONSORCIOS_BILHETAGEM, sqlNormalizarGrupo } from './dashboard-pagamentos.utils';

function montar(aguardando: string[] = []) {
  const remessa = { prepararRemessa: jest.fn().mockResolvedValue(new Map()), gerarCnabText: jest.fn().mockResolvedValue([]) };
  const repo = {
    consorciosAguardandoEnvio: jest.fn().mockResolvedValue(aguardando),
    sincronizarTipoContaHistorico: jest.fn().mockResolvedValue(0),
    listarPreparados: jest.fn().mockResolvedValue([]),
  };
  const agrupado = { prepararPagamentoAgrupados: jest.fn(), getOrdens: jest.fn().mockResolvedValue([]) };
  const descontos = { vigentes: jest.fn().mockResolvedValue([]), parcelasPorCiclo: jest.fn().mockResolvedValue([]), aplicadosNoCiclo: jest.fn(), gravarAplicados: jest.fn() };
  const servico = new PagamentoConsorcioService(remessa as any, {} as any, repo as any, {} as any, agrupado as any, descontos as any);
  return { servico, remessa, repo, agrupado };
}

const INICIO = new Date('2026-12-15T03:00:00Z');
const FIM = new Date('2026-12-18T03:00:00Z');

describe('JAE no pagamento dos consórcios', () => {
  beforeAll(() => {
    global.__localTzOffset = 0;
  });

  it('JAE-10 o preparo de todos agrupa o JAE junto com os demais consórcios, na conta Bilhetagem', async () => {
    const m = montar();
    await m.servico.prepararPagamentos(INICIO, FIM);
    expect(m.agrupado.prepararPagamentoAgrupados.mock.calls[0][3]).toBe('contaBilhetagem');
    expect(m.agrupado.prepararPagamentoAgrupados.mock.calls[0][4]).toContain('JAE');
    expect(m.agrupado.prepararPagamentoAgrupados.mock.calls[0][4]).toContain('VLT');
  });

  it('JAE-10 o JAE sai no mesmo arquivo dos consórcios, não em arquivo próprio', async () => {
    const m = montar();
    await m.servico.gerarRemessa();
    const chamada = m.remessa.gerarCnabText.mock.calls[0];
    expect(chamada[0]).toBe('CONSORCIO');
    expect(chamada[3]).toContain('JAE');
  });

  it('JAE-12 escolher JAE na combo prepara só o JAE', async () => {
    const m = montar();
    await m.servico.prepararPagamentos(INICIO, FIM, 'JAE');
    expect(m.agrupado.prepararPagamentoAgrupados.mock.calls[0][4]).toEqual(['JAE']);
    expect(m.remessa.prepararRemessa.mock.calls[0][3]).toEqual(['JAE']);
    expect(m.remessa.prepararRemessa.mock.calls[0][8]).toBeUndefined();
  });

  it('JAE-12 o JAE sozinho não passa por cima de outro consórcio preparado e não enviado (o arquivo é um só)', async () => {
    const m = montar(['VLT']);
    await expect(m.servico.prepararPagamentos(INICIO, FIM, 'JAE')).rejects.toThrow();
    expect(m.agrupado.prepararPagamentoAgrupados).not.toHaveBeenCalled();
  });

  it('JAE-14 o dashboard e o Próximo pagamento tratam o JAE como consórcio da Bilhetagem', () => {
    expect(CONSORCIOS_BILHETAGEM).toContain('JAE');
    expect(sqlNormalizarGrupo('x')).toContain("WHEN 'JAE' THEN 'JAE'");
  });
});
