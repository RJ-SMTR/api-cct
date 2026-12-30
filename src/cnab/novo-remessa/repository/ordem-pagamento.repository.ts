import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { CustomLogger } from 'src/utils/custom-logger';
import { EntityCondition } from 'src/utils/types/entity-condition.type';
import { Nullable } from 'src/utils/types/nullable.type';
import { Between, DataSource, DeepPartial, FindOptionsWhere, ILike, LessThanOrEqual, MoreThanOrEqual, Repository } from 'typeorm';
import { OrdemPagamento } from '../entity/ordem-pagamento.entity';
import { OrdemPagamentoAgrupadoMensalDto } from '../dto/ordem-pagamento-agrupado-mensal.dto';
import { OrdemPagamentoPendenteDto } from '../dto/ordem-pagamento-pendente.dto';
import { OrdemPagamentoPendenteNuncaRemetidasDto } from '../dto/ordem-pagamento-pendente-nunca-remetidas.dto';
import { OrdemPagamentoSemanalDto } from '../dto/ordem-pagamento-semanal.dto';
import { ExtratoBancarioLancamentoDto } from '../dto/extrato-bancario.dto';
import { getStatusRemessaEnumByValue } from '../../enums/novo-remessa/status-remessa.enum';
import { OcorrenciaEnum } from '../../enums/ocorrencia.enum';
import { Pagador } from '../../entity/pagamento/pagador.entity';
import { OrdemPagamentoUnicoDto } from '../dto/ordem-pagamento-unico.dto';
import { OrdemPagamentoAgrupado } from '../entity/ordem-pagamento-agrupado.entity';
import { formatDateISODate } from 'src/utils/date-utils';
import { format, getMonth, getYear, isFriday, isTuesday, max, subDays } from 'date-fns';
import { PagadorDTO } from 'src/cnab/dto/pagamento/pagador.dto';
import { OrdemSyncAuditoria } from 'src/auditoria/ordem-sync-auditoria';

/** Um mês da evolução do favorecido: o que já foi pago e o que está a pagar (mês da ordem, yyyy-MM). */
export interface EvolucaoMensalLinha {
  mes: string;
  pago: number;
  aPagar: number;
  /** Parte de `pago` que é gratuidade (já incluída em `pago`). */
  gratuidadePago: number;
  /** Parte de `aPagar` que é gratuidade (já incluída em `aPagar`). */
  gratuidadeAPagar: number;
  total: number;
  ordens: number;
}

export interface OrdemPagamentoListFilters {
  dataOrdemInicio?: Date;
  dataOrdemFim?: Date;
  nomeConsorcio?: string;
  nomeOperadora?: string;
}

export interface FavorecidoAcimaDoLimite {
  userId: number;
  nomeOperadora: string | null;
  nomeConsorcio: string | null;
  quantidadeOrdens: number;
  valorTotal: number;
  primeiraCaptura: Date;
  ultimaCaptura: Date;
  ordens: OrdemDoFavorecidoNoCiclo[];
}

export interface OrdemDoFavorecidoNoCiclo {
  id: number;
  idOrdemPagamento: string | null;
  /** YYYY-MM-DD */
  dataOrdem: string;
  /** ISO timestamp, UTC */
  dataCaptura: string;
  valor: number;
}

@Injectable()
export class OrdemPagamentoRepository {

  private logger = new CustomLogger(OrdemPagamentoRepository.name, { timestamp: true });

  constructor(
    @InjectRepository(OrdemPagamento)
    private ordemPagamentoRepository: Repository<OrdemPagamento>,
    private readonly dataSource: DataSource
  ) {
    this.sync = new OrdemSyncAuditoria(this.dataSource, this.ordemPagamentoRepository);
  }

  /** Sincronismo de ordens do BigQuery com auditoria (execuções, antes/depois, quarentena, reconciliação). */
  readonly sync: OrdemSyncAuditoria;


  public async save(dto: DeepPartial<OrdemPagamento>): Promise<OrdemPagamento> {
    // Identifica a ordem pelo id do BigQuery (bqId), nunca pelo id local: o id do BigQuery
    // já colidiu com ids locais e a ordem nova era descartada como "já existe".
    const existing = dto.bqId != null ? await this.ordemPagamentoRepository.findOneBy({ bqId: dto.bqId }) : null;
    if (existing) {
      // Ordem já sincronizada não é regravada; só o valorGratuidade é atualizado quando mudou.
      if (dto.valorGratuidade !== undefined) {
        const novo = dto.valorGratuidade === null ? null : Number(dto.valorGratuidade);
        const atual = existing.valorGratuidade === null ? null : Number(existing.valorGratuidade);
        if (novo !== atual) {
          await this.ordemPagamentoRepository.update({ id: existing.id }, { valorGratuidade: novo });
          existing.valorGratuidade = novo;
        }
      }
      return existing;
    }
    const createdOrdem = this.ordemPagamentoRepository.create(dto);
    return this.ordemPagamentoRepository.save(createdOrdem);
  }

  /**
   * Converte ids locais de ordem_pagamento nos ids do BigQuery (bqId), que é o que as
   * tabelas/consultas de transação usam. Ordens sem bqId (reimportadas) ficam de fora.
   */
  public async findBqIdsByIds(ids: number[]): Promise<number[]> {
    if (!ids.length) {
      return [];
    }
    const rows: { bqId: number }[] = await this.dataSource.query(
      `SELECT "bqId" FROM ordem_pagamento WHERE id = ANY($1::int[]) AND "bqId" IS NOT NULL`,
      [ids],
    );
    return rows.map((r) => Number(r.bqId));
  }

  /** Uma ordem do agrupado de gratuidade: ligada a ele ou, no agrupamento pendente, a uma das filhas. */
  public async findOrdemGratuidade(idOrdemPagamentoAg: number): Promise<Nullable<OrdemPagamento>> {
    const direta = await this.findOne({ ordemPagamentoAgrupadoGratuidade: { id: idOrdemPagamentoAg } });
    if (direta) return direta;
    const [daFilha] = await this.ordemPagamentoRepository.query(
      `SELECT op.id FROM ordem_pagamento_agrupado f
         JOIN ordem_pagamento op ON op."ordemPagamentoAgrupadoGratuidadeId" = f.id
        WHERE f."ordemPagamentoAgrupadoId" = $1 LIMIT 1`,
      [idOrdemPagamentoAg],
    );
    return daFilha ? await this.findOne({ id: daFilha.id }) : null;
  }

  public async findOne(fields: EntityCondition<OrdemPagamento>): Promise<Nullable<OrdemPagamento>> {
    return await this.ordemPagamentoRepository.findOne({
      where: fields,
    });
  }

  public async findAll(fields: EntityCondition<OrdemPagamento>): Promise<OrdemPagamento[]> {
    return await this.ordemPagamentoRepository.find({
      where: fields,
    });
  }

  private buildListFiltersWhere(filters?: OrdemPagamentoListFilters): FindOptionsWhere<OrdemPagamento> {
    const where: FindOptionsWhere<OrdemPagamento> = {};

    if (filters?.dataOrdemInicio && filters?.dataOrdemFim) {
      where.dataOrdem = Between(filters.dataOrdemInicio, filters.dataOrdemFim);
    } else if (filters?.dataOrdemInicio) {
      where.dataOrdem = MoreThanOrEqual(filters.dataOrdemInicio);
    } else if (filters?.dataOrdemFim) {
      where.dataOrdem = LessThanOrEqual(filters.dataOrdemFim);
    }

    if (filters?.nomeConsorcio) {
      where.nomeConsorcio = ILike(`%${filters.nomeConsorcio}%`);
    }

    if (filters?.nomeOperadora) {
      where.nomeOperadora = ILike(`%${filters.nomeOperadora}%`);
    }

    return where;
  }

