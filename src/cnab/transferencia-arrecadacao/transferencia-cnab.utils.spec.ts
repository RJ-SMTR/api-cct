import { Pagador } from 'src/cnab/entity/pagamento/pagador.entity';
import { remessaParaRetorno } from 'src/cnab/novo-remessa/test/remessa-to-retorno';
import { parseCnab240Pagamento } from 'src/cnab/utils/cnab/cnab-104-utils';
import { montarCnabTransferencia } from './transferencia-cnab.utils';

const pagador = (p: Partial<Pagador>) => ({ cpfCnpj: '546037000110', agencia: '4064', dvAgencia: '9', ...p }) as Pagador;

const origem = pagador({ id: 4, nomeEmpresa: 'CONTA ARRECADACAO', conta: '000600099999', dvConta: '5' });
const bilhetagem = pagador({ id: 1, nomeEmpresa: 'CB BILHETAGEM', conta: '000600071084', dvConta: '1', cpfCnpj: '11222333000181' });
const rotativo = pagador({ id: 3, nomeEmpresa: 'ROTATIVO', conta: '000566697069', dvConta: '7', cpfCnpj: '44555666000199' });

/** CNAB positions are 1-based and inclusive. */
const campo = (linha: string, inicio: number, fim: number) => linha.slice(inicio - 1, fim);

function gerar(destinos = [
  { pagador: bilhetagem, valorCentavos: 123456789, numeroDocumento: 41 },
  { pagador: rotativo, valorCentavos: 2501, numeroDocumento: 42 },
]) {
  const texto = montarCnabTransferencia({
    origem,
    destinos,
    nsa: 777,
    dataGeracao: new Date('2026-12-21T22:00:00.000Z'),
    dataVencimento: '2026-12-22',
    isTeste: false,
  });
  return { texto, linhas: texto.split(/\r?\n/).filter(Boolean) };
}

describe('montarCnabTransferencia', () => {
  it('writes 240-column records: file header, lot header, A/B per destination, lot and file trailers', () => {
    const { linhas } = gerar();
    expect(linhas).toHaveLength(2 + 2 * 2 + 2);
    expect(linhas.every((l) => l.length === 240)).toBe(true);
    expect(linhas.map((l) => campo(l, 8, 8) + (campo(l, 8, 8) === '3' ? campo(l, 14, 14) : ''))).toEqual(['0', '1', '3A', '3B', '3A', '3B', '5', '9']);
  });

  it('identifies the Arrecadação account as payer in the file and lot headers (ARR-24)', () => {
    const { linhas } = gerar();
    const [headerArquivo, headerLote] = linhas;
    expect(campo(headerArquivo, 1, 3)).toBe('104');
    expect(campo(headerArquivo, 19, 32)).toBe('00546037000110');
    expect(campo(headerArquivo, 53, 57)).toBe('04064');
    expect(campo(headerArquivo, 58, 58)).toBe('9');
    expect(campo(headerArquivo, 59, 70)).toBe('000600099999');
    expect(campo(headerArquivo, 71, 71)).toBe('5');
    expect(campo(headerArquivo, 73, 102).trim()).toBe('CONTA ARRECADACAO');
    expect(Number(campo(headerArquivo, 158, 163))).toBe(777);

    expect(campo(headerLote, 12, 13)).toBe('01');
    expect(campo(headerLote, 19, 32)).toBe('00546037000110');
    expect(campo(headerLote, 53, 57)).toBe('04064');
    expect(campo(headerLote, 58, 58)).toBe('9');
    expect(campo(headerLote, 59, 70)).toBe('000600099999');
    expect(campo(headerLote, 71, 71)).toBe('5');
    expect(campo(headerLote, 73, 102).trim()).toBe('CONTA ARRECADACAO');
  });

  it('pays each destination by Caixa credit with its account, name, exact amount, due date and document number (ARR-25, ARR-48)', () => {
    const { linhas } = gerar();
    const [a1, b1, a2, b2] = linhas.slice(2, 6);
    expect(campo(a1, 21, 23)).toBe('104');
    expect(campo(a1, 24, 28)).toBe('04064');
    expect(campo(a1, 30, 41)).toBe('000600071084');
    expect(campo(a1, 42, 42)).toBe('1');
    expect(campo(a1, 44, 73).trim()).toBe('CB BILHETAGEM');
    expect(Number(campo(a1, 74, 79))).toBe(41);
    expect(campo(a1, 94, 101)).toBe('22122026');
    expect(campo(a1, 120, 134)).toBe('000000123456789');
    expect(Number(campo(a1, 120, 134))).toBe(123456789);
    expect(Number(campo(a1, 163, 177))).toBe(0);
    // Each DetalheB carries its destination's CNPJ, not the origin's (ARR-25).
    expect(campo(b1, 19, 32)).toBe('11222333000181');

    expect(campo(a2, 30, 41)).toBe('000566697069');
    expect(Number(campo(a2, 74, 79))).toBe(42);
    expect(Number(campo(a2, 120, 134))).toBe(2501);
    expect(campo(b2, 19, 32)).toBe('44555666000199');
  });

  it('numbers the records 1..2N and closes the lot with count and sum (ARR-26)', () => {
    const { linhas } = gerar();
    expect(linhas.slice(2, 6).map((l) => Number(campo(l, 9, 13)))).toEqual([1, 2, 3, 4]);
    const trailerLote = linhas[6];
    expect(Number(campo(trailerLote, 18, 23))).toBe(6);
    expect(Number(campo(trailerLote, 24, 41))).toBe(123456789 + 2501);
    const trailerArquivo = linhas[7];
    expect(Number(campo(trailerArquivo, 18, 23))).toBe(1);
    expect(Number(campo(trailerArquivo, 24, 29))).toBe(8);
  });

  it('with a single destination writes a single A/B pair (ARR-47)', () => {
    const { linhas } = gerar([{ pagador: rotativo, valorCentavos: 100, numeroDocumento: 7 }]);
    expect(linhas).toHaveLength(6);
    expect(Number(campo(linhas[4], 24, 41))).toBe(100);
  });

  it('is read back by the return parser as one lot with the destinations, as the bank echoes it', () => {
    const { texto } = gerar();
    const parsed = parseCnab240Pagamento(remessaParaRetorno(texto, { ocorrenciaDetalheA: '00' }));
    expect(parsed.lotes).toHaveLength(1);
    const registros = parsed.lotes[0].registros;
    expect(registros.map((r) => String(r.detalheA.contaCorrenteDestino.value))).toEqual(['000600071084', '000566697069']);
    expect(registros.map((r) => Number(r.detalheA.numeroDocumentoEmpresa.value))).toEqual([41, 42]);
  });

  it('rejects a non-positive or fractional amount instead of writing it', () => {
    expect(() => gerar([{ pagador: rotativo, valorCentavos: 0, numeroDocumento: 7 }])).toThrow();
    expect(() => gerar([{ pagador: rotativo, valorCentavos: 10.5, numeroDocumento: 7 }])).toThrow();
    expect(() => gerar([])).toThrow();
  });
});
