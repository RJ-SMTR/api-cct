import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { descreverMotivo, PAGADOR_ID_POR_CONTA } from 'src/cnab/novo-remessa/service/dashboard-pagamentos.utils';
import { ExtratoConciliacaoRepository, LancamentoConciliacao, PagamentoConciliacaoRow } from 'src/cnab/repository/extrato/extrato-conciliacao.repository';
import {
  BlocoSaida,
  GrupoBloco,
  INTERSUL_CPF_CNPJ,
  JANELA_DEVOLUCAO_DIAS,
  PagamentoConciliacao,
  SituacaoConciliacao,
  SituacaoPagamento,
  chaveBloco,
  conciliarDevolucoesDoDia,
  conciliarSaidasDoDia,
  grupoDaForma,
  montarBlocos,
  situacaoPagamento,
  somarDias,
  tipoConciliacao,
  TipoConciliacao,
} from './extrato-conciliacao.utils';

export interface RemessaConciliacao {
  chave: string;
  headerArquivoId: number;
  nsa: number;
  dataGeracao: string | null;
  grupo: GrupoBloco;
  qtd: number;
  /** Soma dos pagamentos do bloco, em reais. */
  valor: number;
  /** Valor considerado no casamento (sem rejeitados e/ou sem os 5% da Intersul), em reais. */
  valorConsiderado: number;
  semRejeitados: boolean;
  semIntersul: boolean;
}

export interface PagamentoConciliacaoDto {
  detalheAId: number;
  nsa: number;
  grupo: GrupoBloco;
  data: string;
  valor: number;
  situacao: SituacaoPagamento;
  motivo: string | null;
  motivoDescricao: string | null;
  favorecidoId: number | null;
  favorecido: string | null;
  cpfCnpj: string | null;
  banco: string | null;
  agencia: string | null;
  conta: string | null;
  /** Pendência: o pagamento do agrupado pai, que pagou de novo. */
  repagamento: { data: string; nsa: number; valor: number; pago: boolean } | null;
}

export interface ConciliacaoExtrato {
  lancamento: Pick<LancamentoConciliacao, 'id' | 'conta' | 'data' | 'tipo' | 'descricao'> & { valor: number };
  tipoConciliacao: TipoConciliacao;
  situacao: SituacaoConciliacao;
  /** Soma dos pagamentos considerados, em reais. */
  valorPagamentos: number;
  /** Valor do banco - valor dos pagamentos, em reais. */
  diferenca: number;
  valorIntersulDebitoAutorizado: number;
  remessas: RemessaConciliacao[];
  pagamentos: PagamentoConciliacaoDto[];
  resumo: Record<SituacaoPagamento, { qtd: number; valor: number }>;
  observacao: string;
}

const arred = (n: number) => Math.round(n * 100) / 100;
const brl = (n: number) => n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const dataBr = (d: string) => d.split('-').reverse().join('/');
const soDigitos = (s: string | null) => String(s ?? '').replace(/\D/g, '');

function paraConciliacao(r: PagamentoConciliacaoRow): PagamentoConciliacao {
  return {
    detalheAId: r.detalheAId,
    headerArquivoId: r.headerArquivoId,
    nsa: r.nsa,
    formaLancamento: r.formaLancamento,
    valor: Number(r.valor),
    situacao: situacaoPagamento({ status: r.status, motivo: r.motivo, temPai: r.temPai }),
    intersul: soDigitos(r.cpfCnpj) === INTERSUL_CPF_CNPJ,
  };
}

function paraDto(r: PagamentoConciliacaoRow): PagamentoConciliacaoDto {
  const situacao = situacaoPagamento({ status: r.status, motivo: r.motivo, temPai: r.temPai });
  const comMotivo = situacao === 'devolvido' || situacao === 'rejeitado';
  return {
    detalheAId: r.detalheAId,
    nsa: r.nsa,
    grupo: grupoDaForma(r.formaLancamento),
    data: r.data,
    valor: Number(r.valor),
    situacao,
    motivo: comMotivo ? r.motivo : null,
    motivoDescricao: comMotivo && r.motivo ? descreverMotivo(r.motivo) : null,
    favorecidoId: r.favorecidoId,
    favorecido: r.favorecido,
    cpfCnpj: r.cpfCnpj,
    banco: r.banco,
    agencia: r.agencia,
    conta: r.conta,
    repagamento:
      r.repagamentoData && r.repagamentoNsa != null
        ? { data: r.repagamentoData, nsa: r.repagamentoNsa, valor: Number(r.repagamentoValor), pago: r.repagamentoStatus === 3 || r.repagamentoStatus === 5 }
        : null,
  };
}