  public async findAllPaginated(
    page: number,
    limit: number,
    filters?: OrdemPagamentoListFilters,
  ): Promise<[OrdemPagamento[], number]> {
    const where = this.buildListFiltersWhere(filters);

    return this.ordemPagamentoRepository.findAndCount({
      where,
      order: { dataOrdem: 'DESC', id: 'DESC' },
      take: limit,
      skip: (page - 1) * limit,
    });
  }

  public async sumValorFiltered(filters?: OrdemPagamentoListFilters): Promise<number> {
    const where = this.buildListFiltersWhere(filters);
    const total = await this.ordemPagamentoRepository.sum('valor', where);
    return Number(total ?? 0);
  }

  public async sumValorGratuidadeFiltered(filters?: OrdemPagamentoListFilters): Promise<number> {
    const where = this.buildListFiltersWhere(filters);
    // a coluna aceita nulo, e o tipo do TypeORM só lista as numéricas.
    const total = await this.ordemPagamentoRepository.sum('valorGratuidade' as 'valor', where);
    return Number(total ?? 0);
  }

  public async findOrdensPagamentoAgrupadasPorMes(userId: number, targetDate: Date): Promise<OrdemPagamentoAgrupadoMensalDto[]> {
    const query = `
WITH
    datas_base AS (
        SELECT
            data::date AS data_referencia,
            extract(dow FROM data) as dia_semana,
            CASE
                WHEN extract(dow FROM data) = 5 THEN (data::date - interval '3 days')::date
                WHEN extract(dow FROM data) = 2 THEN (data::date - interval '4 days')::date
            END AS data_inicial_operacoes,
            (data::date - interval '1 day')::date AS data_final_operacoes
        FROM generate_series(
                DATE_TRUNC('month',$1::DATE),
                DATE_TRUNC('month',$1::DATE) + INTERVAL '1 month' - INTERVAL '1 day',
                '1 day'::INTERVAL
            ) AS data
        WHERE (
            ($1::date <= DATE '2025-08-31' AND extract(dow FROM data) = 5)
            OR
            ($1::date > DATE '2025-08-31' AND extract(dow FROM data) IN (2, 5))
        )
    ),
    capturas_com_referencia AS (
        SELECT
            op."valor",
            op."ordemPagamentoAgrupadoId",
            op."dataCaptura"::date + CASE EXTRACT(dow FROM op."dataCaptura")
                WHEN 0 THEN 2
                WHEN 1 THEN 1
                WHEN 2 THEN 3
                WHEN 3 THEN 2
                WHEN 4 THEN 1
                WHEN 5 THEN 4
                WHEN 6 THEN 3
            END AS data_referencia
        FROM ordem_pagamento op
        WHERE op."userId" = $2
    ),
    capturas_com_exibicao AS (
        SELECT
            c.*,
            -- Choose one display window across months, before selecting the report month.
            MAX(c.data_referencia) OVER (
                PARTITION BY c."ordemPagamentoAgrupadoId"
            ) AS data_exibicao_opa
        FROM capturas_com_referencia c
        WHERE c.data_referencia > DATE '2025-08-31'
            OR EXTRACT(dow FROM c.data_referencia) = 5
    ),
    -- Mesma lógica acima, espelhada pro agrupamento paralelo de Gratuidade (pagador CETT):
    -- soma "valorGratuidade" e navega por "ordemPagamentoAgrupadoGratuidadeId", nunca por
    -- "ordemPagamentoAgrupadoId" (os dois agrupamentos são independentes).
    capturas_com_referencia_gratuidade AS (
        SELECT
            op."valorGratuidade" AS "valor",
            op."ordemPagamentoAgrupadoGratuidadeId" AS "ordemPagamentoAgrupadoId",
            op."dataCaptura"::date + CASE EXTRACT(dow FROM op."dataCaptura")
                WHEN 0 THEN 2
                WHEN 1 THEN 1
                WHEN 2 THEN 3
                WHEN 3 THEN 2
                WHEN 4 THEN 1
                WHEN 5 THEN 4
                WHEN 6 THEN 3
            END AS data_referencia
        FROM ordem_pagamento op
        WHERE op."userId" = $2
          AND op."ordemPagamentoAgrupadoGratuidadeId" IS NOT NULL
    ),
    capturas_com_exibicao_gratuidade AS (
        SELECT
            c.*,
            MAX(c.data_referencia) OVER (
                PARTITION BY c."ordemPagamentoAgrupadoId"
            ) AS data_exibicao_opa
        FROM capturas_com_referencia_gratuidade c
        WHERE c.data_referencia > DATE '2025-08-31'
            OR EXTRACT(dow FROM c.data_referencia) = 5
    ),
    -- Pré-agregado por data (uma linha por data_referencia) ANTES de entrar no join final —
    -- evita produto cartesiano com "ordens_por_data" (que ainda não está agregado por data)
    -- e, portanto, evita contar o valor normal em dobro quando há mais de uma ordem no dia.
    ordens_por_data_gratuidade AS (
        SELECT
            db.data_referencia,
            (array_agg(ophg."statusRemessa" ORDER BY opag.id DESC NULLS LAST))[1] AS "statusRemessaGratuidade",
            (array_agg(ophg."motivoStatusRemessa" ORDER BY opag.id DESC NULLS LAST))[1] AS "motivoStatusRemessaGratuidade",
            ROUND(SUM(opg."valor")::numeric, 2) AS "valorGratuidade"
        FROM datas_base db
        LEFT JOIN capturas_com_exibicao_gratuidade opg ON opg.data_referencia = db.data_referencia
        LEFT JOIN ordem_pagamento_agrupado opag ON opg."ordemPagamentoAgrupadoId" = opag.id
        LEFT JOIN LATERAL (
            SELECT ophg_i."statusRemessa", ophg_i."motivoStatusRemessa"
            FROM ordem_pagamento_agrupado_historico ophg_i
            WHERE ophg_i."ordemPagamentoAgrupadoId" = opag.id
            ORDER BY ophg_i.id DESC
            LIMIT 1
        ) ophg ON true
        GROUP BY db.data_referencia
    ),
    ordens_por_data AS (
        SELECT
            db.data_referencia,
            db.data_inicial_operacoes,
            db.data_final_operacoes,
            op."valor" AS valorTotalPagamento,
            oph."statusRemessa",
            oph."motivoStatusRemessa",
            CASE WHEN db.data_referencia = op.data_exibicao_opa
                THEN opa.id END AS opaId,
            opa."dataPagamento" AS "opaDataPagamento",
            COALESCE(da."dataEfetivacao", da."dataVencimento") AS "dataEfetivacao"
        FROM datas_base db
        LEFT JOIN capturas_com_exibicao op ON op.data_referencia = db.data_referencia
        LEFT JOIN ordem_pagamento_agrupado opa ON op."ordemPagamentoAgrupadoId" = opa.id
        LEFT JOIN LATERAL (
            SELECT oph_i.id AS "historicoId", oph_i."statusRemessa", oph_i."motivoStatusRemessa"
            FROM ordem_pagamento_agrupado_historico oph_i
            WHERE oph_i."ordemPagamentoAgrupadoId" = opa.id
            ORDER BY oph_i.id DESC
            LIMIT 1
        ) oph ON true
        -- Data efetiva = Detalhe A mais recente da ordem agrupada ou de qualquer ancestral
        -- (pendência paga: a filha é reparenteada e o detalhe_a real só existe no pai)
        LEFT JOIN LATERAL (
            WITH RECURSIVE linhagem AS (
                SELECT opa.id AS ancestral_id, opa."ordemPagamentoAgrupadoId" AS proximo_pai
                UNION ALL
                SELECT pai.id, pai."ordemPagamentoAgrupadoId"
                FROM linhagem l
                INNER JOIN ordem_pagamento_agrupado pai ON pai.id = l.proximo_pai
            )
            SELECT da_i."dataEfetivacao", da_i."dataVencimento"
            FROM linhagem l
            INNER JOIN ordem_pagamento_agrupado_historico h_i ON h_i."ordemPagamentoAgrupadoId" = l.ancestral_id
            INNER JOIN detalhe_a da_i ON da_i."ordemPagamentoAgrupadoHistoricoId" = h_i.id
            ORDER BY h_i.id DESC
            LIMIT 1
        ) da ON true
    )
SELECT
    r.data_referencia as data,
    r.data_inicial_operacoes,
    r.data_final_operacoes,
    r."statusRemessa",
    r."motivoStatusRemessa",
    string_agg(DISTINCT r.opaId::text, ', ') as "opaIds",
    ROUND(SUM(r.valorTotalPagamento)::numeric, 2) as valor,
    max(r."opaDataPagamento") as "dataPagamento",
    max(r."dataEfetivacao") as "dataEfetivaPagamento",
    max(rg."statusRemessaGratuidade") as "statusRemessaGratuidade",
    max(rg."motivoStatusRemessaGratuidade") as "motivoStatusRemessaGratuidade",
    max(rg."valorGratuidade") as "valorGratuidade"
FROM ordens_por_data r
LEFT JOIN ordens_por_data_gratuidade rg ON rg.data_referencia = r.data_referencia
GROUP BY
    r.data_referencia,
    r.data_inicial_operacoes,
    r.data_final_operacoes,
    r."statusRemessa",
    r."motivoStatusRemessa"
ORDER BY r.data_referencia DESC;`;

    const result = await this.ordemPagamentoRepository.query(query, [targetDate, userId]);
    return result.map((row: any) => {
      const dto = new OrdemPagamentoAgrupadoMensalDto();
      dto.data = row.data;
      dto.ordemPagamentoAgrupadoIds = row.opaIds;
      dto.dataPagamento = row.dataPagamento;
      dto.dataEfetivaPagamento = row.dataEfetivaPagamento;
      dto.valorTotal = row.valor != null ? parseFloat(row.valor) : 0;
      if (row.motivoStatusRemessa != null) {
        dto.motivoStatusRemessa = row.motivoStatusRemessa;
        dto.descricaoMotivoStatusRemessa = OcorrenciaEnum[row.motivoStatusRemessa];
      }
      if (row.statusRemessa != null) {
        dto.statusRemessa = row.statusRemessa;
        dto.descricaoStatusRemessa = getStatusRemessaEnumByValue(row.statusRemessa);
      }

      dto.valorGratuidade = row.valorGratuidade != null ? parseFloat(row.valorGratuidade) : undefined;
      if (row.motivoStatusRemessaGratuidade != null) {
        dto.motivoStatusRemessaGratuidade = row.motivoStatusRemessaGratuidade;
        dto.descricaoMotivoStatusRemessaGratuidade = OcorrenciaEnum[row.motivoStatusRemessaGratuidade];
      }
      if (row.statusRemessaGratuidade != null) {
        dto.statusRemessaGratuidade = row.statusRemessaGratuidade;
        dto.descricaoStatusRemessaGratuidade = getStatusRemessaEnumByValue(row.statusRemessaGratuidade);
      }

      return dto;
    });
  }


