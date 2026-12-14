import { PagamentoGuardadorService } from './pagamento-guardador.service';

function montar(fora: any[] | Error, descartes = new Map<number, string>()) {
  const remessa = { prepararRemessa: jest.fn().mockResolvedValue(descartes) };
  const repositorio = {
    sincronizarTipoContaHistorico: jest.fn().mockResolvedValue(0),
    listarPreparados: jest.fn().mockResolvedValue([]),
    listarForaDaRemessa: jest.fn(() => (fora instanceof Error ? Promise.reject(fora) : Promise.resolve(fora))),
  };
  const agrupado = { prepararPagamentoAgrupados: jest.fn().mockResolvedValue(undefined) };
  const servico = new PagamentoGuardadorService(remessa as any, {} as any, repositorio as any, agrupado as any, {} as any);
  const avisos: string[] = [];
  jest.spyOn((servico as any).logger, 'warn').mockImplementation((m: any) => avisos.push(m));
  const erro = jest.spyOn((servico as any).logger, 'error').mockImplementation(() => undefined);
  const preparar = () => servico.prepararPagamentos(new Date('2026-12-08T00:00:00Z'), new Date('2026-12-10T23:59:59Z'));
  return { preparar, avisos, erro };
}

const item = (agrupamentoId: number, extra = {}) => ({ agrupamentoId, userId: 3593, nome: 'CARLOS', valor: 35, temHistoricoCriado: true, ...extra });

describe('PagamentoGuardadorService: registro do que ficou fora da remessa', () => {
  beforeAll(() => {
    global.__localTzOffset = 0;
  });

  it('registra uma linha por agrupamento com o motivo do descarte', async () => {
    const { preparar, avisos } = montar([item(1), item(2), item(3, { nome: null, temHistoricoCriado: false })], new Map([[1, 'favorecido 3593 sem: nome']]));
    await preparar();
    expect(avisos).toEqual([
      'Fora da remessa: favorecido 3593 (CARLOS), agrupamento 1, R$ 35.00: favorecido 3593 sem: nome',
      'Fora da remessa: favorecido 3593 (CARLOS), agrupamento 2, R$ 35.00: não foi selecionado para a remessa',
      'Fora da remessa: favorecido 3593 (sem nome), agrupamento 3, R$ 35.00: agrupamento sem histórico "Criado", a remessa não o enxerga',
      'Fora da remessa: 3 agrupamento(s) neste preparo de guardadores',
    ]);
  });

  it('não registra nada quando todos entraram', async () => {
    const { preparar, avisos } = montar([]);
    await preparar();
    expect(avisos).toEqual([]);
  });

  it('falha no registro não derruba o preparo', async () => {
    const { preparar, erro } = montar(new Error('banco caiu'));
    await expect(preparar()).resolves.toEqual([]);
    expect(erro).toHaveBeenCalled();
  });
});
