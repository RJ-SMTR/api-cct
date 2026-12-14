import { FavorecidoEmpresaCpfCnpjEnum } from 'src/cnab/enums/favorecido-empresa.enum';

/**
 * Conciliação do extrato bancário com os pagamentos (ADR 0024). Nada liga `extrato_detalhe_e` a `detalhe_a`, então o
 * casamento é por conta (pagador), dia e valor:
 * - saída de pagamentos: o banco debita um "bloco" (arquivo de remessa x TED ou crédito em conta) por linha, às vezes
 *   vários blocos do mesmo dia numa linha só; o valor inclui os pagamentos que voltam depois como devolução, não inclui
 *   os rejeitados antes do débito nem os 5% da Intersul (debitados à parte como DEBITO AUTORIZADO);
 * - devolução: um pagamento de mesmo valor no mesmo dia, não pago (status 4) ou devolvido e repago (status 5).
 * Tudo aqui trabalha em centavos inteiros e é determinístico (só depende do dia e da conta).
 */

export type TipoConciliacao = 'saida' | 'devolucao';
export type SituacaoPagamento = 'pago' | 'devolvido' | 'devolvido_repago' | 'rejeitado' | 'em_aberto';
export type GrupoBloco = 'TED' | 'CREDITO_CONTA';
export type SituacaoConciliacao = 'conciliado' | 'aproximado' | 'ambiguo' | 'sem_correspondencia';

export const INTERSUL_CPF_CNPJ: string = FavorecidoEmpresaCpfCnpjEnum.Intersul;
/** Parte do pagamento da Intersul que o banco debita fora do lote, como DEBITO AUTORIZADO. */
export const PARCELA_DEBITO_AUTORIZADO_INTERSUL = 0.05;
/** Quantos dias antes da devolução procurar o pagamento quando não há candidato no mesmo dia. */
export const JANELA_DEVOLUCAO_DIAS = 7;
/** Diferença máxima (fração do valor da linha) para mostrar um bloco como correspondência aproximada. */
export const TOLERANCIA_APROXIMADO = 0.1;
/** Máximo de blocos que uma linha do extrato pode juntar. */
const MAX_BLOCOS_POR_LINHA = 4;

export const centavos = (v: number | string) => Math.round(Number(v) * 100);
const reais = (c: number) => Math.round(c) / 100;

export function tipoConciliacao(tipo: string, descricao: string): TipoConciliacao | null {
  const d = String(descricao ?? '').trim().toUpperCase();
  if (tipo === 'D' && /FORNEC/.test(d)) return 'saida';
  if (tipo === 'C' && (/^DEVOLUCAO DE TED/.test(d) || d === 'EST PG FOR')) return 'devolucao';
  return null;
}

/**
 * Situação de um pagamento pelo histórico. Status 5 (pendência paga) numa OPA filha é a tentativa que voltou e foi paga
 * depois pelo pai; no pai (ou sem linhagem) é o pagamento que pagou.
 */
export function situacaoPagamento(p: { status: number | null; motivo: string | null; temPai: boolean }): SituacaoPagamento {
  if (p.status === 3) return 'pago';
  if (p.status === 5) return p.temPai ? 'devolvido_repago' : 'pago';
  if (p.status === 4) return String(p.motivo ?? '').trim() === '02' ? 'devolvido' : 'rejeitado';
  return 'em_aberto';
}

/**
 * Fluxo antigo (até 02/2025): o detalhe_a não tem ordem_pagamento_agrupado_historico e a ocorrência do retorno fica só
 * em detalhe_a.ocorrenciasCnab. Traduz para o status/motivo do histórico: 00 pago, BD em aberto, outra (02, AL, AE, AM)
 * não pago, com a ocorrência como motivo.
 */
export function situacaoLegada(ocorrenciasCnab: string | null): { status: number | null; motivo: string | null } {
  const motivo = String(ocorrenciasCnab ?? '').trim() || null;
  if (!motivo) return { status: null, motivo: null };
  if (motivo === '00') return { status: 3, motivo };
  if (motivo === 'BD') return { status: 2, motivo };
  return { status: 4, motivo };
}

export const grupoDaForma = (formaLancamento: string | null): GrupoBloco => (String(formaLancamento ?? '').trim() === '41' ? 'TED' : 'CREDITO_CONTA');

