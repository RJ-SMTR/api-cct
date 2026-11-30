import { HttpException, HttpStatus } from '@nestjs/common';
import { AuditoriaService, TAMANHO_LOTE_APROVACAO } from './auditoria.service';

describe('AuditoriaService.aprovarPendentes', () => {
  const build = (ids: number[], restantes = 0) => {
    const query = jest
      .fn()
      .mockResolvedValueOnce(ids.map((id) => ({ id: String(id) })))
      .mockResolvedValueOnce([{ restantes }]);
    const service = new AuditoriaService({ query } as any);
    const revisar = jest.spyOn(service, 'revisarQuarentena').mockResolvedValue({ id: 1, status: 'aprovada' });
    return { service, query, revisar };
  };

  it('aprova cada item do lote, em ordem, pela mesma regra da aprovação individual', async () => {
    const { service, query, revisar } = build([11, 12], 3);

    await expect(service.aprovarPendentes({ ateId: 90, observacao: ' conferido ' }, 45)).resolves.toEqual({
      aprovadas: 2,
      falhas: [],
      ultimoId: 12,
      restantes: 3,
    });

    expect(revisar.mock.calls).toEqual([
      [11, 'aprovar', 45, 'Aprovação em lote: conferido'],
      [12, 'aprovar', 45, 'Aprovação em lote: conferido'],
    ]);
    // só pendentes, entre o cursor e o limite do retrato, em lotes
    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain("status = 'pendente'");
    expect(sql).toContain(`LIMIT ${TAMANHO_LOTE_APROVACAO}`);
    expect(params).toEqual([90, 0]);
    // os restantes são contados depois do último item processado
    expect(query.mock.calls[1][1]).toEqual([90, 12]);
  });

  it('um item com erro não impede os demais e o cursor passa por ele', async () => {
    const { service, revisar } = build([11, 12, 13]);
    revisar.mockRejectedValueOnce(new HttpException({ error: 'A ordem de pagamento não existe mais.' }, HttpStatus.CONFLICT));
    revisar.mockRejectedValueOnce(new Error('detalhe interno'));
    jest.spyOn((service as any).logger, 'error').mockImplementation(() => undefined);

    const r = await service.aprovarPendentes({ ateId: 90, aposId: 10, bqId: 7 }, 45);

    expect(r.aprovadas).toBe(1);
    expect(r.ultimoId).toBe(13);
    expect(r.falhas).toEqual([
      { id: 11, erro: 'A ordem de pagamento não existe mais.' },
      { id: 12, erro: 'Erro inesperado ao aplicar (ver o log do servidor).' },
    ]);
    expect(revisar.mock.calls[2]).toEqual([13, 'aprovar', 45, 'Aprovação em lote.']);
  });

  it('recusa pedido sem o limite do retrato (não aprova às cegas)', async () => {
    const { service, query } = build([]);

    await expect(service.aprovarPendentes({ ateId: undefined as any }, 45)).rejects.toBeInstanceOf(HttpException);
    await expect(service.aprovarPendentes({ ateId: 10, aposId: -1 }, 45)).rejects.toBeInstanceOf(HttpException);
    expect(query).not.toHaveBeenCalled();
  });
});
