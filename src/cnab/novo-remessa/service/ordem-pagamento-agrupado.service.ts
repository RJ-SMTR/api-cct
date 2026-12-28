import { Injectable } from '@nestjs/common';
import { AllPagadorDict } from 'src/cnab/interfaces/pagamento/all-pagador-dict.interface';
import { PagadorService } from 'src/cnab/service/pagamento/pagador.service';
import { CustomLogger } from 'src/utils/custom-logger';
import { OrdemPagamentoAgrupadoRepository } from '../repository/ordem-pagamento-agrupado.repository';
import { OrdemPagamentoRepository } from '../repository/ordem-pagamento.repository';
import { Pagador } from 'src/cnab/entity/pagamento/pagador.entity';
import { OrdemPagamentoAgrupadoHistoricoRepository } from '../repository/ordem-pagamento-agrupado-historico.repository';
import { OrdemPagamentoAgrupadoHistorico } from '../entity/ordem-pagamento-agrupado-historico.entity';
import { StatusRemessaEnum } from 'src/cnab/enums/novo-remessa/status-remessa.enum';
import { OrdemPagamentoGuardadorRepository } from '../repository/ordem-pagamento-guardador.repository';

@Injectable()
export class OrdemPagamentoAgrupadoService {

  private logger = new CustomLogger(OrdemPagamentoAgrupadoService.name, { timestamp: true });

  constructor(
    private ordemPagamentoRepository: OrdemPagamentoRepository,
     private ordemPagamentoGuardadorRepository: OrdemPagamentoGuardadorRepository,
    private ordemPagamentoAgrupadoRepository: OrdemPagamentoAgrupadoRepository,
    private ordemPagamentoAgrupadoHistRepository: OrdemPagamentoAgrupadoHistoricoRepository,
    private pagadorService: PagadorService,
  ) { }

  async prepararPagamentoAgrupados(dataOrdemInicial: Date, dataOrdemFinal: Date, dataPgto: Date,
    pagadorKey: keyof AllPagadorDict, consorcios: string[]) {
    this.logger.debug(`Preparando agrupamentos`)
    const pagador = await this.getPagador(pagadorKey);
    if (pagador) {
      this.logger.log(`Agrupando ordens de pagamento para o pagador ${pagador.nomeEmpresa}, data de pagamento ${dataPgto}, data de ordem inicial ${dataOrdemInicial}, data de ordem final ${dataOrdemFinal}, consorcios ${consorcios}`);
      if(consorcios.length>0){
        await this.agruparOrdens(dataOrdemInicial, dataOrdemFinal, dataPgto, pagador, consorcios);
      }else{
        await this.agruparOrdensGuardador(dataOrdemInicial, dataOrdemFinal, dataPgto, pagador);
      }
      this.logger.log(`Ordens agrupadas para o pagador ${pagador.nomeEmpresa}, data de pagamento ${dataPgto}, data de ordem inicial ${dataOrdemInicial}, data de ordem final ${dataOrdemFinal}`);
    }
  }

  async prepararPagamentoAgrupadosPendentes(dataOrdemInicial: Date, dataOrdemFinal: Date, dataPgto: Date,
    pagadorKey: keyof AllPagadorDict, idsFavorecidos?: string[]) {

    this.logger.debug(`Preparando agrupamentos Pendentes`)
    const pagador = await this.getPagador(pagadorKey);

    if (pagador) {
      if (dataOrdemInicial.getFullYear() === 2024 && dataOrdemFinal.getFullYear() === 2025) {
        // this.logger.log(`Detectado período entre anos (2024-2025). Executando agrupamento em duas etapas.`);

        // // First grouping: from initial date to end of 2024
        // const endOf2024 = new Date(2024, 11, 31); // December 31, 2024
        // this.logger.log(`Agrupando ordens de pagamento para o pagador ${pagador}, data de pagamento ${dataPgto}, data de ordem inicial ${dataOrdemInicial}, data de ordem final ${endOf2024}, idsFavorecidos ${idsFavorecidos} (Período 2024)`);
        // await this.agruparOrdensPendentes(dataOrdemInicial, endOf2024, dataPgto, pagador, idsFavorecidos);
        // this.logger.log(`Ordens agrupadas para o pagador ${pagador} - Período 2024 concluído`);

        // // Second grouping: from start of 2025 to final date
        // const startOf2025 = new Date(2025, 0, 1); // January 1, 2025
        // this.logger.log(`Agrupando ordens de pagamento para o pagador ${pagador}, data de pagamento ${dataPgto}, data de ordem inicial ${startOf2025}, data de ordem final ${dataOrdemFinal}, idsFavorecidos ${idsFavorecidos} (Período 2025)`);
        // await this.agruparOrdensPendentes(startOf2025, dataOrdemFinal, dataPgto, pagador, idsFavorecidos);
        // this.logger.log(`Ordens agrupadas para o pagador ${pagador} - Período 2025 concluído`);
      } else {
        // Normal single grouping for same year or other cases
        this.logger.log(`Agrupando ordens de pagamento para o pagador ${pagador}, data de pagamento ${dataPgto}, data de ordem inicial ${dataOrdemInicial}, data de ordem final ${dataOrdemFinal}, idsFavorecidos ${idsFavorecidos}`);
        await this.agruparOrdensPendentes(dataOrdemInicial, dataOrdemFinal, dataPgto, pagador, idsFavorecidos);
        this.logger.log(`Ordens agrupadas para o pagador ${pagador}, data de pagamento ${dataPgto}, data de ordem inicial ${dataOrdemInicial}, data de ordem final ${dataOrdemFinal}`);
      }
    }
  }