function resumir(pagamentos: PagamentoConciliacaoDto[]): ConciliacaoExtrato['resumo'] {
  const resumo = {} as ConciliacaoExtrato['resumo'];
  for (const s of ['pago', 'devolvido', 'devolvido_repago', 'rejeitado', 'em_aberto'] as SituacaoPagamento[]) resumo[s] = { qtd: 0, valor: 0 };
  for (const p of pagamentos) {
    resumo[p.situacao].qtd++;
    resumo[p.situacao].valor = arred(resumo[p.situacao].valor + p.valor);
  }
  return resumo;
}

/**
 * Conciliação de um lançamento do extrato com os pagamentos (ADR 0024): calcula na hora, a partir do dia e da conta
 * do lançamento, sem gravar nada.
 */
@Injectable()
export class ExtratoConciliacaoService {
  constructor(private readonly repository: ExtratoConciliacaoRepository) {}

  async conciliar(id: number): Promise<ConciliacaoExtrato> {
    if (!Number.isInteger(id) || id <= 0) {
      throw new HttpException({ error: 'Lançamento inválido.' }, HttpStatus.UNPROCESSABLE_ENTITY);
    }
    const lancamento = await this.repository.findLancamento(id);
    if (!lancamento) {
      throw new HttpException({ error: 'Lançamento não encontrado.' }, HttpStatus.NOT_FOUND);
    }
    const tipo = tipoConciliacao(lancamento.tipo, lancamento.descricao);
    if (!tipo) {
      throw new HttpException({ error: 'Só saídas de pagamento e devoluções de TED podem ser conciliadas.' }, HttpStatus.UNPROCESSABLE_ENTITY);
    }
    if (lancamento.conta === 'outras') {
      throw new HttpException({ error: 'A conta deste lançamento não é de pagamentos (bilhetagem, CETT ou rotativo).' }, HttpStatus.UNPROCESSABLE_ENTITY);
    }
    const pagadorId = PAGADOR_ID_POR_CONTA[lancamento.conta];
    const todosDoDia = await this.repository.findLancamentosDoDia(lancamento.conta, lancamento.data);
    const doDia = todosDoDia.filter((l) => tipoConciliacao(l.tipo, l.descricao) === tipo);
    const debitosAutorizados = todosDoDia.filter((l) => l.tipo === 'D' && /^(DEBITO AUTORIZADO|DEB\.AUTOR\.)/.test(String(l.descricao ?? '').trim().toUpperCase())).map((l) => l.valor);
    const linhas = doDia.some((l) => l.id === lancamento.id) ? doDia : [...doDia, lancamento];
    const base = {
      lancamento: {
        id: lancamento.id,
        conta: lancamento.conta,
        data: lancamento.data,
        tipo: lancamento.tipo,
        descricao: lancamento.descricao,
        valor: Number(lancamento.valor),
      },
      tipoConciliacao: tipo,
    };
    return tipo === 'saida'
      ? this.conciliarSaida(base, linhas, pagadorId, debitosAutorizados)
      : this.conciliarDevolucao(base, linhas, pagadorId);
  }