  /***
   * Obtém as ordens que foram agrupadas mas o pagamento falhou.
   * Existem dois tipos de falhas:
   * - Falhas nas quais o usuário deve modificar os dados bancários.
   * - Falhas nas quais houve um erro desconhecido no arquivo de retorno do banco
   * Não são retornadas ordens que o usuário não modificou os dados bancários caso houveram os erros referentes a conta
   * do usuário.
   * @returns OrdemPagamentoPendenteDto[] - Lista de ordens de pagamento pendentes
   *  */


  /***
        Busca as ordens que não foram agrupadas e pagas
        São ignoradas as seguintes situações
        situações:
        - Usuário não cadastrou dados bancários
        - Usuário não se cadastrou no CCT, e foi gerada uma ordem com ID null
   @param userId - Id do usuário (opcional)
   @returns OrdemPagamentoPendenteNuncaRemetidasDto[] - Lista de ordens de pagamento pendentes
   */
  public async findOrdensPagamentosPendentesQueNuncaForamRemetidas(userId?: number | undefined): Promise<OrdemPagamentoPendenteNuncaRemetidasDto[]> {
    let query = `
        select o.id,
               o.valor,
               o."dataOrdem",
               "userId",
               "ultimaDataPagamento"
        from ordem_pagamento o
                 left join ordem_pagamento_agrupado opa
                           on o."ordemPagamentoAgrupadoId" = opa.id
                 left join "user" u
                           on o."userId" = u.id
                 inner join lateral (
                      select date_trunc('day', max(opa2."dataPagamento")) as "ultimaDataPagamento"
                      from ordem_pagamento_agrupado opa2
                      where date_trunc('day', opa2."dataPagamento") <= date_trunc('day', current_date)
                ) ultimo_pagamento
                on true
        where 1 = 1
          and opa.id is null
          and (
                o."userId" is not null
                and u."bankAccount" is not null
                and u."bankAgency" is not null
                and u."bankCode" is not null
                and u."bankAccountDigit" is not null
            )
          and date_trunc('day', "dataOrdem") <= ultimo_pagamento."ultimaDataPagamento"`;
    if (userId) {
      query += ` and o."userId" = $1`;
      const result = await this.ordemPagamentoRepository.query(query, [userId]);
      return result.map((row: any) => {
        const ordemPagamentoPendente = new OrdemPagamentoPendenteNuncaRemetidasDto();
        ordemPagamentoPendente.id = row.id;
        ordemPagamentoPendente.valor = row.valor ? parseFloat(Number(row.valor).toFixed(2)) : 0;
        ordemPagamentoPendente.userId = row.userId;
        ordemPagamentoPendente.dataOrdem = row.dataOrdem;
        return ordemPagamentoPendente;
      });
    } else {
      const result = await this.ordemPagamentoRepository.query(query);
      return result.map((row: any) => {
        const ordemPagamentoPendente = new OrdemPagamentoPendenteNuncaRemetidasDto();
        ordemPagamentoPendente.id = row.id;
        ordemPagamentoPendente.valor = row.valor ? parseFloat(Number(row.valor).toFixed(2)) : 0;
        ordemPagamentoPendente.userId = row.userId;
        ordemPagamentoPendente.dataOrdem = row.dataOrdem;
        return ordemPagamentoPendente;
      });
    }
  }

