import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { CicloPagamento } from 'src/antifraud/ciclo-pagamento';
import { centavos } from '../novo-remessa/service/desconto-consorcio.utils';
import { ProximoPagamentoService } from '../novo-remessa/service/proximo-pagamento.service';
import { cicloDoDia, hojeEmBrasilia } from '../novo-remessa/service/proximo-pagamento.utils';
import { TransferenciaArrecadacaoRepository } from './transferencia-arrecadacao.repository';
import { ContaCalculada, ContaTransferencia, ValoresCiclo, calcularConta, ciclosAnteriores, valorRotativoCentavos } from './transferencia-arrecadacao.utils';

export interface CalculoCiclo {
  ciclo: CicloPagamento;
  contas: Record<ContaTransferencia, ContaCalculada>;
}

/** What one cycle needs in each account, in cents. */
interface NecessarioCiclo {
  ciclo: CicloPagamento;
  bilhetagem: number;
  rotativo: number;
}

function validarData(data: string): void {
  const dia = new Date(`${data}T00:00:00.000Z`);
  const valida = /^\d{4}-\d{2}-\d{2}$/.test(data) && !Number.isNaN(dia.getTime()) && dia.toISOString().slice(0, 10) === data;
  if (!valida) {
    throw new HttpException({ error: 'data inválida: use uma data real no formato YYYY-MM-DD.' }, HttpStatus.BAD_REQUEST);
  }
}

/** Amounts the Arrecadação account must send to Bilhetagem and Rotativo for a cycle (ARR-05..09, ARR-50, ARR-51). */
@Injectable()
export class TransferenciaCalculoService {
  constructor(private readonly proximoPagamentoService: ProximoPagamentoService, private readonly repository: TransferenciaArrecadacaoRepository) {}

  /** `data`: any day of the cycle; `hoje`: Brasília day used to pick the earlier cycles already paid. */
  async calcular(data: string, hoje: string = hojeEmBrasilia()): Promise<CalculoCiclo> {
    validarData(data);
    const atual = await this.necessario(data);

    const primeiro = await this.repository.primeiroCicloRegistrado();
    const candidatos = primeiro ? ciclosAnteriores(atual.ciclo).filter((c) => c.dataInicio >= primeiro) : [];
    const anteriores = (await Promise.all(candidatos.map((c) => this.necessario(c.dataInicio)))).filter((c) => c.ciclo.dataPagamento < hoje);

    const inicios = [atual, ...anteriores].map((c) => c.ciclo.dataInicio);
    const contas = {} as Record<ContaTransferencia, ContaCalculada>;
    for (const conta of ['bilhetagem', 'rotativo'] as const) {
      const transferido = await this.repository.jaTransferidoPorCiclo(conta, inicios);
      const valores = (c: NecessarioCiclo): ValoresCiclo => ({
        cicloInicio: c.ciclo.dataInicio,
        necessario: c[conta],
        jaTransferido: transferido.get(c.ciclo.dataInicio) ?? 0,
      });
      contas[conta] = calcularConta({ ciclo: valores(atual), anteriores: anteriores.map(valores) });
    }
    return { ciclo: atual.ciclo, contas };
  }

  private async necessario(data: string): Promise<NecessarioCiclo> {
    const ciclo = cicloDoDia(data);
    const [proximo, linhas] = await Promise.all([
      this.proximoPagamentoService.proximoPagamento({ data }),
      this.repository.linhasGuardador(ciclo.dataInicio, ciclo.dataFim),
    ]);
    const bilhetagem = proximo.contas.find((c) => c.conta === 'bilhetagem')?.totalComDesconto ?? 0;
    return {
      ciclo: { ...ciclo, dataPagamento: proximo.dataPagamento },
      bilhetagem: centavos(bilhetagem),
      rotativo: valorRotativoCentavos(linhas),
    };
  }
}
