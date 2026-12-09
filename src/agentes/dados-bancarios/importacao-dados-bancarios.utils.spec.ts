import * as XLSX from 'xlsx';
import { cpfDaLinha, lerLinhasDaPlanilha, normalizarDadosBancarios } from './importacao-dados-bancarios.utils';

const planilha = (linhas: unknown[][], aba = 'Página1') => {
  const livro = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(livro, XLSX.utils.aoa_to_sheet(linhas), aba);
  return XLSX.write(livro, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
};
const CABECALHO = ['Núm identificação', 'Uniforme', 'CPF (só números)', 'Nome Completo', 'E-mail', 'Telefone', 'Codigo do Banco', 'Agência', 'Conta', 'Dígito'];

describe('lerLinhasDaPlanilha', () => {
  it('acha as colunas pelo cabeçalho e ignora linhas sem CPF', () => {
    const buffer = planilha([CABECALHO, ['86', '', '05491888788', 'Andreia', 'a@a.com', '2198', '260', '0001', '50472149', '9'], ['87', '', '', 'Sem CPF', '', '', '', '', '', '']]);
    expect(lerLinhasDaPlanilha(buffer)).toEqual([
      { linha: 2, numId: '86', cpf: '05491888788', nome: 'Andreia', banco: '260', agencia: '0001', conta: '50472149', digito: '9' },
    ]);
  });

  it('funciona com colunas em outra ordem', () => {
    const buffer = planilha([['Conta', 'Dígito', 'Agência', 'Codigo do Banco', 'CPF'], ['123', '4', '0001', '104', '1234567890']]);
    expect(lerLinhasDaPlanilha(buffer)[0]).toMatchObject({ cpf: '1234567890', banco: '104', agencia: '0001', conta: '123', digito: '4' });
  });

  it('recusa planilha sem as colunas necessárias e arquivo que não é planilha', () => {
    expect(() => lerLinhasDaPlanilha(planilha([['CPF', 'Nome'], ['1', 'x']]))).toThrow();
    expect(() => lerLinhasDaPlanilha(Buffer.from('não é planilha'))).toThrow();
  });
});

describe('cpfDaLinha', () => {
  it('completa zeros à esquerda e tira pontuação', () => {
    expect(cpfDaLinha({ cpf: '5491888788' })).toBe('05491888788');
    expect(cpfDaLinha({ cpf: '054.918.887-88' })).toBe('05491888788');
  });
});

describe('normalizarDadosBancarios', () => {
  const dados = (banco: string, agencia: string, conta: string, digito: string) => normalizarDadosBancarios({ banco, agencia, conta, digito });

  it('aceita dados completos', () => {
    expect(dados('260', '0001', '50472149', '9')).toEqual({ ok: true, dados: { bankCode: 260, bankAgency: '0001', bankAccount: '50472149', bankAccountDigit: '9' }, ajuste: undefined });
  });

  it('completa zeros da agência e descarta o dígito depois do hífen', () => {
    expect(dados('33', '892', '1', '2')).toMatchObject({ ok: true, dados: { bankCode: 33, bankAgency: '0892' } });
    expect(dados('033', '1565-2', '1', '2')).toMatchObject({ ok: true, dados: { bankAgency: '1565' } });
  });

  it('separa o dígito quando vem junto da conta', () => {
    expect(dados('033', '2892', '29819-0', '')).toMatchObject({ ok: true, dados: { bankAccount: '29819', bankAccountDigit: '0' } });
  });

  it('Caixa com conta longa fica com os 12 últimos dígitos; outro banco é recusado', () => {
    expect(dados('104', '1288', '1288000775251412', '1')).toMatchObject({ ok: true, dados: { bankAccount: '000775251412' }, ajuste: expect.stringContaining('12 últimos') });
    expect(dados('237', '1288', '1288000775251412', '1')).toMatchObject({ ok: false, motivo: expect.stringContaining('mais de 12') });
  });

  it.each([
    ['banco vazio', dados('', '0001', '1', '1')],
    ['banco inválido', dados('1234', '0001', '1', '1')],
    ['agência vazia', dados('260', '', '1', '1')],
    ['agência com mais de 5 dígitos', dados('260', '123456', '1', '1')],
    ['conta vazia', dados('260', '0001', '', '1')],
    ['dígito vazio', dados('260', '0001', '123', '')],
    ['dígito com letra', dados('260', '0001', '123', 'X')],
  ])('recusa: %s', (_nome, resultado) => {
    expect(resultado.ok).toBe(false);
  });
});
