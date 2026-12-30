import { OrdemPagamentoService } from './ordem-pagamento.service';

describe('Ordens de Pagamento do permissionário: gratuidade', () => {
  it('devolve a gratuidade de cada ordem e o total de todas as ordens do filtro', async () => {
    const ordens = [
      { id: 1, valor: '10.50', valorGratuidade: '5.00' },
      { id: 2, valor: '20', valorGratuidade: null },
    ];
    const repository = {
      findAllPaginated: jest.fn().mockResolvedValue([ordens, 40]),
      sumValorFiltered: jest.fn().mockResolvedValue(900),
      sumValorGratuidadeFiltered: jest.fn().mockResolvedValue(300),
    };
    const service = new OrdemPagamentoService(repository as any, {} as any, {} as any, {} as any);
    const filtros = { nomeConsorcio: 'STPC' };

    const resultado = await service.findPermissionarioListPaginated(1, 25, filtros);

    expect(resultado.data.map((o) => o.valorGratuidade)).toEqual([5, 0]);
    expect(resultado.valorTotalGratuidade).toBe(300);
    expect(repository.sumValorGratuidadeFiltered).toHaveBeenCalledWith(filtros);
  });
});