  /**
   * Evolução mês a mês das ordens do favorecido (pelo mês da ordem): quanto já foi pago e quanto ainda está a pagar. Uma ordem é
   * paga quando o agrupamento dela, ou o PAI dele (pendência reparenteada), tem o último histórico Pago ou Pendência paga (3 ou 5).
   * Inclui o agrupamento de gratuidade. Meses sem ordem saem zerados, do mais antigo ao mais novo.
   */
  public async findEvolucaoMensal(userId: number, meses: number): Promise<EvolucaoMensalLinha[]> {
    const linhas = await this.ordemPagamentoRepository.query(
      `
      WITH meses AS (
        SELECT generate_series(
                 date_trunc('month', CURRENT_DATE) - (($2::int - 1) * INTERVAL '1 month'),
                 date_trunc('month', CURRENT_DATE),
                 INTERVAL '1 month')::date AS mes
      ),
      itens AS (
        SELECT op."dataOrdem" AS data, op.valor AS valor, op."ordemPagamentoAgrupadoId" AS agr, false AS gratuidade
          FROM ordem_pagamento op WHERE op."userId" = $1
        UNION ALL
        SELECT op."dataOrdem", op."valorGratuidade", op."ordemPagamentoAgrupadoGratuidadeId", true
          FROM ordem_pagamento op
         WHERE op."userId" = $1 AND op."ordemPagamentoAgrupadoGratuidadeId" IS NOT NULL AND COALESCE(op."valorGratuidade", 0) > 0
      ),
      agrupados AS (
        SELECT DISTINCT a.id AS id, a."ordemPagamentoAgrupadoId" AS pai FROM ordem_pagamento_agrupado a
         WHERE a.id IN (SELECT agr FROM itens WHERE agr IS NOT NULL)
      ),
      ultimo AS (
        SELECT DISTINCT ON (h."ordemPagamentoAgrupadoId") h."ordemPagamentoAgrupadoId" AS id, h."statusRemessa" AS status
          FROM ordem_pagamento_agrupado_historico h
         WHERE h."ordemPagamentoAgrupadoId" IN (SELECT id FROM agrupados UNION SELECT pai FROM agrupados WHERE pai IS NOT NULL)
         ORDER BY h."ordemPagamentoAgrupadoId", h.id DESC
      ),
      classificados AS (
        SELECT date_trunc('month', i.data)::date AS mes, COALESCE(i.valor, 0) AS valor, i.gratuidade,
               (COALESCE(u.status, 0) IN (3, 5) OR COALESCE(up.status, 0) IN (3, 5)) AS pago
          FROM itens i
          LEFT JOIN agrupados a ON a.id = i.agr
          LEFT JOIN ultimo u ON u.id = i.agr
          LEFT JOIN ultimo up ON up.id = a.pai
      )
      SELECT TO_CHAR(m.mes, 'YYYY-MM') AS mes,
             COALESCE(ROUND(SUM(c.valor) FILTER (WHERE c.pago), 2), 0)::float AS pago,
             COALESCE(ROUND(SUM(c.valor) FILTER (WHERE NOT c.pago), 2), 0)::float AS "aPagar",
             COALESCE(ROUND(SUM(c.valor) FILTER (WHERE c.pago AND c.gratuidade), 2), 0)::float AS "gratuidadePago",
             COALESCE(ROUND(SUM(c.valor) FILTER (WHERE NOT c.pago AND c.gratuidade), 2), 0)::float AS "gratuidadeAPagar",
             COUNT(c.mes)::int AS ordens
        FROM meses m LEFT JOIN classificados c ON c.mes = m.mes
       GROUP BY m.mes ORDER BY m.mes
      `,
      [userId, meses],
    );
    return linhas.map((l: any) => ({ ...l, total: Math.round((Number(l.pago) + Number(l.aPagar)) * 100) / 100 }));
  }

  /**
   * Extrato bancário: todos os créditos efetivados (Detalhe A de histórico pago — status 3 ou 5) na conta do
   * favorecido no período, com origem (pagador/remessa), documento, ocorrências e as ordens que compõem cada crédito.
   * O histórico não guarda o userId: o vínculo com o favorecido vem das ordens (e, na pendência paga, do pai da linhagem).
   */
  public async findExtratoBancario(userId: number, dataInicio: string, dataFim: string): Promise<ExtratoBancarioLancamentoDto[]> {
    const creditos = await this.ordemPagamentoRepository.query(
      `
      WITH RECURSIVE ordens_opa AS (
        SELECT op."ordemPagamentoAgrupadoId" AS id FROM ordem_pagamento op
        WHERE op."userId" = $1 AND op."ordemPagamentoAgrupadoId" IS NOT NULL
        UNION
        SELECT op."ordemPagamentoAgrupadoGratuidadeId" FROM ordem_pagamento op
        WHERE op."userId" = $1 AND op."ordemPagamentoAgrupadoGratuidadeId" IS NOT NULL
        UNION
        SELECT g."ordemPagamentoAgrupadoId" FROM ordem_pagamento_guardador g
        WHERE g."userId" = $1 AND g."ordemPagamentoAgrupadoId" IS NOT NULL
      ),
      -- Sobe a linhagem pai/filha: o detalhe_a real só existe no pai da ordem agrupada reparenteada
      linhagem AS (
        SELECT id FROM ordens_opa
        UNION
        SELECT f."ordemPagamentoAgrupadoId" FROM ordem_pagamento_agrupado f
        INNER JOIN linhagem l ON f.id = l.id
        WHERE f."ordemPagamentoAgrupadoId" IS NOT NULL
      )
      SELECT
        da.id AS "detalheAId",
        opa.id AS "opaId",
        TO_CHAR(COALESCE(da."dataEfetivacao", da."dataVencimento"), 'YYYY-MM-DD') AS "dataCredito",
        TO_CHAR(da."dataEfetivacao", 'YYYY-MM-DD') AS "dataEfetivacao",
        TO_CHAR(da."dataVencimento", 'YYYY-MM-DD') AS "dataVencimento",
        TO_CHAR(opa."dataPagamento", 'YYYY-MM-DD') AS "dataTentativa",
        da."valorLancamento"::numeric AS "valorLancamento",
        da."valorRealEfetivado"::numeric AS "valorRealEfetivado",
        da."numeroDocumentoEmpresa"::text AS "numeroDocumentoEmpresa",
        da."numeroDocumentoBanco" AS "numeroDocumentoBanco",
        da.nsr,
        da."retornoName",
        h."statusRemessa",
        h."motivoStatusRemessa",
        h."userBankCode", h."userBankAgency", h."userBankAccount", h."userBankAccountDigit", h."userBankAccountType",
        ha.nsa, ha."remessaName", TO_CHAR(ha."dataGeracao", 'YYYY-MM-DD') AS "dataGeracao",
        hl."formaLancamento",
        p."nomeEmpresa" AS "pagadorNome", p."cpfCnpj" AS "pagadorDocumento",
        (SELECT STRING_AGG(o.code || ' - ' || o.message, '; ') FROM ocorrencia o WHERE o."detalheAId" = da.id) AS "ocorrencias"
      FROM linhagem lin
      INNER JOIN ordem_pagamento_agrupado opa ON opa.id = lin.id
      INNER JOIN ordem_pagamento_agrupado_historico h ON h."ordemPagamentoAgrupadoId" = opa.id
      INNER JOIN detalhe_a da ON da."ordemPagamentoAgrupadoHistoricoId" = h.id
      LEFT JOIN header_lote hl ON hl.id = da."headerLoteId"
      LEFT JOIN header_arquivo ha ON ha.id = hl."headerArquivoId"
      LEFT JOIN pagador p ON p.id = hl."pagadorId"
      WHERE h."statusRemessa" IN (3, 5)
        AND COALESCE(da."dataEfetivacao", da."dataVencimento") BETWEEN $2::date AND $3::date
      ORDER BY COALESCE(da."dataEfetivacao", da."dataVencimento") ASC, da.id ASC
      `,
      [userId, dataInicio, dataFim],
    );
    if (creditos.length === 0) return [];

    const opaIds: number[] = [...new Set<number>(creditos.map((c: any) => Number(c.opaId)))];
    // Ordens que compõem o crédito: da própria ordem agrupada e das filhas (pendência reparenteada)
    const ordens = await this.ordemPagamentoRepository.query(
      `
      SELECT r.root AS "opaId",
             COUNT(op.id) AS qtd,
             TO_CHAR(MIN(op."dataOrdem"), 'YYYY-MM-DD') AS ini,
             TO_CHAR(MAX(op."dataOrdem"), 'YYYY-MM-DD') AS fim,
             ROUND(SUM(CASE WHEN op."ordemPagamentoAgrupadoGratuidadeId" = f.id THEN op."valorGratuidade" ELSE op.valor END)::numeric, 2) AS valor,
             STRING_AGG(DISTINCT op."nomeConsorcio", ', ') AS consorcios
      FROM UNNEST($2::int[]) AS r(root)
      INNER JOIN ordem_pagamento_agrupado f ON f.id = r.root OR f."ordemPagamentoAgrupadoId" = r.root
      INNER JOIN ordem_pagamento op
        ON (op."ordemPagamentoAgrupadoId" = f.id OR op."ordemPagamentoAgrupadoGratuidadeId" = f.id)
        AND op."userId" = $1
      GROUP BY r.root
      `,
      [userId, opaIds],
    );
    const guardador = await this.ordemPagamentoRepository.query(
      `
      SELECT r.root AS "opaId",
             COUNT(g.id) AS qtd,
             TO_CHAR(MIN(g."dataOrdem"), 'YYYY-MM-DD') AS ini,
             TO_CHAR(MAX(g."dataOrdem"), 'YYYY-MM-DD') AS fim,
             ROUND(SUM(g."valorRepasseGuardador")::numeric, 2) AS valor
      FROM UNNEST($2::int[]) AS r(root)
      INNER JOIN ordem_pagamento_agrupado f ON f.id = r.root OR f."ordemPagamentoAgrupadoId" = r.root
      INNER JOIN ordem_pagamento_guardador g ON g."ordemPagamentoAgrupadoId" = f.id AND g."userId" = $1
      GROUP BY r.root
      `,
      [userId, opaIds],
    );
    const ordensPorOpa = new Map<number, any>(ordens.map((o: any) => [Number(o.opaId), o]));
    const guardadorPorOpa = new Map<number, any>(guardador.map((o: any) => [Number(o.opaId), o]));

    const DESCRICAO_STATUS: Record<number, string> = { 3: 'Pago', 5: 'Pendência paga' };
    const num = (v: any) => (v === null || v === undefined ? null : parseFloat(v));
    let saldo = 0;
    return creditos.map((c: any) => {
      const real = num(c.valorRealEfetivado);
      const lanc = num(c.valorLancamento) ?? 0;
      const creditado = real && real > 0 ? real : lanc;
      saldo = Math.round((saldo + creditado) * 100) / 100;
      const o = ordensPorOpa.get(Number(c.opaId));
      const g = guardadorPorOpa.get(Number(c.opaId));
      const dto = new ExtratoBancarioLancamentoDto();
      dto.detalheAId = Number(c.detalheAId);
      dto.ordemPagamentoAgrupadoId = Number(c.opaId);
      dto.dataCredito = c.dataCredito;
      dto.dataEfetivacao = c.dataEfetivacao;
      dto.dataVencimento = c.dataVencimento;
      dto.dataTentativaPagamento = c.dataTentativa;
      dto.valorCreditado = creditado;
      dto.valorLancamento = lanc;
      dto.valorRealEfetivado = real;
      dto.saldoAcumulado = saldo;
      dto.statusRemessa = Number(c.statusRemessa);
      dto.descricaoStatus = DESCRICAO_STATUS[Number(c.statusRemessa)] ?? String(c.statusRemessa);
      dto.motivoStatusRemessa = c.motivoStatusRemessa ?? null;
      dto.contaDestino = {
        banco: c.userBankCode ?? null,
        agencia: c.userBankAgency ?? null,
        conta: c.userBankAccount ?? null,
        digito: c.userBankAccountDigit ?? null,
        tipoConta: c.userBankAccountType ?? null,
      };
      dto.pagador = { nome: c.pagadorNome ?? null, documento: c.pagadorDocumento ?? null };
      dto.remessa = {
        nsa: c.nsa != null ? Number(c.nsa) : null,
        arquivoRemessa: c.remessaName ?? null,
        arquivoRetorno: c.retornoName ?? null,
        dataGeracao: c.dataGeracao ?? null,
        formaLancamento: c.formaLancamento ?? null,
      };
      dto.documento = {
        numeroDocumentoEmpresa: c.numeroDocumentoEmpresa ?? null,
        numeroDocumentoBanco: c.numeroDocumentoBanco ?? null,
        nsr: c.nsr != null ? Number(c.nsr) : null,
      };
      dto.ocorrencias = c.ocorrencias ?? null;
      dto.ordens = {
        quantidade: o ? Number(o.qtd) : 0,
        dataOrdemInicio: o?.ini ?? g?.ini ?? null,
        dataOrdemFim: o?.fim ?? g?.fim ?? null,
        valorOrdens: o ? num(o.valor) : null,
        consorcios: o?.consorcios ?? null,
        quantidadeGuardador: g ? Number(g.qtd) : 0,
        valorGuardador: g ? num(g.valor) : null,
      };
      return dto;
    });
  }

