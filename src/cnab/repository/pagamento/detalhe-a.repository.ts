import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { endOfDay, startOfDay } from 'date-fns';
import { EntityCondition } from 'src/utils/types/entity-condition.type';
import { Nullable } from 'src/utils/types/nullable.type';
import { DataSource, DeepPartial, FindManyOptions, FindOneOptions, InsertResult, LessThanOrEqual, MoreThanOrEqual, Repository } from 'typeorm';

import { compactQuery } from 'src/utils/console-utils';
import { CommonHttpException } from 'src/utils/http-exception/common-http-exception';
import { DetalheA } from '../../entity/pagamento/detalhe-a.entity';
import { formatDateISODate } from 'src/utils/date-utils';

export interface IDetalheARawWhere {
  id?: number[];
  nsr?: number[];
  itemTransacaoAgrupado?: { id: number[] };
  numeroDocumentoEmpresa?: number;
  headerLote?: { id: number[] };
}

@Injectable()
export class DetalheARepository {

  private logger: Logger = new Logger('DetalheARepository', { timestamp: true });

  constructor(
    @InjectRepository(DetalheA)
    private detalheARepository: Repository<DetalheA>,
    private readonly dataSource: DataSource
  ) { }

  public insert(dtos: DeepPartial<DetalheA>[]): Promise<InsertResult> {
    return this.detalheARepository.insert(dtos);
  }

  public async save(dto: DeepPartial<DetalheA>): Promise<DetalheA> {
    return await this.detalheARepository.save(dto);
    // return await this.getOneRaw({ id: [saved.id] });
  }

  public async getOne(fields: EntityCondition<DetalheA>): Promise<DetalheA> {
    return await this.detalheARepository.findOneOrFail({
      where: fields,
    });
  }

  public async findRaw(where: IDetalheARawWhere): Promise<DetalheA[]> {
    const qWhere: { query: string; params?: any[] } = { query: '' };
    if (where.id) {
      qWhere.query = `WHERE da.id IN (${where.id.join(',')})`;
      qWhere.params = [];
    } else if (where.numeroDocumentoEmpresa) {
      qWhere.query = `WHERE da."numeroDocumentoEmpresa" = $1`;
      qWhere.params = [where.numeroDocumentoEmpresa];
    } else if (where.headerLote) {
      qWhere.query = `WHERE hl.id IN(${where.headerLote.id.join(',')})`;
    } else if (where.nsr && where.itemTransacaoAgrupado) {
      qWhere.query = `WHERE da.nsr IN(${where.nsr.join(',')}) AND da."itemTransacaoAgrupadoId" IN(${where.itemTransacaoAgrupado.id.join(',')})`;
    }
    const result: any[] = await this.detalheARepository.query(
      compactQuery(`
      SELECT
          da.id, da."createdAt", da."dataEfetivacao", da."dataVencimento", da."finalidadeDOC",
          da."indicadorBloqueio", da."indicadorFormaParcelamento", da."loteServico", da.nsr,
          da."numeroDocumentoBanco", da."numeroDocumentoEmpresa", da."numeroParcela",
          da."ocorrenciasCnab", da."periodoVencimento", da."quantidadeMoeda"::FLOAT,
          da."quantidadeParcelas", da."tipoMoeda", da."updatedAt", da."valorLancamento"::FLOAT,
          da."valorRealEfetivado"::FLOAT,
          JSON_BUILD_OBJECT(
              'id', da."itemTransacaoAgrupadoId",
              'dataOrdem', ta."dataOrdem",
              'transacaoAgrupado', JSON_BUILD_OBJECT(
                  'id', ta.id,
                  'status', JSON_BUILD_OBJECT('id', ts.id, 'name', ts.name)
              )
          ) AS "itemTransacaoAgrupado",
          JSON_BUILD_OBJECT(
              'id', hl.id,
              'headerArquivo', JSON_BUILD_OBJECT('id', ha.id, 'dataGeracao', ha."dataGeracao")
          ) AS "headerLote"
      FROM detalhe_a da
      INNER JOIN header_lote hl ON da."headerLoteId" = hl.id
      INNER JOIN header_arquivo ha ON hl."headerArquivoId" = ha.id
      INNER JOIN item_transacao_agrupado ita ON da."itemTransacaoAgrupadoId" = ita.id
      INNER JOIN transacao_agrupado ta ON ta.id = ita."transacaoAgrupadoId"
      INNER JOIN transacao_status ts ON ts.id = ta."statusId"
      ${qWhere.query}
      ORDER BY da.id
    `),
      qWhere.params,
    );
    const detalhes = result.map((i) => new DetalheA(i));
    return detalhes;
  }

