import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';

export type SituacaoIndevido = 'devendo' | 'quitado';

export interface FiltroPagamentosIndevidos {
  /** Parte do nome ou do CPF/CNPJ (só dígitos) do guardador. */
  busca?: string;
  situacao?: SituacaoIndevido;
  page?: number;
  pageSize?: number;
}

export interface LinhaPagamentoIndevido {
  id: number;
  userId: number | null;
  guardador: string;
  cpfCnpj: string | null;
  /** Data da última movimentação do débito (último desconto ou lançamento do indevido). */
  dataReferencia: string | null;
  valorPago: string;
  valorPagar: string;
  /** O que foi pago a mais: valorPago - valorPagar. */
  valorIndevido: string;
  /** Quanto do indevido já foi descontado: valorIndevido - saldoDevedor. */
  valorDebitado: string;
  /** O que o guardador ainda deve. */
  saldoDevedor: string;
  situacao: SituacaoIndevido;
  /** Dias (AAAA-MM-DD) das ordens do guardador que foram pagas em duplicidade. */
  ordensDuplicadas?: string[];
}

export interface TotaisPagamentosIndevidos {
  quantidade: number;
  devendo: number;
  valorIndevido: string;
  valorDebitado: string;
  saldoDevedor: string;
}

/** Pagamento em que o guardador recebeu menos que o devido (abatimento do indevido): devido, pago e diferença. */
export interface LancamentoIndevido {
  /** Data do pagamento (AAAA-MM-DD). */
  data: string;
  valorDevido: string;
  valorPago: string;
  /** valorPago - valorDevido (negativa quando houve abatimento). */
  diferenca: string;
  statusRemessa: number;
}

export interface IndevidoDoGuardador {
  totais: TotaisPagamentosIndevidos;
  lancamentos: LancamentoIndevido[];
  /** Datas (AAAA-MM-DD) dos pagamentos em duplicidade: da segunda vez em diante que a mesma ordem foi paga. */
  datasDuplicidade: string[];
  /** Qual ordem foi paga em duplicidade: a ordem (dia e valor), a primeira vez que foi paga e as vezes seguintes (AAAA-MM-DD). */
  duplicidades: DuplicidadeOrdem[];
}

/** Uma ordem do guardador (dia e valor) com as datas em que foi paga (AAAA-MM-DD). */
export interface OrdemComPagamentos {
  dia: string;
  valor: string;
  pagamentos: string[];
}

export interface DuplicidadeOrdem {
  /** Dia da ordem (AAAA-MM-DD). */
  dataOrdem: string;
  valor: string;
  /** Data do pagamento devido (a primeira vez que a ordem foi paga). */
  pagoEm: string;
  /** Datas dos pagamentos repetidos, em ordem. */
  repetidoEm: string[];
}

/**
 * Situação de um pagamento com abatimento: `pago`; `quitado` (o desconto zerou o valor, nada a enviar, e o banco recusa o
 * lançamento zerado); `aguardando` o retorno do banco; `rejeitado` (com valor a receber); `aPagar` (ainda não enviado).
 */
export type SituacaoAbatimento = 'pago' | 'quitado' | 'aguardando' | 'rejeitado' | 'aPagar';

export interface PagamentoComAbatimento {
  detalheAId: number;
  userId: number;
  guardador: string;
  cpfCnpj: string | null;
  /** Data do pagamento (AAAA-MM-DD). */
  data: string;
  valorDevido: number;
  valorAbatido: number;
  valorPago: number;
  situacao: SituacaoAbatimento;
}

export interface ResumoAbatimentos {
  /** Somam só os abatimentos efetivados (`pago` e `quitado`). */
  totais: { quantidade: number; guardadores: number; valorDevido: number; valorAbatido: number; valorPago: number };
  /** Todos os pagamentos do período com abatimento, em qualquer situação. */
  itens: PagamentoComAbatimento[];
}

export function situacaoDoAbatimento(statusRemessa: number | null, valorPago: number): SituacaoAbatimento {
  const status = Number(statusRemessa);
  if (status === 3 || status === 5) return 'pago';
  if (status === 4) return valorPago === 0 ? 'quitado' : 'rejeitado';
  if (status === 1 || status === 2) return 'aguardando';
  return 'aPagar';
}

