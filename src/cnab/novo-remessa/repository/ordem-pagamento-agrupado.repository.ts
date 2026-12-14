import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { CustomLogger } from 'src/utils/custom-logger';
import { EntityCondition } from 'src/utils/types/entity-condition.type';
import { Nullable } from 'src/utils/types/nullable.type';
import { DataSource, DeepPartial, Repository } from 'typeorm';
import { OrdemPagamentoAgrupado } from '../entity/ordem-pagamento-agrupado.entity';
import { StatusRemessaEnum } from 'src/cnab/enums/novo-remessa/status-remessa.enum';
import { formatDateISODate } from 'src/utils/date-utils';

@Injectable()
export class OrdemPagamentoAgrupadoRepository {

  private logger = new CustomLogger(OrdemPagamentoAgrupadoRepository.name, { timestamp: true });

  constructor(
    @InjectRepository(OrdemPagamentoAgrupado)
    private ordemPagamentoAgrupadoRepository: Repository<OrdemPagamentoAgrupado>,
    private readonly dataSource: DataSource,
  ) { }

  public async save(dto: DeepPartial<OrdemPagamentoAgrupado>): Promise<OrdemPagamentoAgrupado> {
    return this.ordemPagamentoAgrupadoRepository.save(dto);
  }

  public async saveAll(dtos: DeepPartial<OrdemPagamentoAgrupado>[]): Promise<OrdemPagamentoAgrupado[]> {
    return this.ordemPagamentoAgrupadoRepository.save(dtos);
  }

  public async findOne(fields: EntityCondition<OrdemPagamentoAgrupado>): Promise<Nullable<OrdemPagamentoAgrupado>> {
    return await this.ordemPagamentoAgrupadoRepository.findOne({
      where: fields,
    });
  }
  public async findOnePai(fields: EntityCondition<OrdemPagamentoAgrupado>): Promise<Nullable<OrdemPagamentoAgrupado>> {
    return await this.ordemPagamentoAgrupadoRepository.findOne({
      where: fields,
      relations: ['ordensPagamentoAgrupadoHistorico'], 
    });
  }

  public async findAll(): Promise<OrdemPagamentoAgrupado[]> {
    return await this.ordemPagamentoAgrupadoRepository.find({});
  }

  

  public async findParent(dataPagamento?: Date, idsFavorecidos?: string[]) {
    let queryPai = `
    select distinct opa.* from ordem_pagamento_agrupado opa
							    inner join ordem_pagamento_agrupado_historico oph on opa.id = oph."ordemPagamentoAgrupadoId"
                  where oph."statusRemessa" = 0
                  and EXISTS (
                  SELECT 1 from ordem_pagamento_agrupado 
                    where "ordemPagamentoAgrupadoId" = opa.id
                  )
    `
    if (dataPagamento) {
      const dataPagamentoForm = formatDateISODate(dataPagamento)
      queryPai = queryPai + `and "dataPagamento" ='${dataPagamentoForm}'`

    }
    if (idsFavorecidos?.length) {
      // Preparo restrito a favorecidos: o pai de outra pessoa não pode entrar no arquivo.
      // O mesmo vale para permissionário (ordem_pagamento) e guardador (ordem_pagamento_guardador).
      const ids = idsFavorecidos.map(Number).join(',');
      const temOrdemDoFavorecido = (tabela: string) => `EXISTS (SELECT 1 FROM ordem_pagamento_agrupado f
        JOIN ${tabela} o ON o."ordemPagamentoAgrupadoId" = f.id
        WHERE f."ordemPagamentoAgrupadoId" = opa.id AND o."userId" IN (${ids}))`;
      queryPai = queryPai + ` and (${temOrdemDoFavorecido('ordem_pagamento')} OR ${temOrdemDoFavorecido('ordem_pagamento_guardador')})`;
    }
    const queryRunnerPai = this.dataSource.createQueryRunner();
    await queryRunnerPai.connect();
    const resultPai: any[] = await queryRunnerPai.query(queryPai);
    await queryRunnerPai.release();
    return resultPai.map(r => new OrdemPagamentoAgrupado(r))
  }