  async prepararPagamentoAgrupadosGuardadorPendentes(dataOrdemInicial: Date, dataOrdemFinal: Date, dataPgto: Date,
    pagadorKey: keyof AllPagadorDict, idsFavorecidos?: string[]) {
    this.logger.debug(`Preparando agrupamentos pendentes de guardador`);
    const pagador = await this.getPagador(pagadorKey);
    if (pagador) {
      this.logger.log(`Agrupando pendentes de guardador para o pagador ${pagador.nomeEmpresa}, data de pagamento ${dataPgto}, ${dataOrdemInicial} a ${dataOrdemFinal}`);
      await this.ordemPagamentoGuardadorRepository.agruparOrdensDePagamentoGuardadorPendentes(dataOrdemInicial, dataOrdemFinal, dataPgto, pagador, idsFavorecidos);
      this.logger.log(`Pendentes de guardador agrupados para o pagador ${pagador.nomeEmpresa}`);
    }
  }

  async prepararPagamentoAgrupadosUnico(dataOrdemInicial: Date, dataOrdemFinal: Date, dataPgto: Date,
    pagadorKey: keyof AllPagadorDict, consorcios: string[]) {
    this.logger.debug(`Preparando agrupamentos pagamento único`)
    const pagador = await this.getPagador(pagadorKey);
    if (pagador) {
      this.logger.log(`Agrupando ordens de pagamento para o pagador ${pagador}, data de pagamento ${dataPgto}, data de ordem inicial ${dataOrdemInicial}, data de ordem final ${dataOrdemFinal}, consorcios ${consorcios}`);
      await this.agruparOrdemUnica(dataOrdemInicial, dataOrdemFinal, dataPgto, pagador);
      this.logger.log(`Ordens agrupadas para o pagador ${pagador}, data de pagamento ${dataPgto}, data de ordem inicial ${dataOrdemInicial}, data de ordem final ${dataOrdemFinal}`);
    }
  }

  /** Agrupa o valorGratuidade das ordens; o vínculo fica em ordemPagamentoAgrupadoGratuidadeId. */
  async prepararPagamentoAgrupadosGratuidade(dataOrdemInicial: Date, dataOrdemFinal: Date, dataPgto: Date,
    pagadorKey: keyof AllPagadorDict, consorcios: string[]) {
    this.logger.debug(`Preparando agrupamentos de gratuidade`)
    const pagador = await this.getPagador(pagadorKey);
    if (pagador) {
      this.logger.log(`Agrupando gratuidade para o pagador ${pagador.nomeEmpresa}, data de pagamento ${dataPgto}, data de ordem inicial ${dataOrdemInicial}, data de ordem final ${dataOrdemFinal}, consorcios ${consorcios}`);
      await this.ordemPagamentoRepository.agruparOrdensDePagamentoGratuidade(dataOrdemInicial, dataOrdemFinal, dataPgto, pagador, consorcios);
    }
  }

  private async agruparOrdens(dataInicial: Date, dataFinal: Date, dataPgto: Date, pagador: Pagador, consorcios: string[]) {
    await this.ordemPagamentoRepository.agruparOrdensDePagamento(dataInicial, dataFinal, dataPgto, pagador, consorcios);
  }

  private async agruparOrdensGuardador(dataInicial: Date, dataFinal: Date, dataPgto: Date, pagador: Pagador) {
    await this.ordemPagamentoGuardadorRepository.agruparOrdensDePagamentoGuardador(dataInicial, dataFinal, dataPgto, pagador);
  }

  private async agruparOrdemUnica(dataInicial: Date, dataFinal: Date, dataPgto: Date, pagador: Pagador) {
    await this.ordemPagamentoRepository.agruparOrdensDePagamentoUnico(dataInicial, dataFinal, dataPgto, pagador);
  }

  async getOrdens(dataInicio: Date, dataFim: Date, consorcio: string[] | undefined, dataPagamento?: Date, gratuidade = false) {
    return await this.ordemPagamentoAgrupadoRepository.findAllCustom(dataInicio, dataFim, consorcio, dataPagamento, gratuidade);
  }
  async getOrdensPendentes(dataInicio: Date, dataFim: Date, consorcio: string[] | undefined, dataPagamento?: Date, idsFavorecidos?: string[] ) {
    return await this.ordemPagamentoAgrupadoRepository.findAllPendente(dataInicio, dataFim, consorcio, dataPagamento, idsFavorecidos);
  }