  async existsDetalheA(id: number) {
    const query = (`select da.* from detalhe_a da  
                                inner join ordem_pagamento_agrupado_historico oph 
                                on da."ordemPagamentoAgrupadoHistoricoId"= oph.id
                                where da."ordemPagamentoAgrupadoHistoricoId"=${id} `)

    const queryRunner = this.dataSource.createQueryRunner();

    queryRunner.connect();

    const result: any[] = await queryRunner.query(query);

    const detalhes = result.map((i) => new DetalheA(i));

    queryRunner.release()

    return detalhes;

  }

  async getDetalheAHeaderLote(id: number) {

    const query = (`select da.* from detalhe_a da where da."headerLoteId" = ${id} 
      order by da."nsr" asc `)

    const queryRunner = this.dataSource.createQueryRunner();

    try {
      await queryRunner.connect();
      await queryRunner.startTransaction();

      const result: any[] = await queryRunner.manager.getRepository(DetalheA).query(query);

      if (queryRunner.isTransactionActive) {
        await queryRunner.commitTransaction();
      }

      return result.map((i) => new DetalheA(i));

    } finally {
      await queryRunner.release()
    }
  }

  public async findOneRaw(where: IDetalheARawWhere): Promise<DetalheA | null> {
    const result = await this.findRaw(where);
    if (result.length == 0) {
      return null;
    } else {
      return result[0];
    }
  }

  public async getOneRaw(where: IDetalheARawWhere): Promise<DetalheA> {
    const result = await this.findRaw(where);
    if (result.length == 0) {
      throw CommonHttpException.details('It should return at least one DetalheA');
    } else {
      return result[0];
    }
  }

  public async findOne(options: FindOneOptions<DetalheA>): Promise<Nullable<DetalheA>> {
    return await this.detalheARepository.findOne(options);
  }

  public async findMany(options?: FindManyOptions<DetalheA>): Promise<DetalheA[]> {
    const detalheA = await this.detalheARepository.find(options);
    // await this.forceManyEager(detalheA);
    return detalheA;
  }

  /**
   * Obtém o próximo'Número Documento Atribuído pela Empresa' para o DetalheA.
   *
   * Baseado no mesmo dia.
   */
  public async getNextNumeroDocumento(date: Date): Promise<number> {
    const count = await this.detalheARepository
      .createQueryBuilder('detalheA')
      .where([{ createdAt: MoreThanOrEqual(startOfDay(date)) }, { createdAt: LessThanOrEqual(endOfDay(date)) }])
      .getCount();
    return count + 1;
  }


