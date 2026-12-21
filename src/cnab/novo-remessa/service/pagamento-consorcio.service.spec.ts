import * as bcrypt from 'bcryptjs';
import { HttpException } from '@nestjs/common';
import { PagamentoConsorcioService } from './pagamento-consorcio.service';

describe('PagamentoConsorcioService', () => {
  // O CustomLogger soma global.__localTzOffset ao timestamp; fora do bootstrap fica indefinido.
  beforeAll(() => {
    (global as any).__localTzOffset = (global as any).__localTzOffset ?? 0;
  });


  const INICIO = new Date('2099-01-06T00:00:00.000Z');
  const FIM = new Date('2099-01-08T23:59:59.999Z');
  const vigente = { id: 3, descontoId: 3, consorcio: 'Intersul', efeito: 'retido', forma: 'percentual', quantia: '5.00', descritivo: 'Desconto judicial' };

  let detalheA: any, preparo: any, usuarios: any, agrupado: any, descontos: any, remessa: any, service: PagamentoConsorcioService;

  beforeEach(() => {
    detalheA = { getOne: jest.fn().mockResolvedValue({ id: 50, valorLancamento: '94000.00' }), save: jest.fn() };
    preparo = { registrarAuditoria: jest.fn(), sincronizarTipoContaHistorico: jest.fn().mockResolvedValue(0), listarPreparados: jest.fn().mockResolvedValue([]), desfazerAgrupamentos: jest.fn() };
    usuarios = { findOne: jest.fn().mockResolvedValue({ id: 7, password: bcrypt.hashSync('teste', 4) }) };
    agrupado = { prepararPagamentoAgrupados: jest.fn(), getOrdens: jest.fn().mockResolvedValue([{ id: 10 }]) };
    descontos = {
      vigentes: jest.fn().mockResolvedValue([vigente]),
      aplicadosNoCiclo: jest.fn().mockResolvedValue(new Map()),
      parcelasPorCiclo: jest.fn().mockResolvedValue([{ agrupadoId: 10, consorcio: 'Intersul', cicloInicio: '2099-01-06', valor: '100000', valorTotal: '100000' }]),
      gravarAplicados: jest.fn(),
    };
    remessa = { prepararRemessa: jest.fn().mockResolvedValue(new Map()) };
    service = criar();
  });

  // Order of the constructor parameters.
  const criar = () => new (PagamentoConsorcioService as any)(remessa, detalheA, preparo, usuarios, agrupado, descontos);

  describe('prepararPagamentos', () => {
    it('hands the net amounts to the remessa and records what each discount took', async () => {
      await service.prepararPagamentos(INICIO, FIM);

      expect(remessa.prepararRemessa.mock.calls[0][10]).toEqual(new Map([[10, { lancamento: 95000, efetivado: 95000 }]]));
      expect(descontos.gravarAplicados).toHaveBeenCalledWith([10], [{ id: 3, agrupadoId: 10, cicloInicio: '2099-01-06', valor: 5000 }]);
    });

    it('pays the other cycles when a cycle discount reaches its own orders, and warns on that payment', async () => {
      descontos.vigentes.mockImplementation(async (ciclo: string) => (ciclo === '2099-01-02' ? [{ ...vigente, forma: 'valor', quantia: '1000.00' }] : []));
      descontos.parcelasPorCiclo.mockResolvedValue([
        { agrupadoId: 10, consorcio: 'Intersul', cicloInicio: '2099-01-02', valor: '10', valorTotal: '100010' },
        { agrupadoId: 10, consorcio: 'Intersul', cicloInicio: '2099-01-06', valor: '100000', valorTotal: '100010' },
      ]);
      preparo.listarPreparados.mockResolvedValue([{ detalheAId: 50, agrupadoId: 10, valorBi: 100000 }, { detalheAId: 51, agrupadoId: 11, valorBi: 50 }]);

      const lista = await service.prepararPagamentos(INICIO, FIM);

      expect(remessa.prepararRemessa.mock.calls[0][10]).toEqual(new Map([[10, { lancamento: 100000, efetivado: 100000 }]]));
      expect(preparo.desfazerAgrupamentos).not.toHaveBeenCalled();
      expect(lista).toEqual([
        { detalheAId: 50, agrupadoId: 10, valorBi: 100000, avisos: ['Os descontos do ciclo de 2099-01-02 (R$ 1000.00) foram limitados ao valor das ordens desse ciclo (R$ 10.00)'] },
        { detalheAId: 51, agrupadoId: 11, valorBi: 50 },
      ]);
    });

    it('stops before grouping when the discounts cannot be read', async () => {
      descontos.vigentes.mockRejectedValue(new Error('banco fora'));

      await expect(service.prepararPagamentos(INICIO, FIM)).rejects.toThrow('banco fora');

      expect(agrupado.prepararPagamentoAgrupados).not.toHaveBeenCalled();
      expect(remessa.prepararRemessa).not.toHaveBeenCalled();
    });
  });

  describe('atualizarValorBi', () => {
    it('stores the typed amount as the final net and audits the change', async () => {
      expect(await service.atualizarValorBi(50, 90000.004, 'teste', 7)).toEqual({ detalheAId: 50, valorAnterior: 94000, valorNovo: 90000 });

      expect(detalheA.save).toHaveBeenCalledWith({ id: 50, valorLancamento: 90000 });
      expect(preparo.registrarAuditoria).toHaveBeenCalledWith(50, 7, 94000, 90000);
    });

    it('changes nothing when the password is wrong', async () => {
      await expect(service.atualizarValorBi(50, 90000, 'errada', 7)).rejects.toBeInstanceOf(HttpException);

      expect(detalheA.save).not.toHaveBeenCalled();
      expect(preparo.registrarAuditoria).not.toHaveBeenCalled();
    });
  });
});