  public async findOrdensPagamentoByOrdemPagamentoAgrupadoId(ordemPagamentoAgrupadoIds: string, userId: number): Promise<OrdemPagamentoSemanalDto[]> {
    const query = `
        SELECT o.id,
               ROUND(valor, 2) valor,
               o."dataOrdem"
        FROM ordem_pagamento o
        INNER JOIN ordem_pagamento_agrupado opa
        ON o."ordemPagamentoAgrupadoId" = opa.id
        WHERE 1 = 1
          AND opa.id in($1)
          AND o."dataCaptura" IS NOT NULL
          AND o."userId" = $2
          AND date_trunc('day', o."dataOrdem") BETWEEN date_trunc('day', "dataPagamento") - INTERVAL '7 days' AND date_trunc('day', "dataPagamento") - INTERVAL '1 day'
        ORDER BY o."dataOrdem" desc
    `;

    const result = await this.ordemPagamentoRepository.query(query, [ordemPagamentoAgrupadoIds.split(',').map(Number), userId]);
    return result.map((row: any) => {
      const ordemPagamento = new OrdemPagamentoSemanalDto();
      ordemPagamento.ordemId = row.id;
      ordemPagamento.dataOrdem = row.dataOrdem;
      ordemPagamento.valor = row.valor ? parseFloat(row.valor) : 0;
      return ordemPagamento;
    });
  }