/** Um pagamento (Detalhe A) do guardador, como sai da consulta do extrato. */
export interface LinhaPagamentoGuardador {
  detalheAId: number;
  data: string;
  /** true quando o banco não informou a data de efetivação e `data` é o vencimento. */
  dataPrevista: boolean;
  valorLancamento: string | null;
  valorRealEfetivado: string | null;
  valorDevido: string | null;
  statusRemessa: number;
  nsa: number | null;
  pagador: string | null;
}

export interface MovimentoExtratoGuardador {
  detalheAId: number;
  data: string;
  dataPrevista: boolean;
  tipo: 'credito' | 'debito';
  descricao: string;
  /** Sempre positivo; o tipo diz se soma ou subtrai. */
  valor: number;
  saldoAcumulado: number;
  remessaNsa: number | null;
  pagador: string | null;
}

export interface TotaisExtratoGuardador {
  quantidadeCreditos: number;
  quantidadeDebitos: number;
  /** O que era devido ao guardador nos pagamentos do período (créditos). */
  totalCreditado: number;
  /** O que foi descontado por pagamento indevido. */
  totalDebitado: number;
  /** O que de fato foi pago: créditos - débitos. */
  totalLiquido: number;
}

export interface ExtratoGuardador {
  userId: number;
  dataInicio: string;
  dataFim: string;
  /** Situação atual do indevido do guardador (não depende do período). */
  indevido: { valorIndevido: string; valorDebitado: string; saldoDevedor: string };
  totais: TotaisExtratoGuardador;
  movimentos: MovimentoExtratoGuardador[];
}

const LIMITE_EXPORTACAO = 5000;
/** Guardadores são os usuários cujo permitCode tem no máximo este tamanho. */
export const PERMIT_CODE_MAX_GUARDADOR = 4;

/**
 * Pagamentos indevidos dos guardadores (tabela `pagamento_indevido`): o que foi pago a mais, quanto já foi
 * debitado e quanto o guardador ainda deve. Só entram guardadores (permitCode com até 4 caracteres). O guardador é identificado pelo nome (a tabela não guarda o usuário).
 */
@Injectable()
export class PagamentosIndevidosGuardadoresService {
  constructor(private readonly dataSource: DataSource) {}

  private cte() {
    return `
      base AS (
        SELECT pi.id, u.id AS user_id, pi."nomeFavorecido" AS guardador, u."cpfCnpj" AS cpf_cnpj,
               pi."dataReferencia", pi."valorPago", COALESCE(pi."valorPagar", 0) AS valor_pagar,
               GREATEST(COALESCE(pi."valorPago", 0) - COALESCE(pi."valorPagar", 0), 0) AS indevido,
               COALESCE(pi."saldoDevedor", 0) AS saldo
          FROM pagamento_indevido pi
          LEFT JOIN LATERAL (
            SELECT id, "cpfCnpj", "permitCode" FROM "user"
             WHERE upper(trim("fullName")) = upper(trim(pi."nomeFavorecido"))
             ORDER BY id LIMIT 1
          ) u ON true
         -- guardador = usuário com permitCode de até 4 caracteres (os demais permissionários têm código maior)
         WHERE length(u."permitCode") <= ${PERMIT_CODE_MAX_GUARDADOR}
      ),
      calculado AS (
        SELECT *, GREATEST(indevido - saldo, 0) AS debitado,
               CASE WHEN saldo > 0 THEN 'devendo' ELSE 'quitado' END AS situacao
          FROM base
      )`;
  }

  private where(filtro: FiltroPagamentosIndevidos, params: unknown[]) {
    const condicoes: string[] = [];
    const busca = filtro.busca?.trim();
    if (busca) {
      params.push(`%${busca}%`);
      const nome = `$${params.length}`;
      const digitos = busca.replace(/\D/g, '');
      if (digitos.length >= 3) {
        params.push(`%${digitos}%`);
        condicoes.push(`(guardador ILIKE ${nome} OR regexp_replace(COALESCE(cpf_cnpj, ''), '\\D', '', 'g') LIKE $${params.length})`);
      } else {
        condicoes.push(`guardador ILIKE ${nome}`);
      }
    }
    if (filtro.situacao === 'devendo' || filtro.situacao === 'quitado') {
      params.push(filtro.situacao);
      condicoes.push(`situacao = $${params.length}`);
    }
    return condicoes.length ? `WHERE ${condicoes.join(' AND ')}` : '';
  }