export interface PagamentoConciliacao {
  detalheAId: number;
  headerArquivoId: number;
  nsa: number;
  formaLancamento: string | null;
  /** Em reais, como em `detalhe_a.valorLancamento`. */
  valor: number;
  situacao: SituacaoPagamento;
  intersul: boolean;
}

/** Valores em centavos. */
export interface BlocoSaida {
  chave: string;
  headerArquivoId: number;
  nsa: number;
  grupo: GrupoBloco;
  qtd: number;
  bruto: number;
  rejeitados: number;
  /** Parte da Intersul debitada à parte quando o valorLancamento é o valor cheio (5%). */
  intersul: number;
  /** Idem, quando o retorno gravava o lote x 1,05 (antes de 17/11/2026): valor - valor / 1,05. */
  intersulLote105: number;
}

export const chaveBloco = (headerArquivoId: number, grupo: GrupoBloco) => `${headerArquivoId}|${grupo}`;

export function montarBlocos(pagamentos: PagamentoConciliacao[]): BlocoSaida[] {
  const blocos = new Map<string, BlocoSaida>();
  for (const p of pagamentos) {
    const grupo = grupoDaForma(p.formaLancamento);
    const chave = chaveBloco(p.headerArquivoId, grupo);
    const b = blocos.get(chave) ?? { chave, headerArquivoId: p.headerArquivoId, nsa: p.nsa, grupo, qtd: 0, bruto: 0, rejeitados: 0, intersul: 0, intersulLote105: 0 };
    const valor = centavos(p.valor);
    b.qtd++;
    b.bruto += valor;
    if (p.situacao === 'rejeitado') b.rejeitados += valor;
    else if (p.intersul) {
      b.intersul += Math.round(valor * PARCELA_DEBITO_AUTORIZADO_INTERSUL);
      b.intersulLote105 += valor - Math.round(valor / (1 + PARCELA_DEBITO_AUTORIZADO_INTERSUL));
    }
    blocos.set(chave, b);
  }
  return [...blocos.values()].sort((a, b) => a.nsa - b.nsa || a.headerArquivoId - b.headerArquivoId || (a.grupo === 'TED' ? -1 : 1));
}

export interface BlocoEscolhido {
  chave: string;
  semRejeitados: boolean;
  semIntersul: boolean;
  /** Parte da Intersul descontada do bloco, em reais (0 sem desconto). */
  valorIntersul: number;
}

export interface ResultadoSaida {
  situacao: Exclude<SituacaoConciliacao, 'ambiguo'>;
  blocos: BlocoEscolhido[];
  /** Soma dos blocos escolhidos, em reais. */
  valorPagamentos: number;
  /** Valor do banco - valor dos pagamentos, em reais. */
  diferenca: number;
  /** 5% da Intersul descontados dos blocos (debitados à parte), em reais. */
  valorIntersulDebitoAutorizado: number;
  /** Sem correspondência: chaves dos blocos do dia que sobraram. */
  candidatos: string[];
}

interface Variante {
  valor: number;
  semRejeitados: boolean;
  /** Centavos da Intersul descontados (0 = sem desconto). */
  intersul: number;
}

/**
 * Valores que um bloco pode ter no extrato, do mais provável ao menos. A parte da Intersul (só em bloco com pagamento
 * da Intersul) pode ser 5% do valor cheio, valor - valor/1,05 (retorno antigo) ou um DEBITO AUTORIZADO do mesmo dia.
 */
function variantes(b: BlocoSaida, debitosAutorizados: number[]): Variante[] {
  const intersul = [0, ...new Set([b.intersul, b.intersulLote105, ...(b.intersul > 0 ? debitosAutorizados : [])].filter((x) => x > 0 && x < b.bruto))];
  const rejeitados = b.rejeitados ? [0, b.rejeitados] : [0];
  const v: Variante[] = [];
  for (const i of intersul) {
    for (const r of rejeitados) v.push({ valor: b.bruto - r - i, semRejeitados: r > 0, intersul: i });
  }
  // Variante sem valor entraria de carona em qualquer combinação exata.
  return v.filter((x) => x.valor > 0);
}

interface Opcao {
  mask: number;
  escolhas: { indice: number; variante: Variante }[];
  soma: number;
}

