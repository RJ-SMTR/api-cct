import { HttpException } from '@nestjs/common';
import { ExtratoConciliacaoRepository, LancamentoConciliacao, PagamentoConciliacaoRow } from 'src/cnab/repository/extrato/extrato-conciliacao.repository';
import { ExtratoConciliacaoService } from './extrato-conciliacao.service';
import { INTERSUL_CPF_CNPJ } from './extrato-conciliacao.utils';

const lanc = (p: Partial<LancamentoConciliacao>): LancamentoConciliacao => ({
  id: 1,
  conta: 'bilhetagem',
  data: '2026-11-13',
  tipo: 'D',
  valor: '0',
  descricao: 'PAGAMENTO A FORNECEDOR',
  nsr: 1,
  ...p,
});

let seq = 100;
const row = (p: Partial<PagamentoConciliacaoRow>): PagamentoConciliacaoRow => ({
  detalheAId: ++seq,
  headerArquivoId: 1309,
  nsa: 1309,
  dataGeracao: '2026-11-13',
  formaLancamento: '41',
  valor: '0',
  data: '2026-11-13',
  status: 3,
  motivo: '00',
  temPai: false,
  favorecidoId: 1,
  favorecido: 'Favorecido',
  cpfCnpj: '00000000000191',
  banco: '104',
  agencia: '1',
  conta: '1-0',
  repagamentoData: null,
  repagamentoNsa: null,
  repagamentoValor: null,
  repagamentoStatus: null,
  ...p,
});

describe('ExtratoConciliacaoService', () => {
  let repo: jest.Mocked<ExtratoConciliacaoRepository>;
  let service: ExtratoConciliacaoService;

  beforeEach(() => {
    repo = {
      findLancamento: jest.fn(),
      findLancamentosDoDia: jest.fn(),
      findPagamentos: jest.fn(),
    } as unknown as jest.Mocked<ExtratoConciliacaoRepository>;
    service = new ExtratoConciliacaoService(repo);
  });

  it('saída: devolve a remessa, os pagamentos com situação e explica o desconto da Intersul e as devoluções', async () => {
    const lancamento = lanc({ id: 5244, valor: '19608559.03' });
    repo.findLancamento.mockResolvedValue(lancamento);
    repo.findLancamentosDoDia.mockResolvedValue([lancamento, lanc({ id: 5245, tipo: 'D', descricao: 'DEBITO AUTORIZADO', valor: '106137.90' })]);
    repo.findPagamentos.mockResolvedValue([
      row({ valor: '2122757.90', cpfCnpj: INTERSUL_CPF_CNPJ, favorecido: 'Intersul' }),
      row({ valor: '17589739.03' }),
      row({ valor: '2200.00', status: 4, motivo: '02' }),
    ]);

    const r = await service.conciliar(5244);

    expect(repo.findPagamentos).toHaveBeenCalledWith(1, '2026-11-13', '2026-11-13');
    expect(r).toMatchObject({
      tipoConciliacao: 'saida',
      situacao: 'conciliado',
      diferenca: 0,
      valorIntersulDebitoAutorizado: 106137.9,
      remessas: [{ nsa: 1309, grupo: 'TED', qtd: 3, valor: 19714696.93, valorConsiderado: 19608559.03, semIntersul: true }],
    });
    expect(r.pagamentos).toHaveLength(3);
    expect(r.pagamentos[2]).toMatchObject({ situacao: 'devolvido', motivo: '02' });
    expect(r.resumo.devolvido).toEqual({ qtd: 1, valor: 2200 });
    expect(r.observacao).toContain('Intersul');
    expect(r.observacao).toContain('1 pagamento(s) devolvido(s)');
  });

  it('devolução: procura os devolvidos dos 7 dias anteriores e devolve o pagamento com o repagamento do pai', async () => {
    const lancamento = lanc({ id: 7, tipo: 'C', descricao: 'DEVOLUCAO DE TED', valor: '699.36', data: '2026-06-12' });
    repo.findLancamento.mockResolvedValue(lancamento);
    repo.findLancamentosDoDia.mockResolvedValue([lancamento]);
    repo.findPagamentos.mockResolvedValue([
      row({
        detalheAId: 264728,
        valor: '699.36',
        data: '2026-06-12',
        status: 5,
        motivo: '00',
        temPai: true,
        repagamentoData: '2026-06-16',
        repagamentoNsa: 900,
        repagamentoValor: '699.36',
        repagamentoStatus: 3,
      }),
    ]);

    const r = await service.conciliar(7);

    expect(repo.findPagamentos).toHaveBeenCalledWith(1, '2026-06-05', '2026-06-12', true);
    expect(r).toMatchObject({ tipoConciliacao: 'devolucao', situacao: 'conciliado', valorPagamentos: 699.36, diferenca: 0 });
    expect(r.pagamentos[0]).toMatchObject({
      detalheAId: 264728,
      situacao: 'devolvido_repago',
      repagamento: { data: '2026-06-16', nsa: 900, valor: 699.36, pago: true },
    });
  });

  it('recusa lançamento que não é saída de pagamentos nem devolução', async () => {
    repo.findLancamento.mockResolvedValue(lanc({ tipo: 'C', descricao: 'PIX RECEBIDO' }));
    await expect(service.conciliar(1)).rejects.toBeInstanceOf(HttpException);
    expect(repo.findPagamentos).not.toHaveBeenCalled();
  });

  it('recusa conta que não é de pagamentos', async () => {
    repo.findLancamento.mockResolvedValue(lanc({ conta: 'outras' }));
    await expect(service.conciliar(1)).rejects.toMatchObject({ status: 422 });
  });

  it('lançamento inexistente: 404', async () => {
    repo.findLancamento.mockResolvedValue(undefined);
    await expect(service.conciliar(99)).rejects.toMatchObject({ status: 404 });
  });
});