  private colunas() {
    return `id, user_id AS "userId", guardador, cpf_cnpj AS "cpfCnpj", to_char("dataReferencia", 'YYYY-MM-DD') AS "dataReferencia",
            "valorPago"::numeric(18,2)::text AS "valorPago", valor_pagar::numeric(18,2)::text AS "valorPagar",
            indevido::numeric(18,2)::text AS "valorIndevido", debitado::numeric(18,2)::text AS "valorDebitado",
            saldo::numeric(18,2)::text AS "saldoDevedor", situacao`;
  }

  async listar(filtro: FiltroPagamentosIndevidos): Promise<{ total: number; page: number; pageSize: number; totais: TotaisPagamentosIndevidos; itens: LinhaPagamentoIndevido[] }> {
    const page = Math.max(1, Math.floor(Number(filtro.page)) || 1);
    const pageSize = Math.min(200, Math.max(1, Math.floor(Number(filtro.pageSize)) || 50));
    const params: unknown[] = [];
    const where = this.where(filtro, params);

    // Os quadros são fixos: somam todos os registros, sem busca nem situação (o filtro vale só para a lista e o total dela).
    const [totais] = await this.dataSource.query(
      `WITH ${this.cte()}
       SELECT count(*)::int AS quantidade, count(*) FILTER (WHERE situacao = 'devendo')::int AS devendo,
              COALESCE(sum(indevido), 0)::numeric(18,2)::text AS "valorIndevido",
              COALESCE(sum(debitado), 0)::numeric(18,2)::text AS "valorDebitado",
              COALESCE(sum(saldo), 0)::numeric(18,2)::text AS "saldoDevedor"
         FROM calculado`,
    );
    const [{ total }] = await this.dataSource.query(
      `WITH ${this.cte()} SELECT count(*)::int AS total FROM calculado ${where}`,
      params,
    );
    const itens = await this.dataSource.query(
      `WITH ${this.cte()}
       SELECT ${this.colunas()} FROM calculado ${where}
       ORDER BY guardador, "dataReferencia" DESC NULLS LAST, id DESC
       LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      params,
    );
    const ordensPorUsuario = await this.ordensComPagamentos([...new Set<number>(itens.map((i: LinhaPagamentoIndevido) => i.userId).filter((id: number | null): id is number => id != null))]);
    for (const item of itens as LinhaPagamentoIndevido[]) {
      item.ordensDuplicadas = PagamentosIndevidosGuardadoresService.diasDasOrdensDuplicadas(ordensPorUsuario.get(item.userId as number) ?? []);
    }
    return { total, page, pageSize, totais, itens };
  }

  /**
   * Indevido de UM guardador (para a tela do guardador): as linhas dele e os totais. O quadro só aparece quando
   * `totais.saldoDevedor` é maior que zero, mas os lançamentos (pagamentos abatidos) saem enquanto houver indevido, mesmo quitado.
   * Guardador desconhecido ou sem linhas devolve totais zerados e lista vazia.
   */
  async porUsuario(userId: number): Promise<IndevidoDoGuardador> {
    const params = [userId];
    const [totais] = await this.dataSource.query(
      `WITH ${this.cte()}
       SELECT count(*)::int AS quantidade, count(*) FILTER (WHERE situacao = 'devendo')::int AS devendo,
              COALESCE(sum(indevido), 0)::numeric(18,2)::text AS "valorIndevido",
              COALESCE(sum(debitado), 0)::numeric(18,2)::text AS "valorDebitado",
              COALESCE(sum(saldo), 0)::numeric(18,2)::text AS "saldoDevedor"
         FROM calculado WHERE user_id = $1`,
      params,
    );
    // Sem pagamento indevido não há abatimento a mostrar: poupa as consultas abaixo. Com o débito quitado os lançamentos continuam
    // saindo, porque a tela marca como "Abatimento por duplicidade" os pagamentos que foram abatidos.
    if (!(Number(totais?.quantidade) > 0)) {
      return { totais, lancamentos: [], datasDuplicidade: [], duplicidades: [] };
    }

    // Pagamentos em que o guardador recebeu menos que o devido. O pagamento pode estar no agrupamento da ordem ou no PAI dele
    // (pendência), por isso o devido soma as ordens do guardador de qualquer um dos dois.
    const lancamentos: LancamentoIndevido[] = await this.dataSource.query(
      `WITH meus AS (
         SELECT g."ordemPagamentoAgrupadoId" AS agr, a."ordemPagamentoAgrupadoId" AS pai, g."valorRepasseGuardador" AS valor
           FROM ordem_pagamento_guardador g
           JOIN ordem_pagamento_agrupado a ON a.id = g."ordemPagamentoAgrupadoId"
          WHERE g."userId" = $1
       ),
       alvo AS (SELECT agr AS id FROM meus UNION SELECT pai FROM meus WHERE pai IS NOT NULL)
       SELECT to_char(da."dataVencimento", 'YYYY-MM-DD') AS data,
              d.devido::numeric(18,2)::text AS "valorDevido",
              da."valorLancamento"::numeric(18,2)::text AS "valorPago",
              (da."valorLancamento" - d.devido)::numeric(18,2)::text AS diferenca,
              oph."statusRemessa" AS "statusRemessa"
         FROM alvo
         JOIN ordem_pagamento_agrupado_historico oph ON oph."ordemPagamentoAgrupadoId" = alvo.id
         JOIN detalhe_a da ON da."ordemPagamentoAgrupadoHistoricoId" = oph.id
        CROSS JOIN LATERAL (SELECT COALESCE(sum(m.valor), 0) AS devido FROM meus m WHERE m.agr = alvo.id OR m.pai = alvo.id) d
        WHERE da."valorLancamento" < d.devido
        ORDER BY da."dataVencimento" DESC, da.id DESC`,
      params,
    );

    const ordens = (await this.ordensComPagamentos([userId])).get(userId) ?? [];

    return {
      totais,
      lancamentos,
      datasDuplicidade: PagamentosIndevidosGuardadoresService.datasDeDuplicidade(ordens),
      duplicidades: PagamentosIndevidosGuardadoresService.duplicidadesDeOrdens(ordens),
    };
  }

  /**
   * Quais ordens foram pagas em duplicidade. Ordens do mesmo dia e valor são a mesma ordem; junta TODAS as datas em que ela foi
   * paga (de qualquer ordem do grupo, sem repetir). A primeira é o pagamento devido; as seguintes são a duplicidade.
   * Uma ordem que entrou em dois pagamentos (ex.: 23/09 e depois de novo no cumulativo de 01/10) também conta.
   */
  static duplicidadesDeOrdens(ordens: OrdemComPagamentos[]): DuplicidadeOrdem[] {
    const porOrdem = new Map<string, { dataOrdem: string; valor: string; datas: Set<string> }>();
    for (const o of ordens) {
      if (!o.pagamentos?.length) continue;
      const chave = `${o.dia}|${o.valor}`;
      const atual = porOrdem.get(chave) ?? { dataOrdem: o.dia, valor: o.valor, datas: new Set<string>() };
      o.pagamentos.forEach((d) => atual.datas.add(d));
      porOrdem.set(chave, atual);
    }
    const resultado: DuplicidadeOrdem[] = [];
    for (const { dataOrdem, valor, datas } of porOrdem.values()) {
      if (datas.size < 2) continue;
      const [pagoEm, ...repetidoEm] = [...datas].sort();
      resultado.push({ dataOrdem, valor, pagoEm, repetidoEm });
    }
    return resultado.sort((x, y) => x.dataOrdem.localeCompare(y.dataOrdem) || x.valor.localeCompare(y.valor));
  }

  /** Datas (sem repetir e em ordem) dos pagamentos em duplicidade, de todas as ordens duplicadas. */
  static datasDeDuplicidade(ordens: OrdemComPagamentos[]): string[] {
    const repetidas = new Set<string>();
    for (const d of PagamentosIndevidosGuardadoresService.duplicidadesDeOrdens(ordens)) d.repetidoEm.forEach((x) => repetidas.add(x));
    return [...repetidas].sort();
  }

  /**
   * Cada ordem dos guardadores com TODAS as datas em que foi paga (agrupamento da ordem ou do pai, pago/efetivado), por usuário.
   * Status 5 com ocorrência 02 (crédito cancelado) é a ordem que só virou "paga" quando a pendência do pai foi quitada: o banco
   * não pagou aquele lançamento, então não conta como pagamento (nem como duplicidade).
   */
  private async ordensComPagamentos(userIds: number[]): Promise<Map<number, OrdemComPagamentos[]>> {
    const porUsuario = new Map<number, OrdemComPagamentos[]>();
    if (userIds.length === 0) return porUsuario;
    const linhas: Array<OrdemComPagamentos & { userId: number }> = await this.dataSource.query(
      `SELECT g."userId" AS "userId", to_char(g."dataOrdem", 'YYYY-MM-DD') AS dia, g."valorRepasseGuardador"::numeric(18,2)::text AS valor,
              ARRAY(SELECT DISTINCT to_char(da."dataVencimento", 'YYYY-MM-DD')
                      FROM ordem_pagamento_agrupado_historico h
                      JOIN detalhe_a da ON da."ordemPagamentoAgrupadoHistoricoId" = h.id
                     WHERE h."statusRemessa" IN (3, 5)
                       AND NOT (h."statusRemessa" = 5 AND h."motivoStatusRemessa" IS NOT NULL AND h."motivoStatusRemessa" NOT IN ('00', 'AM', 'BD'))
                       AND h."ordemPagamentoAgrupadoId" IN (g."ordemPagamentoAgrupadoId", a."ordemPagamentoAgrupadoId")) AS pagamentos
         FROM ordem_pagamento_guardador g
         JOIN ordem_pagamento_agrupado a ON a.id = g."ordemPagamentoAgrupadoId"
        WHERE g."userId" = ANY($1::int[])`,
      [userIds],
    );
    for (const { userId, ...ordem } of linhas) {
      const lista = porUsuario.get(userId) ?? [];
      lista.push(ordem);
      porUsuario.set(userId, lista);
    }
    return porUsuario;
  }

  /** Dias das ordens pagas em duplicidade (sem repetir, em ordem). */
  static diasDasOrdensDuplicadas(ordens: OrdemComPagamentos[]): string[] {
    return [...new Set(PagamentosIndevidosGuardadoresService.duplicidadesDeOrdens(ordens).map((d) => d.dataOrdem))].sort();
  }

  /**
   * Pagamentos de todos os guardadores com abatimento do indevido, com vencimento no período. Mesma regra de `porUsuario`:
   * o lançamento saiu menor que o devido pelas ordens do guardador no agrupamento (ou no pai dele, nas pendências).
   */
  async abatimentos(periodo: { dataInicio: string; dataFim: string }): Promise<ResumoAbatimentos> {
    const linhas = await this.dataSource.query(
      `WITH ${this.cte()},
       devedores AS (SELECT DISTINCT user_id FROM calculado),
       meus AS (
         SELECT g."userId" AS uid, g."ordemPagamentoAgrupadoId" AS agr, a."ordemPagamentoAgrupadoId" AS pai, g."valorRepasseGuardador" AS valor
           FROM ordem_pagamento_guardador g
           JOIN ordem_pagamento_agrupado a ON a.id = g."ordemPagamentoAgrupadoId"
          WHERE g."userId" IN (SELECT user_id FROM devedores)
       ),
       devido AS (
         SELECT uid, id, SUM(valor) AS valor
           FROM (SELECT uid, agr AS id, valor FROM meus
                 UNION ALL
                 SELECT uid, pai, valor FROM meus WHERE pai IS NOT NULL AND pai <> agr) x
          GROUP BY uid, id
       )
       SELECT da.id AS "detalheAId", u.id AS "userId", u."fullName" AS guardador, u."cpfCnpj" AS "cpfCnpj",
              to_char(da."dataVencimento", 'YYYY-MM-DD') AS data,
              d.valor::numeric(18,2)::text AS "valorDevido",
              da."valorLancamento"::numeric(18,2)::text AS "valorPago",
              (d.valor - da."valorLancamento")::numeric(18,2)::text AS "valorAbatido",
              oph."statusRemessa" AS "statusRemessa"
         FROM devido d
         JOIN ordem_pagamento_agrupado_historico oph ON oph."ordemPagamentoAgrupadoId" = d.id
         JOIN detalhe_a da ON da."ordemPagamentoAgrupadoHistoricoId" = oph.id
         JOIN "user" u ON u.id = d.uid
        WHERE da."valorLancamento" < d.valor
          AND da."dataVencimento" >= $1::date AND da."dataVencimento" < $2::date + 1
        ORDER BY da."dataVencimento" DESC, u."fullName", da.id DESC`,
      [periodo.dataInicio, periodo.dataFim],
    );

    const itens: PagamentoComAbatimento[] = linhas.map((l: Record<string, any>) => ({
      detalheAId: l.detalheAId,
      userId: l.userId,
      guardador: l.guardador,
      cpfCnpj: l.cpfCnpj,
      data: l.data,
      valorDevido: Number(l.valorDevido),
      valorAbatido: Number(l.valorAbatido),
      valorPago: Number(l.valorPago),
      situacao: situacaoDoAbatimento(l.statusRemessa, Number(l.valorPago)),
    }));

    const efetivados = itens.filter((i) => i.situacao === 'pago' || i.situacao === 'quitado');
    // Soma em centavos para não acumular erro de ponto flutuante.
    const somar = (campo: 'valorDevido' | 'valorAbatido' | 'valorPago') =>
      efetivados.reduce((total, i) => total + Math.round(i[campo] * 100), 0) / 100;

    return {
      totais: {
        quantidade: efetivados.length,
        guardadores: new Set(efetivados.map((i) => i.userId)).size,
        valorDevido: somar('valorDevido'),
        valorAbatido: somar('valorAbatido'),
        valorPago: somar('valorPago'),
      },
      itens,
    };
  }

  /**
   * Extrato do guardador: tudo que foi pago a ele no período (pagamentos efetivados) e o que foi debitado por pagamento indevido.
   * Quando o lançamento saiu menor que o devido (abatimento), o extrato mostra o crédito pelo valor devido e, logo depois, o débito
   * do abatimento; o saldo acumulado termina no valor que realmente foi pago.
   */
  async extrato(userId: number, dataInicio: string, dataFim: string): Promise<ExtratoGuardador> {
    const [indevido] = await this.dataSource.query(
      `WITH ${this.cte()}
       SELECT count(*)::int AS quantidade,
              COALESCE(sum(indevido), 0)::numeric(18,2)::text AS "valorIndevido",
              COALESCE(sum(debitado), 0)::numeric(18,2)::text AS "valorDebitado",
              COALESCE(sum(saldo), 0)::numeric(18,2)::text AS "saldoDevedor"
         FROM calculado WHERE user_id = $1`,
      [userId],
    );
    const temIndevido = Number(indevido?.quantidade) > 0;

    // O devido soma as ordens do guardador no agrupamento do pagamento ou no PAI dele (pendência), como em `porUsuario`.
    const linhas: LinhaPagamentoGuardador[] = await this.dataSource.query(
      `WITH meus AS (
         SELECT g."ordemPagamentoAgrupadoId" AS agr, a."ordemPagamentoAgrupadoId" AS pai, g."valorRepasseGuardador" AS valor
           FROM ordem_pagamento_guardador g
           JOIN ordem_pagamento_agrupado a ON a.id = g."ordemPagamentoAgrupadoId"
          WHERE g."userId" = $1
       ),
       alvo AS (SELECT agr AS id FROM meus UNION SELECT pai FROM meus WHERE pai IS NOT NULL)
       SELECT da.id AS "detalheAId",
              to_char(COALESCE(da."dataEfetivacao", da."dataVencimento"), 'YYYY-MM-DD') AS data,
              da."dataEfetivacao" IS NULL AS "dataPrevista",
              da."valorLancamento"::numeric(18,2)::text AS "valorLancamento",
              da."valorRealEfetivado"::numeric(18,2)::text AS "valorRealEfetivado",
              d.devido::numeric(18,2)::text AS "valorDevido",
              h."statusRemessa" AS "statusRemessa",
              ha.nsa AS nsa,
              p."nomeEmpresa" AS pagador
         FROM alvo
         JOIN ordem_pagamento_agrupado_historico h ON h."ordemPagamentoAgrupadoId" = alvo.id
         JOIN detalhe_a da ON da."ordemPagamentoAgrupadoHistoricoId" = h.id
         LEFT JOIN header_lote hl ON hl.id = da."headerLoteId"
         LEFT JOIN header_arquivo ha ON ha.id = hl."headerArquivoId"
         LEFT JOIN pagador p ON p.id = hl."pagadorId"
        CROSS JOIN LATERAL (SELECT COALESCE(sum(m.valor), 0) AS devido FROM meus m WHERE m.agr = alvo.id OR m.pai = alvo.id) d
        WHERE (h."statusRemessa" IN (3, 5) OR (h."statusRemessa" = 4 AND da."valorLancamento" = 0 AND d.devido > 0))
          AND COALESCE(da."dataEfetivacao", da."dataVencimento") >= $2::date
          AND COALESCE(da."dataEfetivacao", da."dataVencimento") < $3::date + 1
        ORDER BY COALESCE(da."dataEfetivacao", da."dataVencimento"), da.id`,
      [userId, dataInicio, dataFim],
    );

    return {
      userId,
      dataInicio,
      dataFim,
      indevido: { valorIndevido: indevido?.valorIndevido ?? '0.00', valorDebitado: indevido?.valorDebitado ?? '0.00', saldoDevedor: indevido?.saldoDevedor ?? '0.00' },
      ...PagamentosIndevidosGuardadoresService.montarExtrato(linhas, temIndevido),
    };
  }

  /**
   * Evolução mês a mês das ordens do guardador (pelo mês da ordem): o que já foi pago e o que está a pagar. Uma ordem é paga quando
   * o agrupamento dela, ou o PAI dele (pendência), tem o último histórico Pago ou Pendência paga (3 ou 5). Mesmas regras da evolução
   * do permissionário. Meses sem ordem saem zerados, do mais antigo ao mais novo.
   */
  async evolucaoMensal(userId: number, meses: number) {
    const quantidade = Math.min(36, Math.max(1, Math.floor(Number(meses)) || 12));
    const linhas: Array<{ mes: string; pago: number; aPagar: number; ordens: number }> = await this.dataSource.query(
      `WITH meses AS (
         SELECT generate_series(date_trunc('month', CURRENT_DATE) - (($2::int - 1) * INTERVAL '1 month'),
                                date_trunc('month', CURRENT_DATE), INTERVAL '1 month')::date AS mes
       ),
       itens AS (
         SELECT g."dataOrdem" AS data, g."valorRepasseGuardador" AS valor, g."ordemPagamentoAgrupadoId" AS agr
           FROM ordem_pagamento_guardador g WHERE g."userId" = $1
       ),
       agrupados AS (
         SELECT a.id AS id, a."ordemPagamentoAgrupadoId" AS pai FROM ordem_pagamento_agrupado a
          WHERE a.id IN (SELECT agr FROM itens WHERE agr IS NOT NULL)
       ),
       ultimo AS (
         SELECT DISTINCT ON (h."ordemPagamentoAgrupadoId") h."ordemPagamentoAgrupadoId" AS id, h."statusRemessa" AS status
           FROM ordem_pagamento_agrupado_historico h
          WHERE h."ordemPagamentoAgrupadoId" IN (SELECT id FROM agrupados UNION SELECT pai FROM agrupados WHERE pai IS NOT NULL)
          ORDER BY h."ordemPagamentoAgrupadoId", h.id DESC
       ),
       classificados AS (
         SELECT date_trunc('month', i.data)::date AS mes, COALESCE(i.valor, 0) AS valor,
                (COALESCE(u.status, 0) IN (3, 5) OR COALESCE(up.status, 0) IN (3, 5)) AS pago
           FROM itens i
           LEFT JOIN agrupados a ON a.id = i.agr
           LEFT JOIN ultimo u ON u.id = i.agr
           LEFT JOIN ultimo up ON up.id = a.pai
       )
       SELECT to_char(m.mes, 'YYYY-MM') AS mes,
              COALESCE(ROUND(SUM(c.valor) FILTER (WHERE c.pago), 2), 0)::float AS pago,
              COALESCE(ROUND(SUM(c.valor) FILTER (WHERE NOT c.pago), 2), 0)::float AS "aPagar",
              COUNT(c.mes)::int AS ordens
         FROM meses m LEFT JOIN classificados c ON c.mes = m.mes
        GROUP BY m.mes ORDER BY m.mes`,
      [userId, quantidade],
    );
    const serie = linhas.map((l) => ({ ...l, total: Math.round((Number(l.pago) + Number(l.aPagar)) * 100) / 100 }));
    const soma = (campo: 'pago' | 'aPagar') => serie.reduce((t, l) => t + Math.round(l[campo] * 100), 0) / 100;
    return { userId, meses: quantidade, totalPago: soma('pago'), totalAPagar: soma('aPagar'), serie };
  }

  /** Transforma os pagamentos em créditos e débitos, em ordem cronológica, com o saldo acumulado. Soma em centavos. */
  static montarExtrato(linhas: LinhaPagamentoGuardador[], temIndevido: boolean): { totais: TotaisExtratoGuardador; movimentos: MovimentoExtratoGuardador[] } {
    const centavos = (v: string | number | null | undefined) => Math.round(Number(v ?? 0) * 100);
    const movimentos: MovimentoExtratoGuardador[] = [];
    let saldo = 0;
    let creditos = 0;
    let debitos = 0;

    for (const l of linhas) {
      const status = Number(l.statusRemessa);
      const efetivado = status === 3 || status === 5;
      const real = centavos(l.valorRealEfetivado);
      const pago = efetivado ? (real > 0 ? real : centavos(l.valorLancamento)) : 0;
      // Pagamento não efetivado (status 4) só entra quando o desconto zerou o lançamento: o abatimento é o que faltou para o devido.
      const abatimento = temIndevido ? Math.max(centavos(l.valorDevido) - (efetivado ? pago : centavos(l.valorLancamento)), 0) : 0;
      if (!efetivado && abatimento === 0) continue;

      const base = { detalheAId: l.detalheAId, data: l.data, dataPrevista: Boolean(l.dataPrevista), remessaNsa: l.nsa ?? null, pagador: l.pagador ?? null };
      const credito = pago + abatimento;
      saldo += credito;
      creditos += credito;
      movimentos.push({
        ...base,
        tipo: 'credito',
        descricao: status === 5 ? 'Pagamento (pendência paga)' : status === 4 ? 'Pagamento devido' : 'Pagamento',
        valor: credito / 100,
        saldoAcumulado: saldo / 100,
      });
      if (abatimento > 0) {
        saldo -= abatimento;
        debitos += abatimento;
        movimentos.push({
          ...base,
          tipo: 'debito',
          descricao: efetivado ? 'Desconto por pagamento indevido' : 'Desconto por pagamento indevido (quitou o pagamento)',
          valor: abatimento / 100,
          saldoAcumulado: saldo / 100,
        });
      }
    }

    return {
      totais: {
        quantidadeCreditos: movimentos.filter((m) => m.tipo === 'credito').length,
        quantidadeDebitos: movimentos.filter((m) => m.tipo === 'debito').length,
        totalCreditado: creditos / 100,
        totalDebitado: debitos / 100,
        totalLiquido: (creditos - debitos) / 100,
      },
      movimentos,
    };
  }

  /** Todas as linhas do filtro (até o limite), para a exportação em Excel. */
  async exportar(filtro: FiltroPagamentosIndevidos): Promise<{ limite: number; itens: LinhaPagamentoIndevido[] }> {
    const params: unknown[] = [];
    const where = this.where(filtro, params);
    const itens = await this.dataSource.query(
      `WITH ${this.cte()}
       SELECT ${this.colunas()} FROM calculado ${where}
       ORDER BY guardador, id LIMIT ${LIMITE_EXPORTACAO + 1}`,
      params,
    );
    return { limite: LIMITE_EXPORTACAO, itens };
  }
}