/** Combinações de até `max` blocos dentre `indices`, menores primeiro, cada uma com a primeira combinação de variantes. */
function* combinacoes(indices: number[], max: number): Generator<number[]> {
  for (let tamanho = 1; tamanho <= Math.min(max, indices.length); tamanho++) {
    const atual: number[] = [];
    function* rec(inicio: number): Generator<number[]> {
      if (atual.length === tamanho) {
        yield [...atual];
        return;
      }
      for (let i = inicio; i < indices.length; i++) {
        atual.push(indices[i]);
        yield* rec(i + 1);
        atual.pop();
      }
    }
    yield* rec(0);
  }
}

/** Todas as somas possíveis de uma combinação de blocos (produto das variantes). */
function somas(combo: number[], vars: Variante[][]): Opcao[] {
  let parciais: Opcao[] = [{ mask: 0, escolhas: [], soma: 0 }];
  for (const indice of combo) {
    const proximas: Opcao[] = [];
    for (const p of parciais) {
      for (const variante of vars[indice]) {
        proximas.push({ mask: p.mask | (1 << indice), escolhas: [...p.escolhas, { indice, variante }], soma: p.soma + variante.valor });
      }
    }
    parciais = proximas;
  }
  return parciais;
}

function resultado(linha: number, blocos: BlocoSaida[], opcao: Opcao, situacao: ResultadoSaida['situacao']): ResultadoSaida {
  return {
    situacao,
    blocos: opcao.escolhas.map((e) => ({
      chave: blocos[e.indice].chave,
      semRejeitados: e.variante.semRejeitados,
      semIntersul: e.variante.intersul > 0,
      valorIntersul: reais(e.variante.intersul),
    })),
    valorPagamentos: reais(opcao.soma),
    diferenca: reais(linha - opcao.soma),
    valorIntersulDebitoAutorizado: reais(opcao.escolhas.reduce((s, e) => s + e.variante.intersul, 0)),
    candidatos: [],
  };
}

/**
 * Casa todas as saídas de pagamento de uma conta num dia com os blocos de remessa do mesmo pagador e vencimento.
 * `debitosAutorizadosDoDia`: valores dos DEBITO AUTORIZADO da conta no dia (parte da Intersul debitada à parte).
 * Primeiro maximiza as linhas que fecham exato (sem reusar bloco); as que sobram ficam com a combinação de menor
 * diferença, se estiver dentro da tolerância.
 */
export function conciliarSaidasDoDia(
  linhas: { id: number; valor: number | string }[],
  blocos: BlocoSaida[],
  debitosAutorizadosDoDia: (number | string)[] = [],
): Map<number, ResultadoSaida> {
  const debitos = debitosAutorizadosDoDia.map(centavos);
  const vars = blocos.map((b) => variantes(b, debitos));
  const todos = blocos.map((_, i) => i);
  const max = blocos.length > 20 ? 2 : MAX_BLOCOS_POR_LINHA;
  const ordenadas = linhas
    .map((l) => ({ id: l.id, valor: centavos(l.valor) }))
    .sort((a, b) => a.valor - b.valor || a.id - b.id);

  // Opções exatas de cada linha.
  const exatas: Opcao[][] = ordenadas.map((l) => {
    const porMask = new Map<number, Opcao>();
    for (const combo of combinacoes(todos, max)) {
      const opcao = somas(combo, vars).find((o) => o.soma === l.valor);
      if (opcao && !porMask.has(opcao.mask)) porMask.set(opcao.mask, opcao);
    }
    // Empate entre opções exatas: primeiro as que não supõem débito de pagamento rejeitado (06/12/2024 CETT: a linha
    // de 1.030 é o crédito em conta da NSA 547, não um dos arquivos todo AL). O bruto com rejeitados continua valendo
    // quando é a única explicação: no fluxo antigo da bilhetagem há arquivos todo AL/AE/AM que o banco debitou.
    const debitaRejeitados = (o: Opcao) => o.escolhas.filter((e) => !e.variante.semRejeitados && blocos[e.indice].rejeitados > 0).length;
    return [...porMask.values()].sort((a, b) => debitaRejeitados(a) - debitaRejeitados(b));
  });

  // Atribuição que fecha o maior número de linhas sem repetir bloco.
  const memo = new Map<string, { qtd: number; escolhas: (Opcao | null)[] }>();
  const melhor = (i: number, usados: number): { qtd: number; escolhas: (Opcao | null)[] } => {
    if (i === ordenadas.length) return { qtd: 0, escolhas: [] };
    const chave = `${i}|${usados}`;
    const salvo = memo.get(chave);
    if (salvo) return salvo;
    let res = { qtd: -1, escolhas: [] as (Opcao | null)[] };
    for (const opcao of exatas[i]) {
      if (opcao.mask & usados) continue;
      const resto = melhor(i + 1, usados | opcao.mask);
      if (resto.qtd + 1 > res.qtd) res = { qtd: resto.qtd + 1, escolhas: [opcao, ...resto.escolhas] };
    }
    const pulando = melhor(i + 1, usados);
    if (pulando.qtd > res.qtd) res = { qtd: pulando.qtd, escolhas: [null, ...pulando.escolhas] };
    memo.set(chave, res);
    return res;
  };
  const { escolhas } = melhor(0, 0);

  const saida = new Map<number, ResultadoSaida>();
  let usados = 0;
  ordenadas.forEach((l, i) => {
    const opcao = escolhas[i];
    if (!opcao) return;
    usados |= opcao.mask;
    saida.set(l.id, resultado(l.valor, blocos, opcao, 'conciliado'));
  });

  // Aproximadas: maiores primeiro, menor diferença absoluta entre os blocos que sobraram.
  for (const l of [...ordenadas].reverse()) {
    if (saida.has(l.id)) continue;
    const livres = todos.filter((i) => !(usados & (1 << i)));
    let perto: Opcao | null = null;
    for (const combo of combinacoes(livres, max)) {
      for (const opcao of somas(combo, vars)) {
        if (!perto || Math.abs(l.valor - opcao.soma) < Math.abs(l.valor - perto.soma)) perto = opcao;
      }
    }
    if (perto && Math.abs(l.valor - perto.soma) <= Math.abs(l.valor) * TOLERANCIA_APROXIMADO) {
      usados |= perto.mask;
      saida.set(l.id, resultado(l.valor, blocos, perto, 'aproximado'));
    } else {
      saida.set(l.id, {
        situacao: 'sem_correspondencia',
        blocos: [],
        valorPagamentos: 0,
        diferenca: reais(l.valor),
        valorIntersulDebitoAutorizado: 0,
        candidatos: livres.map((i) => blocos[i].chave),
      });
    }
  }
  return saida;
}