  public async findOrdensPagamentoAgrupadasByOrdemPagamentoAgrupadoId(
    ordemPagamentoAgrupadoIds: string,
    userId: number,
    endDateParam?: Date
  ): Promise<OrdemPagamentoSemanalDto[]> {

    const params: any[] = [ordemPagamentoAgrupadoIds, userId];
    let whereData = '';
    let whereDataGratuidade = '';

    if (endDateParam) {
      const { dataInicio, dataFim } = this.calcularJanelaPagamento(endDateParam);

      whereData = `AND o."dataOrdem" BETWEEN $3 AND $4
      GROUP BY o.id,  o."dataOrdem", o."dataCaptura"`;
      // Mesmo filtro de data do lado normal, mas sem o GROUP BY (a CTE de gratuidade já
      // agrega por dia sozinha, antes do LEFT JOIN — evita duplicar o valor normal).
      whereDataGratuidade = `AND o."dataOrdem" BETWEEN $3 AND $4`;
      params.push(dataInicio, dataFim);
    }

    // Agrupamento de Gratuidade é independente do normal (FK e coluna de valor próprios) —
    // pré-agregado por dia numa CTE separada antes de entrar no join final, pro mesmo motivo
    // de sempre: evitar produto cartesiano que dobraria o valor normal por linha.
    const query = `
    WITH gratuidade_por_dia AS (
      SELECT
        date_trunc('day', o."dataCaptura") AS "dataCaptura",
        ROUND(SUM(o."valorGratuidade")::numeric, 2) AS "valorGratuidade"
      FROM ordem_pagamento o
      WHERE o."userId" = $2
        AND o."ordemPagamentoAgrupadoGratuidadeId" IS NOT NULL
        AND o."dataCaptura" IS NOT NULL
        ${whereDataGratuidade}
      GROUP BY 1
    )
    SELECT
          o.id,
           MAX(ROUND(o.valor, 2)) as valor,
            date_trunc('day', o."dataCaptura") "dataCaptura",
           o."dataOrdem",
           MAX(g."valorGratuidade") as "valorGratuidade",
           MAX(ef."dataEfetivaPagamento") as "dataEfetivaPagamento"
    FROM ordem_pagamento o
    INNER JOIN ordem_pagamento_agrupado opa
    ON o."ordemPagamentoAgrupadoId" = opa.id
    LEFT JOIN gratuidade_por_dia g ON g."dataCaptura" = date_trunc('day', o."dataCaptura")
    -- Data efetiva = Detalhe A do histórico mais recente, só quando paga (3) ou pendência paga (5)
    LEFT JOIN LATERAL (
      SELECT COALESCE(da."dataEfetivacao", da."dataVencimento") AS "dataEfetivaPagamento"
      FROM ordem_pagamento_agrupado_historico h
      INNER JOIN detalhe_a da ON da."ordemPagamentoAgrupadoHistoricoId" = h.id
      WHERE h."ordemPagamentoAgrupadoId" = opa.id
        AND h."statusRemessa" IN (3, 5)
      ORDER BY h.id DESC
      LIMIT 1
    ) ef ON true
    WHERE 1 = 1
      AND opa.id = ANY(string_to_array($1, ',')::int[])
      AND o."dataCaptura" IS NOT NULL
      AND o."userId" = $2
      ${whereData}
    ORDER BY o."dataCaptura" DESC `;

    let result = await this.ordemPagamentoRepository.query(query, params);

    this.logger.log(`${query} - ${params}`)

    result = result.map((row: any) => {
      const ordemPagamento = new OrdemPagamentoSemanalDto();
      ordemPagamento.ordemId = row.id;
      ordemPagamento.dataCaptura = row.dataCaptura;
      ordemPagamento.valor = row.valor ? parseFloat(row.valor) : 0;
      ordemPagamento.valorGratuidade = row.valorGratuidade != null ? parseFloat(row.valorGratuidade) : undefined;
      ordemPagamento.dataEfetivaPagamento = row.dataEfetivaPagamento ?? undefined;
      return ordemPagamento;
    });

    const resultGrouped: OrdemPagamentoSemanalDto[] = [];

    for (const row of result) {
      const existing = resultGrouped.find(
        (item) => item.dataCaptura?.toISOString() === row.dataCaptura.toISOString()
      );
      if (existing) {
        existing.valor += row.valor;
        existing.dataEfetivaPagamento ??= row.dataEfetivaPagamento;
        if (!existing.ids) {
          existing.ids = [];
        }
        existing.ids.push(row.ordemId);
        existing.ordemId = undefined;
      } else {
        row.ids = [row.ordemId];
        row.ordemId = undefined;
        resultGrouped.push(row);
      }
    }

    return resultGrouped;
  }

  /**
   * Mesma janela de pagamento usada por `findOrdensPagamentoAgrupadasByOrdemPagamentoAgrupadoId`
   * (ver `calcularPeriodoPagamento`/CONTEXT.md, "Janela de pagamento"), extraída para ser
   * reaproveitada por `findOrdensPagamentoSemanaSemAgrupamento` (ADR 0013).
   */
  private calcularJanelaPagamento(dataReferencia: Date): { dataInicio: string; dataFim: string } {
    const today = new Date(dataReferencia);
    const isAntesDeSetembro2025 = getYear(today) === 2025 && getMonth(today) < 8;
    let subDaysInt = 0;

    if (isAntesDeSetembro2025) {
      subDaysInt = 7;
    } else if (isFriday(today)) {
      subDaysInt = 3;
    } else if (isTuesday(today)) {
      subDaysInt = 4;
    }

    const dataCalculada = subDays(today, subDaysInt);
    const dataLimite = new Date('2025-01-01');
    const dataInicio = format(max([dataCalculada, dataLimite]), 'yyyy-MM-dd');
    const dataFim = format(subDays(today, 1), 'yyyy-MM-dd');

    return { dataInicio, dataFim };
  }

  /**
   * Detalhamento diário de uma semana cujas capturas nunca foram agrupadas em uma
   * `ordem_pagamento_agrupado` (tipicamente por falta de cadastro bancário no momento do
   * agrupamento — ver CONTEXT.md, "Visualização de valores sem agrupamento", e ADR 0013).
   * Mesmo formato de retorno de `findOrdensPagamentoAgrupadasByOrdemPagamentoAgrupadoId`, mas
   * sem o `INNER JOIN` em `ordem_pagamento_agrupado`.
   */
  public async findOrdensPagamentoSemanaSemAgrupamento(
    userId: number,
    dataTentativaPagamento: Date,
  ): Promise<OrdemPagamentoSemanalDto[]> {
    const { dataInicio, dataFim } = this.calcularJanelaPagamento(dataTentativaPagamento);
    const params: any[] = [userId, dataInicio, dataFim];

    const query = `
    WITH gratuidade_por_dia AS (
      SELECT
        date_trunc('day', o."dataCaptura") AS "dataCaptura",
        ROUND(SUM(o."valorGratuidade")::numeric, 2) AS "valorGratuidade"
      FROM ordem_pagamento o
      WHERE o."userId" = $1
        AND o."ordemPagamentoAgrupadoGratuidadeId" IS NOT NULL
        AND o."dataCaptura" IS NOT NULL
        AND o."dataOrdem" BETWEEN $2 AND $3
      GROUP BY 1
    )
    SELECT
          o.id,
           MAX(ROUND(o.valor, 2)) as valor,
            date_trunc('day', o."dataCaptura") "dataCaptura",
           o."dataOrdem",
           MAX(g."valorGratuidade") as "valorGratuidade"
    FROM ordem_pagamento o
    LEFT JOIN gratuidade_por_dia g ON g."dataCaptura" = date_trunc('day', o."dataCaptura")
    WHERE 1 = 1
      AND o."userId" = $1
      AND o."dataCaptura" IS NOT NULL
      AND o."ordemPagamentoAgrupadoId" IS NULL
      AND o."dataOrdem" BETWEEN $2 AND $3
    GROUP BY o.id, o."dataOrdem", o."dataCaptura"
    ORDER BY o."dataCaptura" DESC `;

    let result = await this.ordemPagamentoRepository.query(query, params);

    this.logger.log(`${query} - ${params}`);

    result = result.map((row: any) => {
      const ordemPagamento = new OrdemPagamentoSemanalDto();
      ordemPagamento.ordemId = row.id;
      ordemPagamento.dataCaptura = row.dataCaptura;
      ordemPagamento.valor = row.valor ? parseFloat(row.valor) : 0;
      ordemPagamento.valorGratuidade = row.valorGratuidade != null ? parseFloat(row.valorGratuidade) : undefined;
      return ordemPagamento;
    });

    const resultGrouped: OrdemPagamentoSemanalDto[] = [];

    for (const row of result) {
      const existing = resultGrouped.find(
        (item) => item.dataCaptura?.toISOString() === row.dataCaptura.toISOString()
      );
      if (existing) {
        existing.valor += row.valor;
        if (!existing.ids) {
          existing.ids = [];
        }
        existing.ids.push(row.ordemId);
        existing.ordemId = undefined;
      } else {
        row.ids = [row.ordemId];
        row.ordemId = undefined;
        resultGrouped.push(row);
      }
    }

    return resultGrouped;
  }


  public async findOrdensPagamentoDiasAnterioresByOrdemPagamentoAgrupadoId(ordemPagamentoAgrupadoId: number, userId: number): Promise<OrdemPagamentoSemanalDto[]> {
    const query = `
        SELECT SUM(ROUND(valor, 2)) valor,
               o."dataOrdem",
               o."dataCaptura"
        FROM ordem_pagamento o
        INNER JOIN ordem_pagamento_agrupado opa
        ON o."ordemPagamentoAgrupadoId" = opa.id
        WHERE 1 = 1
          AND opa.id = $1
          AND o."dataCaptura" IS NOT NULL
          AND o."userId" = $2
          AND date_trunc('day', o."dataOrdem") < date_trunc('day', "dataPagamento") - INTERVAL '7 days'
        GROUP BY o."dataOrdem", o."dataCaptura"
        ORDER BY o."dataOrdem" desc
    `;

    const result = await this.ordemPagamentoRepository.query(query, [ordemPagamentoAgrupadoId, userId]);
    return result.map((row: any) => {
      const ordemPagamento = new OrdemPagamentoSemanalDto();
      ordemPagamento.dataOrdem = row.dataOrdem;
      ordemPagamento.valor = row.valor ? parseFloat(row.valor) : 0;
      ordemPagamento.dataCaptura = row.dataCaptura;
      return ordemPagamento;
    });
  }

