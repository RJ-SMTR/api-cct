import { Injectable } from '@nestjs/common';
import { hojeEmBrasilia } from '../novo-remessa/service/proximo-pagamento.utils';
import { CalculoCiclo, DetalhamentoCiclo, TransferenciaCalculoService } from './transferencia-calculo.service';
import { PreparoRegistro, TransferenciaArrecadacaoRepository } from './transferencia-arrecadacao.repository';

export interface ConsultaTransferencia extends CalculoCiclo {
  /** Newest preparo of the cycle, whatever its state; null when the cycle was never prepared. */
  preparo: PreparoRegistro | null;
}

/** Reads for the Pagamentos > Transferência Arrecadação screen (ARR-05, ARR-10). */
@Injectable()
export class TransferenciaConsultaService {
  constructor(private readonly calculoService: TransferenciaCalculoService, private readonly repository: TransferenciaArrecadacaoRepository) {}

  /** Values of the cycle containing `data` (default: today in Brasília) and its current preparo. */
  async consultar(data?: string): Promise<ConsultaTransferencia> {
    const calculo = await this.calculoService.calcular(data ?? hojeEmBrasilia());
    return { ...calculo, preparo: await this.repository.preparoAtual(calculo.ciclo.dataInicio) };
  }

  /** What adds up to the "necessário" of each account in the cycle containing `data` (default: today in Brasília). */
  detalhamento(data?: string): Promise<DetalhamentoCiclo> {
    return this.calculoService.detalhar(data ?? hojeEmBrasilia());
  }

  historico(): Promise<PreparoRegistro[]> {
    return this.repository.historico();
  }
}