export interface CandidatoDevolucao {
  detalheAId: number;
  /** Em reais. */
  valor: number | string;
  /** Vencimento do pagamento, YYYY-MM-DD. */
  data: string;
}

export interface ResultadoDevolucao {
  situacao: SituacaoConciliacao;
  detalheAIds: number[];
}

export const somarDias = (dia: string, dias: number) => new Date(Date.parse(`${dia}T00:00:00Z`) + dias * 86400000).toISOString().slice(0, 10);

/**
 * Casa as devoluções de uma conta num dia com os pagamentos devolvidos do mesmo pagador. `candidatos` deve trazer os
 * pagamentos devolvidos de `JANELA_DEVOLUCAO_DIAS` dias antes até o dia.
 */
export function conciliarDevolucoesDoDia(
  dia: string,
  linhas: { id: number; valor: number | string }[],
  candidatos: CandidatoDevolucao[],
): Map<number, ResultadoDevolucao> {
  const inicioJanela = somarDias(dia, -JANELA_DEVOLUCAO_DIAS);
  const saida = new Map<number, ResultadoDevolucao>();
  for (const l of linhas) {
    const valor = centavos(l.valor);
    const mesmoValor = candidatos.filter((c) => centavos(c.valor) === valor);
    const noDia = mesmoValor.filter((c) => c.data === dia).map((c) => c.detalheAId).sort((a, b) => a - b);
    const linhasIguais = linhas.filter((x) => centavos(x.valor) === valor).length;
    if (noDia.length === 1 && linhasIguais === 1) {
      saida.set(l.id, { situacao: 'conciliado', detalheAIds: noDia });
      continue;
    }
    if (noDia.length) {
      saida.set(l.id, { situacao: 'ambiguo', detalheAIds: noDia });
      continue;
    }
    const antes = mesmoValor.filter((c) => c.data < dia && c.data >= inicioJanela);
    if (antes.length) {
      const ultimaData = antes.map((c) => c.data).sort().at(-1);
      const ids = antes.filter((c) => c.data === ultimaData).map((c) => c.detalheAId).sort((a, b) => a - b);
      saida.set(l.id, { situacao: 'aproximado', detalheAIds: ids });
      continue;
    }
    saida.set(l.id, { situacao: 'sem_correspondencia', detalheAIds: [] });
  }
  return saida;
}
