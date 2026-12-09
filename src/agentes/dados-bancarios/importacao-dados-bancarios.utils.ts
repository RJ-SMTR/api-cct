import { HttpException, HttpStatus } from '@nestjs/common';
import * as XLSX from 'xlsx';

export interface LinhaPlanilha {
  /** Número da linha na planilha (cabeçalho = 1). */
  linha: number;
  numId: string;
  cpf: string;
  nome: string;
  banco: string;
  agencia: string;
  conta: string;
  digito: string;
}

export interface DadosBancarios {
  bankCode: number;
  bankAgency: string;
  bankAccount: string;
  bankAccountDigit: string;
}

export type ResultadoNormalizacao = { ok: true; dados: DadosBancarios; ajuste?: string } | { ok: false; motivo: string };

export const somenteDigitos = (valor: unknown): string => String(valor ?? '').replace(/\D/g, '');
const texto = (valor: unknown): string => String(valor ?? '').trim();
const semAcento = (valor: string): string => valor.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

const erro = (mensagem: string) => new HttpException({ error: mensagem }, HttpStatus.UNPROCESSABLE_ENTITY);

/** Colunas procuradas pelo nome do cabeçalho (sem acento e sem diferenciar maiúsculas). */
const COLUNAS: Record<keyof Omit<LinhaPlanilha, 'linha'>, (cabecalho: string) => boolean> = {
  numId: (c) => c.startsWith('num') && c.includes('identific'),
  cpf: (c) => c.startsWith('cpf'),
  nome: (c) => c.startsWith('nome'),
  banco: (c) => c.includes('banco'),
  agencia: (c) => c.startsWith('agencia'),
  conta: (c) => c === 'conta',
  digito: (c) => c.startsWith('digito'),
};

/** Lê a primeira aba da planilha ("Página1" se existir) e devolve as linhas que têm CPF. */
export function lerLinhasDaPlanilha(buffer: Buffer): LinhaPlanilha[] {
  let livro: XLSX.WorkBook;
  try {
    livro = XLSX.read(buffer, { type: 'buffer' });
  } catch {
    throw erro('Não foi possível ler a planilha. Envie um arquivo .xlsx válido.');
  }
  const aba = livro.Sheets['Página1'] ?? livro.Sheets[livro.SheetNames[0]];
  if (!aba) throw erro('A planilha está vazia.');

  const linhas = XLSX.utils.sheet_to_json<unknown[]>(aba, { header: 1, raw: false, defval: '' });
  const cabecalho = (linhas[0] ?? []).map((c) => semAcento(texto(c)));
  const indice = {} as Record<keyof typeof COLUNAS, number>;
  const faltando: string[] = [];
  (Object.keys(COLUNAS) as (keyof typeof COLUNAS)[]).forEach((campo) => {
    indice[campo] = cabecalho.findIndex(COLUNAS[campo]);
    if (indice[campo] < 0 && ['cpf', 'banco', 'agencia', 'conta', 'digito'].includes(campo)) faltando.push(campo);
  });
  if (faltando.length) {
    throw erro(`Colunas não encontradas na primeira linha da planilha: ${faltando.join(', ')}.`);
  }

  const celula = (linha: unknown[], campo: keyof typeof COLUNAS) => (indice[campo] >= 0 ? texto(linha[indice[campo]]) : '');
  return linhas
    .slice(1)
    .map((linha, i) => ({
      linha: i + 2,
      numId: celula(linha, 'numId'),
      cpf: celula(linha, 'cpf'),
      nome: celula(linha, 'nome'),
      banco: celula(linha, 'banco'),
      agencia: celula(linha, 'agencia'),
      conta: celula(linha, 'conta'),
      digito: celula(linha, 'digito'),
    }))
    .filter((l) => somenteDigitos(l.cpf));
}

export const cpfDaLinha = (linha: Pick<LinhaPlanilha, 'cpf'>): string => somenteDigitos(linha.cpf).padStart(11, '0');

/**
 * Valida e normaliza os dados bancários de uma linha. A planilha perde zeros à esquerda e mistura formatos
 * ("1565-2", "29819-0", conta da Caixa com a agência na frente), então:
 * - agência: ignora o dígito depois do hífen e completa com zeros até 4 dígitos (máx. 5);
 * - conta: separa o dígito quando vem junto ("29819-0"); acima de 12 dígitos só a Caixa (104) é aceita, usando os 12 últimos.
 */
export function normalizarDadosBancarios(linha: Pick<LinhaPlanilha, 'banco' | 'agencia' | 'conta' | 'digito'>): ResultadoNormalizacao {
  const banco = somenteDigitos(linha.banco);
  if (!banco) return { ok: false, motivo: 'banco vazio' };
  const bankCode = Number(banco);
  if (!Number.isInteger(bankCode) || bankCode <= 0 || bankCode > 999) return { ok: false, motivo: `banco inválido (${linha.banco})` };

  let agencia = somenteDigitos(texto(linha.agencia).split('-')[0]);
  if (!agencia) return { ok: false, motivo: 'agência vazia' };
  if (agencia.length < 4) agencia = agencia.padStart(4, '0');
  if (agencia.length > 5) return { ok: false, motivo: `agência inválida (${linha.agencia})` };

  let contaTexto = texto(linha.conta);
  let digitoTexto = texto(linha.digito);
  const partes = contaTexto.split('-');
  if (partes.length === 2) {
    if (!digitoTexto) digitoTexto = partes[1];
    contaTexto = partes[0];
  }
  let conta = somenteDigitos(contaTexto);
  if (!conta) return { ok: false, motivo: 'conta vazia' };
  if (!/^\d$/.test(digitoTexto)) return { ok: false, motivo: `dígito inválido ou vazio (${digitoTexto || 'vazio'})` };

  let ajuste: string | undefined;
  if (conta.length > 12) {
    if (bankCode !== 104) return { ok: false, motivo: `conta com mais de 12 dígitos (${conta})` };
    ajuste = `conta ${conta} reduzida aos 12 últimos dígitos`;
    conta = conta.slice(-12);
  }
  return { ok: true, dados: { bankCode, bankAgency: agencia, bankAccount: conta, bankAccountDigit: digitoTexto }, ajuste };
}