  public async agruparOrdensDePagamento(dataInicial: Date, dataFinal: Date, dataPgto: Date, pagador: PagadorDTO, consorcios: string[]): Promise<void> {
    const dtInicialStr = dataInicial.toISOString().split('T')[0];
    const dtFinalStr = dataFinal.toISOString().split('T')[0];
    const dtPgtoStr = dataPgto.toISOString().split('T')[0];
    const consorciosJoin = consorcios.join(',');
    await this.ordemPagamentoRepository.query(`CALL P_AGRUPAR_ORDENS($1, $2, $3, $4, $5)`, [`${dtInicialStr} 00:00:00`, `${dtFinalStr} 23:59:59`, dtPgtoStr, pagador.id, `{${consorciosJoin}}`]);
  }

  public async agruparOrdensDePagamentoGratuidade(dataInicial: Date, dataFinal: Date, dataPgto: Date, pagador: PagadorDTO, consorcios: string[]): Promise<void> {
    const dtInicialStr = dataInicial.toISOString().split('T')[0];
    const dtFinalStr = dataFinal.toISOString().split('T')[0];
    const dtPgtoStr = dataPgto.toISOString().split('T')[0];
    const consorciosJoin = consorcios.join(',');
    await this.ordemPagamentoRepository.query(`CALL P_AGRUPAR_ORDENS_GRATUIDADE($1, $2, $3, $4, $5)`, [dtInicialStr, dtFinalStr, dtPgtoStr, pagador.id, `{${consorciosJoin}}`]);
  }

  public async agruparOrdensDePagamentoUnico(dataInicial: Date, dataFinal: Date, dataPgto: Date, pagador: Pagador): Promise<void> {
    const dtInicialStr = dataInicial.toISOString().split('T')[0];
    const dtFinalStr = dataFinal.toISOString().split('T')[0];
    const dtPgtoStr = dataPgto.toISOString().split('T')[0];
    await this.ordemPagamentoRepository.query(`CALL p_agrupar_ordem_pagamento_unico($1, $2, $3, $4)`, [`${dtInicialStr}`, `${dtFinalStr}`, dtPgtoStr, pagador.id]);
  }

  async findNumeroOrdensPorIntervaloDataCaptura(startDate: Date, endDate: Date) {
    // Query max dataCaptura
    const query = `SELECT COUNT(*) as qtde FROM ordem_pagamento op 
                    where date_trunc('day', "dataCaptura") between $1 and $2`;
    const result = await this.ordemPagamentoRepository.query(query, [startDate, endDate]);
    if (result.length > 0) {
      return parseFloat(result[0].qtde);
    }
    return Promise.resolve(undefined);
  }

  /**
   * Antifraud alert (issue #1353): favorecidos whose orders captured in the
   * payment cycle add up to more than `minimumValue`.
   *
   * Grouped and not-yet-grouped orders both count, so the alert does not depend
   * on the grouping having run. Only the normal value (`valor`) is summed.
   * Uses the index on `"dataCaptura"::date`.
   */
  async findFavorecidosAcimaDoLimiteNoCiclo(
    dataInicio: string,
    dataFim: string,
    minimumValue: number,
    consorcios: string[],
  ): Promise<FavorecidoAcimaDoLimite[]> {
    const query = `
      SELECT
        op."userId",
        string_agg(DISTINCT op."nomeOperadora", ', ') AS "nomeOperadora",
        string_agg(DISTINCT op."nomeConsorcio", ', ') AS "nomeConsorcio",
        count(*) AS "quantidadeOrdens",
        SUM(op.valor) AS "valorTotal",
        MIN(op."dataCaptura") AS "primeiraCaptura",
        MAX(op."dataCaptura") AS "ultimaCaptura",
        json_agg(
          json_build_object(
            'id', op.id,
            'idOrdemPagamento', op."idOrdemPagamento",
            'dataOrdem', to_char(op."dataOrdem", 'YYYY-MM-DD'),
            'dataCaptura', to_char(op."dataCaptura", 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
            'valor', op.valor
          ) ORDER BY op."dataCaptura" ASC, op.id ASC
        ) AS "ordens"
      FROM ordem_pagamento op
      WHERE op."dataCaptura"::date BETWEEN $3::date AND $4::date
        AND op."userId" IS NOT NULL
        AND UPPER(TRIM(COALESCE(op."nomeConsorcio", ''))) = ANY($2)
      GROUP BY op."userId"
      HAVING SUM(op.valor) > $1
      ORDER BY SUM(op.valor) DESC, op."userId" ASC
    `;

    const result = await this.ordemPagamentoRepository.query(query, [
      minimumValue,
      consorcios.map((consorcio) => consorcio.trim().toUpperCase()),
      dataInicio,
      dataFim,
    ]);

    return result.map((row: FavorecidoAcimaDoLimite) => ({
      ...row,
      valorTotal: row.valorTotal ? parseFloat(String(row.valorTotal)) : 0,
      quantidadeOrdens: Number(row.quantidadeOrdens),
      ordens: (row.ordens ?? []).map((ordem) => ({
        ...ordem,
        valor: ordem.valor ? parseFloat(String(ordem.valor)) : 0,
      })),
    }));
  }