  public async findAllPendente(
    dataInicio: Date,
    dataFim: Date,
    nomeConsorcio?: string[],
    dataPagamento?: Date,
    idsFavorecidos?: string[]
  ): Promise<OrdemPagamentoAgrupado[]> {
    const dataIniForm = formatDateISODate(dataInicio);
    const dataFimForm = formatDateISODate(dataFim);

    const paiResult = await this.findParent(dataPagamento, idsFavorecidos);
    let result: OrdemPagamentoAgrupado[] = [...paiResult];

    const queryRunnerChild = this.dataSource.createQueryRunner();
    await queryRunnerChild.connect();

    let query = `SELECT DISTINCT opa.* 
               FROM ordem_pagamento_agrupado opa
               INNER JOIN ordem_pagamento op ON opa.id = op."ordemPagamentoAgrupadoId"
               INNER JOIN ordem_pagamento_agrupado_historico oph ON opa.id = oph."ordemPagamentoAgrupadoId"
               WHERE oph."statusRemessa" = 0
                 AND opa."ordemPagamentoAgrupadoId" IS NULL`;

    if (dataPagamento) {
      const dataPagamentoForm = formatDateISODate(dataPagamento);
      query += ` AND opa."dataPagamento" = '${dataPagamentoForm}'`;
    }

    if (dataInicio && dataFim && dataFim >= dataInicio) {
      query += ` AND op."dataCaptura" BETWEEN '${dataIniForm} 00:00:00' AND '${dataFimForm} 23:59:59'`;
    } else {
      await queryRunnerChild.release();
      return result;
    }

    if (nomeConsorcio && nomeConsorcio.length) {
      query += ` AND op."nomeConsorcio" IN ('${nomeConsorcio.join("','")}')`;
    }
    if(idsFavorecidos && idsFavorecidos.length){
      query += ` AND op."userId" IN ('${idsFavorecidos.join("','")}')`;
    }

    this.logger.debug(query);

    const childRows: any[] = await queryRunnerChild.query(query);
    await queryRunnerChild.release();

    const childResult = childRows.map(r => new OrdemPagamentoAgrupado(r));

    result = [...result, ...childResult];

    return result;
  }
  
  public async findAllCustom(dataInicio: Date, dataFim: Date, nomeConsorcio?: string[], dataPagamento?: Date, gratuidade = false): Promise<OrdemPagamentoAgrupado[]> {
    const dataIniForm = formatDateISODate(dataInicio)
    const dataFimForm = formatDateISODate(dataFim)

    // Agrupamento de Gratuidade navega por "ordemPagamentoAgrupadoGratuidadeId" em vez de
    // "ordemPagamentoAgrupadoId" — os dois agrupamentos são independentes na mesma ordem_pagamento.
    const colunaAgrupamento = gratuidade ? '"ordemPagamentoAgrupadoGratuidadeId"' : '"ordemPagamentoAgrupadoId"';

    let query;

    if(nomeConsorcio && nomeConsorcio.length > 0) {

      query = ` select distinct opa.* from ordem_pagamento op
                    inner join ordem_pagamento_agrupado opa on opa.id = op.${colunaAgrupamento}
                    inner join ordem_pagamento_agrupado_historico oph on opa.id = oph."ordemPagamentoAgrupadoId"
                    where oph."statusRemessa"= 0 `;
    }else{
      query = ` select distinct opa.* from ordem_pagamento_guardador op
                    inner join ordem_pagamento_agrupado opa on opa.id = op."ordemPagamentoAgrupadoId"
                    inner join ordem_pagamento_agrupado_historico oph on opa.id = oph."ordemPagamentoAgrupadoId"
                    where oph."statusRemessa"= 0 `;      
    }

    if (dataPagamento) {
      const dataPagamentoForm = formatDateISODate(dataPagamento)
      query = query + `and "dataPagamento" ='${dataPagamentoForm}'`
    }

    if (dataInicio !== undefined && dataFim !== undefined && dataFim >= dataInicio) {
      if(nomeConsorcio && nomeConsorcio.length > 0) {
        query = query + ` and date_trunc('day',op."dataCaptura") between '${dataIniForm}' and '${dataFimForm}' `;
      }else{
        query = query + ` and date_trunc('day',op."dataOrdem") between '${dataIniForm}' and '${dataFimForm}' `;
      }
      query = query + ` and op.${colunaAgrupamento} is not null `;
    } else {
      return [];
    }

    if (nomeConsorcio && nomeConsorcio.length > 0){
      query = query + ` and op."nomeConsorcio" in ('${nomeConsorcio.join("','")}') `;
    }

    this.logger.debug(query);
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    const result: any[] = await queryRunner.query(query);
    queryRunner.release();
    return result.map((r) => new OrdemPagamentoAgrupado(r));
  }