  async getOrdensGratuidade(dataInicio: Date, dataFim: Date, consorcio: string[] | undefined, dataPagamento?: Date, pendentes = false, idsFavorecidos?: string[]) {
    return await this.ordemPagamentoAgrupadoRepository.findAllGratuidade(dataInicio, dataFim, consorcio, dataPagamento, pendentes, idsFavorecidos);
  }

  async getOrdensUnicas(dataInicio: Date, dataFim: Date) {
    return await this.ordemPagamentoAgrupadoRepository.findAllUnica(dataInicio, dataFim);
  }

  async getHistoricosOrdem(idOrdem: number) {
    return await this.ordemPagamentoAgrupadoHistRepository.findAll({ ordemPagamentoAgrupado: { id: idOrdem } });
  }

  async saveStatusHistorico(historico: OrdemPagamentoAgrupadoHistorico, statusRemessa: StatusRemessaEnum) {
    historico.statusRemessa = statusRemessa;
    historico.dataReferencia = new Date();
    await this.ordemPagamentoAgrupadoHistRepository.save(historico);
  }

  async salvarContaHistorico(idHistorico: number, conta: Partial<OrdemPagamentoAgrupadoHistorico>) {
    await this.ordemPagamentoAgrupadoHistRepository.updateConta(idHistorico, conta);
  }


  private async agruparOrdensPendentes(dataInicial: Date, dataFinal: Date, dataPgto: Date, pagador: Pagador, idsFavorecidos?: string[]) {
     await this.ordemPagamentoRepository.agruparOrdensPendentesConsorcio(dataInicial, dataFinal, dataPgto, pagador, idsFavorecidos);
  }
  private async getPagador(pagadorKey: any) {
    return (await this.pagadorService.getAllPagador())[pagadorKey];
  }

  public async getOrdemPagamento(idOrdemPagamentoAg: number) {
    return await this.ordemPagamentoRepository.findOne({ ordemPagamentoAgrupado: { id: idOrdemPagamentoAg } })
  }

  /** Espelha `getOrdemPagamento`, mas navega pelo agrupamento paralelo de Gratuidade. */
  public async getOrdemPagamentoGratuidade(idOrdemPagamentoAg: number) {
    return await this.ordemPagamentoRepository.findOrdemGratuidade(idOrdemPagamentoAg)
  }

  public async getOrdemPagamentoGuardador(idOrdemPagamentoAg: number) {
    return await this.ordemPagamentoGuardadorRepository.findOne({ ordemPagamentoAgrupado: { id: idOrdemPagamentoAg } })
  }

  public async getOrdemPagamentoAgrupado(idOrdemPagamentoAg: number) {
    return await this.ordemPagamentoRepository.findCustom(idOrdemPagamentoAg)
  }
  public async getOrdemPagamentoAgrupadoChild(idOrdemPagamentoAg: number) {
    return await this.ordemPagamentoRepository.findCustomChild(idOrdemPagamentoAg)
  }
  public async getOrdemPagamentoAgrupadoRepo(idOrdemPagamentoAg: number) {
    return await this.ordemPagamentoAgrupadoRepository.findOnePai({ id: idOrdemPagamentoAg });
  }

  public async getOrdemPagamentoUnico(idOrdemPagamentoAg: number) {
    return await this.ordemPagamentoRepository.findOrdemUnica(idOrdemPagamentoAg);
  }

  public async getHistoricosOrdemDetalheA(id: number, pagamentoUnico?: boolean, isPendente?: boolean, consorcios?: string[], gratuidade = false) {
    return await this.ordemPagamentoAgrupadoHistRepository.getHistoricoDetalheA(id, pagamentoUnico, isPendente, consorcios, gratuidade);
  }

  public async getHistorico(id: number) {
    return await this.ordemPagamentoAgrupadoHistRepository.getHistorico(id)
  }

  /**
   * Propagate a resolved parent outcome to child histories: paid -> status 5,
   * failed -> status 4. Unresolved parents do not trigger propagation.
   */
  public async propagarPagamentoPaiParaFilhas(detalheAId: number): Promise<number> {
    return await this.ordemPagamentoAgrupadoHistRepository.propagarPagamentoPaiParaFilhas(detalheAId);
  }

  public async getHistoricoUnico(id: number) {
    return await this.ordemPagamentoAgrupadoHistRepository.getHistoricoUnico(id)
  }

  async excluirHistorico(ids: string) {
    await this.ordemPagamentoAgrupadoHistRepository.excluirHistorico(ids);
  }

  async excluirOrdensAgrupadas(ids: string) {
    await this.ordemPagamentoAgrupadoRepository.excluirPorIds(ids)
  }
}
