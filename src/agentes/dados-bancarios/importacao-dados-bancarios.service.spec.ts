import * as XLSX from 'xlsx';
import { ImportacaoDadosBancariosService } from './importacao-dados-bancarios.service';

const CABECALHO = ['Núm identificação', 'Uniforme', 'CPF (só números)', 'Nome Completo', 'E-mail', 'Telefone', 'Codigo do Banco', 'Agência', 'Conta', 'Dígito'];
const linha = (cpf: string, banco = '260', agencia = '0001', conta = '50472149', digito = '9', nome = 'Fulano') => ['1', '', cpf, nome, '', '', banco, agencia, conta, digito];
const planilha = (linhas: unknown[][]) => {
  const livro = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(livro, XLSX.utils.aoa_to_sheet([CABECALHO, ...linhas]), 'Página1');
  return XLSX.write(livro, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
};
const guardador = (id: number, cpf: string, banco: Record<string, unknown> = {}) => ({
  id, cpf, fullName: `G${id}`, bankCode: null, bankAgency: null, bankAccount: null, bankAccountDigit: null, ...banco,
});

describe('ImportacaoDadosBancariosService', () => {
  const updates: unknown[][] = [];
  let afetadas: number;
  let existentes: ReturnType<typeof guardador>[];
  const manager = { query: jest.fn((_sql: string, params: unknown[]) => { updates.push(params); return Promise.resolve([[], afetadas]); }) };
  const dataSource = {
    query: jest.fn(() => Promise.resolve(existentes)),
    transaction: jest.fn(async (fn: (m: typeof manager) => Promise<unknown>) => fn(manager)),
  };
  const servico = new ImportacaoDadosBancariosService(dataSource as never);

  beforeEach(() => {
    updates.length = 0;
    afetadas = 1;
    jest.clearAllMocks();
  });

  it('simulação não grava e classifica cada linha', async () => {
    existentes = [
      guardador(1, '11111111111'),
      guardador(2, '22222222222', { bankCode: 104, bankAgency: '0001', bankAccount: '1', bankAccountDigit: '2' }),
      guardador(3, '44444444444'),
      guardador(4, '55555555555'),
      guardador(5, '55555555555'),
    ];
    const r = await servico.importar(
      planilha([linha('11111111111'), linha('22222222222'), linha('33333333333'), linha('44444444444', '', '', '', ''), linha('55555555555')]),
      false,
    );
    expect(r.aplicado).toBe(false);
    expect(r.resumo).toEqual({ inserido: 1, ja_tem_conta: 1, sem_guardador: 1, dados_invalidos: 1, cpf_repetido: 0, cpf_duplicado_no_sistema: 1 });
    expect(r.linhas.map((l) => l.categoria)).toEqual(['inserido', 'ja_tem_conta', 'sem_guardador', 'dados_invalidos', 'cpf_duplicado_no_sistema']);
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });

  it('aplicar grava só quem não tinha conta, com a condição de segurança no UPDATE', async () => {
    existentes = [guardador(1, '11111111111'), guardador(2, '22222222222', { bankAccount: '9' })];
    const r = await servico.importar(planilha([linha('11111111111'), linha('22222222222')]), true);
    expect(r.aplicado).toBe(true);
    expect(updates).toEqual([[1, 260, '0001', '50472149', '9', 6]]);
    expect(manager.query.mock.calls[0][0]).toContain(`"bankCode" IS NULL`);
    expect(r.resumo.inserido).toBe(1);
  });

  it('se o guardador ganhou conta durante a importação, não conta como inserido', async () => {
    existentes = [guardador(1, '11111111111')];
    afetadas = 0;
    const r = await servico.importar(planilha([linha('11111111111')]), true);
    expect(r.resumo).toMatchObject({ inserido: 0, ja_tem_conta: 1 });
  });

  it('CPF repetido: mesmos dados conta uma vez; dados diferentes não grava nenhum', async () => {
    existentes = [guardador(1, '11111111111'), guardador(2, '22222222222')];
    const r = await servico.importar(
      planilha([linha('11111111111'), linha('11111111111'), linha('22222222222', '260', '0001', '1', '1'), linha('22222222222', '104', '0002', '2', '2')]),
      true,
    );
    expect(r.resumo).toMatchObject({ inserido: 1, cpf_repetido: 3 });
    expect(updates).toHaveLength(1);
  });

  it('completa com zeros até 11 dígitos antes de comparar e não trata número maior como CPF', async () => {
    existentes = [guardador(1, '05491888788')];
    const r = await servico.importar(planilha([linha('5491888788'), linha('12345678000199')]), true);
    expect(r.linhas.map((l) => [l.cpf, l.categoria])).toEqual([
      ['05491888788', 'inserido'],
      ['12345678000199', 'dados_invalidos'],
    ]);
    expect(dataSource.query).toHaveBeenCalledWith(expect.any(String), [expect.anything(), ['05491888788']]);
  });

  it('sem linhas com CPF não consulta nem grava', async () => {
    const r = await servico.importar(planilha([['1', '', '', 'x']]), true);
    expect(r.total).toBe(0);
    expect(dataSource.query).not.toHaveBeenCalled();
  });
});