  public async findOrdensPagamentosPendentes(dataInicio: Date, dataFim: Date, nomes: string[]): Promise<OrdemPagamentoPendenteDto[]> {
    const dataIniForm = formatDateISODate(dataInicio)
    const dataFimForm = formatDateISODate(dataFim)

    const query = `
      --QUERY RETORNA TODOS OS PAGAMENTOS NÃO PROCESSADOS
      SELECT DISTINCT it."idOrdemPagamento",uu."fullName" nome,it."dataOrdem",it."nomeConsorcio" AS consorcio,it."valor"            
      from item_transacao it 
      left join public.user uu on uu."permitCode"=it."idOperadora"
      where it."dataOrdem" between '${dataIniForm}' and '${dataFimForm}'
      and it."nomeConsorcio" in('STPC','STPL','TEC')
      and uu."fullName" in('${nomes?.join("','")}')

      union all

      --QUERY RETORNA TODOS OS PAGAMENTOS PENDENTES - ESTORNADOS E REJEITADOS QUE A PESSOA TENHA RECEBIDO ALGUM PAGAMENTOS APÓS 2024
      SELECT DISTINCT it."idOrdemPagamento",uu."fullName" nome,it."dataOrdem",it."nomeConsorcio" AS consorcio,it."valor"       
      from item_transacao it 
      left join item_transacao_agrupado ita on it."itemTransacaoAgrupadoId"=ita.id
      left join arquivo_publicacao ap on ap."itemTransacaoId"=it.id
      left join detalhe_a da on da."itemTransacaoAgrupadoId"=ita."id"
      left join public.user uu on uu."permitCode"=it."idOperadora"
      where it."dataOrdem" between '${dataIniForm}' and '${dataFimForm}'
      and it."nomeConsorcio" in('STPC','STPL','TEC')
      and ap."isPago"=false
      and uu."fullName" in('${nomes?.join("','")}')
      and exists(select 1 from item_transacao itt 
                          inner join item_transacao_agrupado itta on itt."itemTransacaoAgrupadoId"=itta.id
                          inner join arquivo_publicacao apt on apt."itemTransacaoId"=itt.id
                          inner join detalhe_a dat on dat."itemTransacaoAgrupadoId"=itta."id" 
                          left join public.user uut on uut."permitCode"=itt."idOperadora"
                          where itt."dataOrdem" between '${dataIniForm}' and '${dataFimForm}'
                          and itt."nomeConsorcio" in('STPC','STPL','TEC')
                          and apt."isPago"=true
                          and uut."fullName" in('${nomes?.join("','")}'))

      union all

      --QUERY RETORNA OS SEM REMESSA

      select distinct op."idOrdemPagamento",op."nomeOperadora" nome, op."dataOrdem",op."nomeConsorcio" consorcio,op."valor" 
              from ordem_pagamento op				
              where
              op."nomeOperadora" in('${nomes?.join("','")}')
              op."ordemPagamentoAgrupadoId" is null
              and op."dataCaptura" between '${dataIniForm}' and '${dataFimForm}'
      union all

      --QUERY RETORNA TODOS OS PAGAMENTOS PENDENTES - ESTORNADOS E REJEITADOS QUE A PESSOA TENHA RECEBIDO ALGUM PAGAMENTOS APÓS 2025

      select distinct op."idOrdemPagamento",op."nomeOperadora" nome, op."dataOrdem",op."nomeConsorcio" consorcio,op."valor" 
      from ordem_pagamento op
      inner join ordem_pagamento_agrupado opa on opa.id = op."ordemPagamentoAgrupadoId"
      inner join ordem_pagamento_agrupado_historico oph on opa.id = oph."ordemPagamentoAgrupadoId"
      and oph."dataReferencia" = (select max(opph."dataReferencia") 
                                  from ordem_pagamento opp
                                  inner join ordem_pagamento_agrupado oppa on oppa.id = opp."ordemPagamentoAgrupadoId"
                                  inner join ordem_pagamento_agrupado_historico opph on oppa.id = opph."ordemPagamentoAgrupadoId"
                                  where opph."ordemPagamentoAgrupadoId" =oph."ordemPagamentoAgrupadoId" 
                                  and op."idOrdemPagamento"=opp."idOrdemPagamento" 
                                  and op."dataOrdem"=opp."dataOrdem"
                                  and op."idOperadora"=opp."idOperadora"										  
                                  ) 
      where oph."statusRemessa"= 4 
      and op."dataCaptura" between '${dataIniForm}' and '${dataFimForm}'
      and exists (select 1  from ordem_pagamento opv
                            inner join ordem_pagamento_agrupado opav on opav.id = opv."ordemPagamentoAgrupadoId"
                            inner join ordem_pagamento_agrupado_historico ophv on opav.id = ophv."ordemPagamentoAgrupadoId"
                            where opv."idOperadora"=op."idOperadora" 
                            and ophv."statusRemessa"=3
                  )
      and op."nomeOperadora" in('${nomes?.join("','")}')
      order by "dataOrdem"`;
    const result = await this.ordemPagamentoRepository.query(query);
    return result.map((r: DeepPartial<OrdemPagamentoPendenteDto> | undefined) => {
      new OrdemPagamentoPendenteDto(r);
    });
  }

  public async findOrdemUnica(idOrdemPagamentoAg: number) {
    const query = `SELECT * FROM ordem_pagamento_unico op 
                    where op."idOrdemPagamento"='${idOrdemPagamentoAg}' `;
    const queryRunner = this.dataSource.createQueryRunner();

    queryRunner.connect();

    const result: any = await queryRunner.query(query);

    queryRunner.release();

    return result.map((r: DeepPartial<OrdemPagamentoUnicoDto> | undefined) => new OrdemPagamentoUnicoDto(r))[0];
  }

  public async findCustom(idOrdemPagamentoAg: number) {
    const query = `SELECT * FROM ordem_pagamento_agrupado opa 
                    where opa."id"='${idOrdemPagamentoAg}' `;
    const queryRunner = this.dataSource.createQueryRunner();

    queryRunner.connect();

    const result: any = await queryRunner.query(query);

    queryRunner.release();

    return result.map((r: DeepPartial<OrdemPagamentoAgrupado> | undefined) => new OrdemPagamentoAgrupado(r))[0];
  }
  public async findCustomChild(idOrdemPagamentoAg: number) {
    const query = `SELECT * FROM ordem_pagamento_agrupado opa 
                    where opa."ordemPagamentoAgrupadoId"='${idOrdemPagamentoAg}' 
                    LIMIT 1`;
    const queryRunner = this.dataSource.createQueryRunner();

    queryRunner.connect();

    const result: any = await queryRunner.query(query);

    queryRunner.release();

    return result.map((r: DeepPartial<OrdemPagamentoAgrupado> | undefined) => new OrdemPagamentoAgrupado(r))[0];
  }

  public async agruparOrdensDePagamentoPendentes(dataInicial: Date, dataFinal: Date, dataPgto: Date, pagador: Pagador, idsFavorecidos?: string[]): Promise<void> {
    const dtInicialStr = dataInicial.toISOString().split('T')[0];
    const dtFinalStr = dataFinal.toISOString().split('T')[0];
    const dtPgtoStr = dataPgto.toISOString().split('T')[0];
    // NULL disables filtering; an empty SQL array would exclude every beneficiary.
    const idsFavorecidosParam = idsFavorecidos && idsFavorecidos.length ? `{${idsFavorecidos.join(',')}}` : null;
    await this.ordemPagamentoRepository.query(`CALL P_AGRUPAR_ORDENS_PENDENTES($1, $2, $3, $4, $5)`, [`${dtInicialStr} 00:00:00`, `${dtFinalStr} 23:59:59`, dtPgtoStr, pagador.id, idsFavorecidosParam]);
  }
  public async agruparOrdensPendentesConsorcio(dataInicial: Date, dataFinal: Date, dataPgto: Date, pagador: Pagador, idsFavorecidos?: string[]): Promise<void> {
    const dtInicialStr = dataInicial.toISOString().split('T')[0];
    const dtFinalStr = dataFinal.toISOString().split('T')[0];
    const dtPgtoStr = dataPgto.toISOString().split('T')[0];
    // NULL disables filtering for an omitted or empty operator list.
    const idsFavorecidosParam = idsFavorecidos && idsFavorecidos.length ? `{${idsFavorecidos.join(',')}}` : null;
    await this.ordemPagamentoRepository.query(`CALL P_AGRUPAR_ORDENS_CONSORCIO_PENDENTES($1, $2, $3, $4, $5)`, [`${dtInicialStr} 00:00:00`, `${dtFinalStr} 23:59:59`, dtPgtoStr, pagador.id, idsFavorecidosParam]);
  }

  public async findOrdensAgrupadas(dataInicio: Date, dataFim: Date, consorcios: string[]) {

    const dtInicialStr = dataInicio.toISOString().split('T')[0];
    const dtFinalStr = dataFim.toISOString().split('T')[0];
    const consorciosJoin = consorcios.join("','");


    const query = `SELECT distinct op."ordemPagamentoAgrupadoId" FROM ordem_pagamento op 
                    where date_trunc('day', op."dataCaptura") between '${dtInicialStr}' and '${dtFinalStr}'  
                    and op."nomeConsorcio" in('${consorciosJoin}') 
                    and op."ordemPagamentoAgrupadoId" is not null `;

    const queryRunner = this.dataSource.createQueryRunner();

    queryRunner.connect();

    const result: any = await queryRunner.query(query);

    queryRunner.release();

    return result;
  }

  async removerAgrupamento(consorcios: string[], ids: string) {
    const consorciosJoin = consorcios.join("','");
    const queryRunner = this.dataSource.createQueryRunner();
    try {
      queryRunner.connect();
      const query = ` update ordem_pagamento set "ordemPagamentoAgrupadoId"=null 
                    where "nomeConsorcio" in('${consorciosJoin}') 
                    and "ordemPagamentoAgrupadoId" in('${ids}') `;

      await queryRunner.query(query);
    } finally {
      queryRunner.release();
    }
  }
}