  async getDetalheARetorno(cpf: string, valorLancamento: number, dataVencimento: Date, contaPagador?: string, numeroDocumentoEmpresa?: number) {
    // Casa o registro do retorno (CPF do detalheB + valor do detalheA) com o
    // detalhe_a local. O usuario e resolvido por "userId" (estavel mesmo se o
    // vanzeiro trocar de conta apos a remessa). 4 unioes:
    // {consorcio | guardador} x {ordem "normal" (tem ordem direto) |
    //  ordem "pai" de pendente (a ordem fica nas OPAs "filhas")}
    // + a remessa de gratuidade (conta CETT), cujas ordens apontam para a OPA por
    // "ordemPagamentoAgrupadoGratuidadeId" (e nao por "ordemPagamentoAgrupadoId").
    // + a gratuidade PENDENTE: a remessa fica na OPA pai e as ordens de gratuidade nas OPAs filhas.
    // + o PAGAMENTO UNICO (conta CETT): as ordens ficam em ordem_pagamento_unico, ligadas a OPA por "idOrdemPagamento" (texto)
    // e o operador nem sempre e usuario, entao o CPF/CNPJ vem da propria ordem unica. Sem este ramo o retorno do banco era
    // lido, nao casava com nenhum pagamento e o arquivo ia para o backup de sucesso sem baixar nada (remessa 1108, 05/10/2026).
    const casar = (joins: string, cpfCnpj = 'uu."cpfCnpj"') => `
      select distinct da.* from detalhe_a da
      inner join ordem_pagamento_agrupado_historico oph on oph.id = da."ordemPagamentoAgrupadoHistoricoId"
      inner join ordem_pagamento_agrupado opa on opa.id = oph."ordemPagamentoAgrupadoId"
      ${joins}
      where (oph."statusRemessa" in (1, 2)
        -- rejeição do arquivo inteiro (ocorrência do lote em branco) deixa o histórico NaoEfetivado sem motivo; o retorno
        -- BD/00 do reenvio precisa reencontrá-lo para reabrir (remessa Bilhetagem 23/10/2026: 1.832 pagamentos presos em 4)
        or (oph."statusRemessa" = 4 and coalesce(oph."motivoStatusRemessa"::text, '') = ''))
        and ${cpfCnpj} ilike '%' || $1
        and da."valorLancamento" = $2
        and da."dataVencimento"::date = $3::date
        and ($4::text is null
          -- A Caixa devolve rejeições (ANHO, AL, AR...) em lotes da conta CETT mesmo quando a remessa saiu de outra conta
          -- (retorno 21102026_150623 da remessa NSA 1268, conta rotativo). O número do documento que enviamos, junto com
          -- CPF, valor e data, identifica o pagamento: nesse caso a conta do lote não descarta.
          or ($5::int is not null and da."numeroDocumentoEmpresa" = $5)
          or not exists (select 1 from pagador pg where ltrim(pg.conta, '0') = $4)
          or exists (select 1 from pagador pg where pg.id = opa."pagadorId" and ltrim(pg.conta, '0') = $4))`;

    const query = [
      casar(`inner join ordem_pagamento op on op."ordemPagamentoAgrupadoId" = opa.id
             inner join public."user" uu on uu.id = op."userId"`),
      casar(`inner join ordem_pagamento_agrupado filha on filha."ordemPagamentoAgrupadoId" = opa.id
             inner join ordem_pagamento op on op."ordemPagamentoAgrupadoId" = filha.id
             inner join public."user" uu on uu.id = op."userId"`),
      casar(`inner join ordem_pagamento_guardador og on og."ordemPagamentoAgrupadoId" = opa.id
             inner join public."user" uu on uu.id = og."userId"`),
      casar(`inner join ordem_pagamento_agrupado filha on filha."ordemPagamentoAgrupadoId" = opa.id
             inner join ordem_pagamento_guardador og on og."ordemPagamentoAgrupadoId" = filha.id
             inner join public."user" uu on uu.id = og."userId"`),
      casar(`inner join ordem_pagamento op on op."ordemPagamentoAgrupadoGratuidadeId" = opa.id
             inner join public."user" uu on uu.id = op."userId"`),
      // Gratuidade PENDENTE: a remessa fica no pai e as ordens nas filhas, ligadas pela coluna de gratuidade. Sem este ramo
      // o banco pagava e o histórico ficava "Preparado para envio" (remessa NSA 1340, 04/12/2026).
      casar(`inner join ordem_pagamento_agrupado filha on filha."ordemPagamentoAgrupadoId" = opa.id
             inner join ordem_pagamento op on op."ordemPagamentoAgrupadoGratuidadeId" = filha.id
             inner join public."user" uu on uu.id = op."userId"`),
      casar(`inner join ordem_pagamento_unico opu on opu."idOrdemPagamento" = opa.id::text`, 'opu."operadoraCpfCnpj"'),
    ].join('\n      union\n');

    // Conta do pagador do arquivo de retorno (header do lote): evita casar o retorno de uma conta com
    // pagamento de outra (ex.: CETT x bilhetagem) quando CPF, valor e data coincidem.
    const contaNormalizada = contaPagador ? contaPagador.trim().replace(/^0+/, '') || null : null;

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    try {
      const documento = Number.isInteger(numeroDocumentoEmpresa) && (numeroDocumentoEmpresa as number) > 0 ? numeroDocumentoEmpresa : null;
      const result: any[] = await queryRunner.query(query, [cpf, valorLancamento, dataVencimento, contaNormalizada, documento]);
      return result.map((i) => new DetalheA(i));
    } finally {
      await queryRunner.release();
    }
  }
}