  /** Agrupados de gratuidade ainda não preparados (vínculo em ordem_pagamento."ordemPagamentoAgrupadoGratuidadeId"). */
  public async findAllGratuidade(dataInicio: Date, dataFim: Date, nomeConsorcio?: string[], dataPagamento?: Date, pendentes = false, idsFavorecidos?: string[]): Promise<OrdemPagamentoAgrupado[]> {
    if (!(dataInicio !== undefined && dataFim !== undefined && dataFim >= dataInicio)) {
      return [];
    }
    const dataIniForm = formatDateISODate(dataInicio)
    const dataFimForm = formatDateISODate(dataFim)

    // Normal e pendente nunca se misturam. Normal: a ordem está no próprio agrupado, que não tem pai. Pendente: a ordem
    // está na "filha" e o pagamento sai pelo "pai". Uma filha nunca é paga sozinha.
    const vinculo = pendentes
      ? `inner join ordem_pagamento_agrupado folha on folha.id = op."ordemPagamentoAgrupadoGratuidadeId"
                  inner join ordem_pagamento_agrupado opa on opa.id = folha."ordemPagamentoAgrupadoId"`
      : `inner join ordem_pagamento_agrupado opa on opa.id = op."ordemPagamentoAgrupadoGratuidadeId" and opa."ordemPagamentoAgrupadoId" is null`;

    let query = ` select distinct opa.* from ordem_pagamento op
                  ${vinculo}
                  inner join ordem_pagamento_agrupado_historico oph on opa.id = oph."ordemPagamentoAgrupadoId"
                  where oph."statusRemessa"= 0
                  and date_trunc('day',op."dataCaptura") between '${dataIniForm}' and '${dataFimForm}' `;

    if (dataPagamento) {
      query = query + ` and opa."dataPagamento" ='${formatDateISODate(dataPagamento)}' `;
    }
    if (nomeConsorcio && nomeConsorcio.length > 0) {
      query = query + ` and op."nomeConsorcio" in ('${nomeConsorcio.join("','")}') `;
    }

    if (idsFavorecidos?.length) {
      query = query + ` and op."userId" in (${idsFavorecidos.map(Number).join(',')}) `;
    }
    this.logger.debug(query);
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    const result: any[] = await queryRunner.query(query);
    queryRunner.release();
    return result.map((r) => new OrdemPagamentoAgrupado(r));
  }

  public async findAllUnica(dataInicio: Date, dataFim: Date, statusRemessa?: StatusRemessaEnum): Promise<OrdemPagamentoAgrupado[]> {
    const dataIniForm = formatDateISODate(dataInicio)
    const dataFimForm = formatDateISODate(dataFim)    
    let query = ` select distinct opa.* 
                  from ordem_pagamento_unico op
				          inner join ordem_pagamento_agrupado opa on cast(opa.id as varchar) = op."idOrdemPagamento" 
                  inner join ordem_pagamento_agrupado_historico oph on opa.id = oph."ordemPagamentoAgrupadoId"
                  where (1=1)  `

    if (statusRemessa === undefined || statusRemessa === StatusRemessaEnum.Criado) {
      query = query + ` and oph."statusRemessa"= 0 `;
    } else {
      query = query + ` and oph."statusRemessa"=${statusRemessa} `;
    }

    if (dataInicio !== undefined && dataFim !== undefined && dataFim >= dataInicio) {
      query = query + ` and cast(op."dataOrdem" as Date) between '${dataIniForm} ' and '${dataFimForm}' `;
    } else {
      return [];
    }

    this.logger.debug(query);
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    const result: any[] = await queryRunner.query(query);
    queryRunner.release();
    return result.map((r) => new OrdemPagamentoAgrupado(r));
  }

  async excluirPorIds(ids: string) {
    const query = ` delete from ordem_pagamento_agrupado 
            where id in('${ids}') `;

    const queryRunner = this.dataSource.createQueryRunner();
    try {
      await queryRunner.connect();
      this.logger.debug(query);
      await queryRunner.query(query);
    } finally {
      queryRunner.release();
    }
  }
}
