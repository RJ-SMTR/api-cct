import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { CustomLogger } from 'src/utils/custom-logger';
import { PAGADOR_ID_POR_CONTA } from '../novo-remessa/service/dashboard-pagamentos.utils';
import { hojeEmBrasilia } from '../novo-remessa/service/proximo-pagamento.utils';
import { TransferenciaCalculoService } from './transferencia-calculo.service';
import { NovoPreparo, PreparoRegistro, TransferenciaArrecadacaoRepository } from './transferencia-arrecadacao.repository';
import { CONTAS_TRANSFERENCIA, cicloParaPreparoAutomatico, isContaPlaceholder } from './transferencia-arrecadacao.utils';

export type AutorPreparo = { userId: number } | 'job';

const recusar = (error: string) => new HttpException({ error }, HttpStatus.UNPROCESSABLE_ENTITY);

/** Prepares the transfers of a cycle for approval (ARR-15..21). Nothing is sent and no NSA is used here. */
@Injectable()
export class TransferenciaPreparoService {
  private readonly logger = new CustomLogger(TransferenciaPreparoService.name, { timestamp: true });

  constructor(private readonly calculoService: TransferenciaCalculoService, private readonly repository: TransferenciaArrecadacaoRepository) {}

  /** `data`: any day of the cycle; `hoje`: Brasília day. */
  async preparar(data: string, autor: AutorPreparo, hoje: string = hojeEmBrasilia()): Promise<PreparoRegistro | null> {
    const arrecadacao = await this.repository.pagadorArrecadacao();
    if (!arrecadacao || isContaPlaceholder(arrecadacao.conta)) {
      throw recusar('A conta Arrecadação ainda não tem os dados bancários cadastrados.');
    }

    let calculo: Awaited<ReturnType<TransferenciaCalculoService['calcular']>>;
    try {
      calculo = await this.calculoService.calcular(data, hoje);
    } catch (error) {
      if (error instanceof HttpException) throw error;
      this.logger.error(`Falha ao calcular a transferência de ${data}: ${(error as Error)?.message}`, (error as Error)?.stack);
      throw new HttpException({ error: 'Não foi possível calcular os valores da transferência.' }, HttpStatus.INTERNAL_SERVER_ERROR);
    }

    const { ciclo, contas } = calculo;
    if (autor !== 'job' && ciclo.dataPagamento < hoje) {
      throw recusar(`A data de pagamento do ciclo (${ciclo.dataPagamento}) já passou; a diferença entra no próximo ciclo.`);
    }

    const comValor = CONTAS_TRANSFERENCIA.filter((conta) => contas[conta].aTransferir > 0);
    if (comValor.length === 0) {
      throw recusar('Não há valor a transferir neste ciclo.');
    }

    const ids = comValor.map((conta) => PAGADOR_ID_POR_CONTA[conta]);
    const destinos = new Set((await this.repository.pagadores(ids)).map((p) => p.id));
    const faltando = ids.filter((id) => !destinos.has(id));
    if (faltando.length > 0) {
      throw recusar(`Conta de destino não cadastrada (pagador ${faltando.join(', ')}).`);
    }

    const novo: NovoPreparo = {
      cicloInicio: ciclo.dataInicio,
      cicloFim: ciclo.dataFim,
      dataPagamento: ciclo.dataPagamento,
      origem: autor === 'job' ? 'job' : 'manual',
      preparadoPor: autor === 'job' ? null : autor.userId,
      transferencias: comValor.map((conta) => ({ conta, pagadorDestinoId: PAGADOR_ID_POR_CONTA[conta], parcelas: contas[conta].parcelas })),
    };
    const id = await this.repository.gravarPreparo(novo);
    this.logger.log(`Transferência Arrecadação preparada: ciclo ${ciclo.dataInicio}, preparo ${id}, contas ${comValor.join(', ')}.`);
    return this.repository.preparoPorId(id);
  }

  /** "Limpar preparo": cancels a preparo still waiting for approval; one already sent or cancelled answers 409. */
  async limpar(id: number, autor: { userId: number }): Promise<PreparoRegistro | null> {
    const situacao = await this.repository.limpar(id, autor.userId);
    if (situacao === null) {
      throw new HttpException({ error: 'Preparo não encontrado.' }, HttpStatus.NOT_FOUND);
    }
    if (situacao !== 'aguardandoAprovacao') {
      throw new HttpException({ error: `O preparo está ${situacao} e não pode ser limpo.` }, HttpStatus.CONFLICT);
    }
    this.logger.log(`Transferência Arrecadação: preparo ${id} limpo pelo usuário ${autor.userId}.`);
    return this.repository.preparoPorId(id);
  }

  /** Called by the job: prepares the cycle that has ended and is still unpaid; a 422 is only logged (ARR-13, 18, 19). */
  async prepararAutomatico(hoje: string = hojeEmBrasilia()): Promise<void> {
    const ciclo = cicloParaPreparoAutomatico(hoje);
    if (!ciclo) return;
    try {
      await this.preparar(ciclo.dataInicio, 'job', hoje);
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() === HttpStatus.UNPROCESSABLE_ENTITY) {
        this.logger.warn(`Transferência Arrecadação do ciclo ${ciclo.dataInicio} não preparada: ${JSON.stringify(error.getResponse())}`);
        return;
      }
      throw error;
    }
  }
}