  private async conciliarSaida(
    base: Pick<ConciliacaoExtrato, 'lancamento' | 'tipoConciliacao'>,
    linhas: LancamentoConciliacao[],
    pagadorId: number,
    debitosAutorizados: string[],
  ): Promise<ConciliacaoExtrato> {
    const { lancamento } = base;
    const rows = await this.repository.findPagamentos(pagadorId, lancamento.data, lancamento.data);
    const blocos = montarBlocos(rows.map(paraConciliacao));
    const resultado = conciliarSaidasDoDia(linhas, blocos, debitosAutorizados).get(lancamento.id);
    if (!resultado) throw new Error(`conciliação sem resultado para o lançamento ${lancamento.id}`);

    const porChave = new Map<string, BlocoSaida>(blocos.map((b) => [b.chave, b]));
    const dataGeracao = new Map(rows.map((r) => [r.headerArquivoId, r.dataGeracao]));
    const remessa = (chave: string, semRejeitados: boolean, valorIntersul: number): RemessaConciliacao => {
      const b = porChave.get(chave) as BlocoSaida;
      return {
        chave,
        headerArquivoId: b.headerArquivoId,
        nsa: b.nsa,
        dataGeracao: dataGeracao.get(b.headerArquivoId) ?? null,
        grupo: b.grupo,
        qtd: b.qtd,
        valor: b.bruto / 100,
        valorConsiderado: (b.bruto - (semRejeitados ? b.rejeitados : 0) - Math.round(valorIntersul * 100)) / 100,
        semRejeitados,
        semIntersul: valorIntersul > 0,
      };
    };
    const remessas = resultado.blocos.length
      ? resultado.blocos.map((b) => remessa(b.chave, b.semRejeitados, b.valorIntersul))
      : resultado.candidatos.map((c) => remessa(c, false, 0));
    const escolhidos = new Set(resultado.blocos.map((b) => b.chave));
    const pagamentos = rows.filter((r) => escolhidos.has(chaveBloco(r.headerArquivoId, grupoDaForma(r.formaLancamento)))).map(paraDto);
    const resumo = resumir(pagamentos);

    let observacao: string;
    if (resultado.situacao === 'sem_correspondencia') {
      observacao = remessas.length
        ? 'Nenhuma combinação das remessas do dia corresponde a este lançamento. Abaixo, as remessas do dia que não foram casadas com outras saídas.'
        : 'Não há remessa com vencimento neste dia para esta conta.';
    } else {
      const partes = [
        resultado.situacao === 'conciliado'
          ? `O valor debitado pelo banco é a soma ${remessas.length > 1 ? 'das remessas' : 'da remessa'} abaixo.`
          : `Nenhuma combinação de remessas fecha exatamente; esta é a mais próxima (diferença de ${brl(resultado.diferenca)}). O banco pode ter movido pagamentos entre TED e crédito em conta.`,
      ];
      if (resultado.valorIntersulDebitoAutorizado) {
        partes.push(`A parte da Intersul (${brl(resultado.valorIntersulDebitoAutorizado)}) não entra nesta linha: o banco debita à parte, como DEBITO AUTORIZADO.`);
      }
      if (remessas.some((r) => r.semRejeitados)) {
        partes.push(`Os pagamentos rejeitados (${resumo.rejeitado.qtd}) não foram debitados.`);
      }
      const devolvidos = resumo.devolvido.qtd + resumo.devolvido_repago.qtd;
      if (devolvidos) {
        partes.push(`Inclui ${devolvidos} pagamento(s) devolvido(s) depois pelo banco (${brl(arred(resumo.devolvido.valor + resumo.devolvido_repago.valor))}), que voltam como DEVOLUCAO DE TED.`);
      }
      observacao = partes.join(' ');
    }
    return {
      ...base,
      situacao: resultado.situacao,
      valorPagamentos: resultado.valorPagamentos,
      diferenca: resultado.diferenca,
      valorIntersulDebitoAutorizado: resultado.valorIntersulDebitoAutorizado,
      remessas,
      pagamentos,
      resumo,
      observacao,
    };
  }

  private async conciliarDevolucao(
    base: Pick<ConciliacaoExtrato, 'lancamento' | 'tipoConciliacao'>,
    linhas: LancamentoConciliacao[],
    pagadorId: number,
  ): Promise<ConciliacaoExtrato> {
    const { lancamento } = base;
    const rows = await this.repository.findPagamentos(pagadorId, somarDias(lancamento.data, -JANELA_DEVOLUCAO_DIAS), lancamento.data, true);
    const resultado = conciliarDevolucoesDoDia(
      lancamento.data,
      linhas,
      rows.map((r) => ({ detalheAId: r.detalheAId, valor: r.valor, data: r.data })),
    ).get(lancamento.id);
    if (!resultado) throw new Error(`conciliação sem resultado para o lançamento ${lancamento.id}`);
    const ids = new Set(resultado.detalheAIds);
    const pagamentos = rows.filter((r) => ids.has(r.detalheAId)).map(paraDto);
    const valorPagamentos = pagamentos[0]?.valor ?? 0;
    const observacoes: Record<SituacaoConciliacao, string> = {
      conciliado: 'Pagamento devolvido pelo banco no mesmo dia do débito.',
      ambiguo: `Há ${pagamentos.length} pagamentos devolvidos de mesmo valor neste dia e o banco não informa qual é qual: a devolução é de um deles.`,
      aproximado: pagamentos.length
        ? `Não há pagamento devolvido de mesmo valor neste dia; ${pagamentos.length > 1 ? 'os mais próximos são' : 'o mais próximo é'} de ${dataBr(pagamentos[0].data)}.`
        : '',
      sem_correspondencia: `Nenhum pagamento devolvido de mesmo valor nos ${JANELA_DEVOLUCAO_DIAS} dias anteriores.`,
    };
    return {
      ...base,
      situacao: resultado.situacao,
      valorPagamentos,
      diferenca: arred(lancamento.valor - valorPagamentos),
      valorIntersulDebitoAutorizado: 0,
      remessas: [],
      pagamentos,
      resumo: resumir(pagamentos),
      observacao: observacoes[resultado.situacao],
    };
  }
}
