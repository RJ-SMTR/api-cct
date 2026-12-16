import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { CicloPagamento } from 'src/antifraud/ciclo-pagamento';
import { DescontoConsorcioRepository } from '../repository/desconto-consorcio.repository';
import { ProximoPagamentoRepository } from '../repository/proximo-pagamento.repository';
import { PAGADOR_ID_POR_CONTA } from './dashboard-pagamentos.utils';
import { CONTAS_PROXIMO_PAGAMENTO, ContaProximoPagamentoResposta, SituacaoPagamentoCiclo, cicloDoDia, ciclosCandidatos, escolherCiclo, hojeEmBrasilia, montarContas, somarDias } from './proximo-pagamento.utils';

export interface ProximoPagamentoFiltro {
  /** Any day of the wanted cycle (`YYYY-MM-DD`). */
  data?: string;
  /** Client's today (`YYYY-MM-DD`), used only without `data` to pick the pending payment. Default: Brasília. */
  hoje?: string;
}

export interface ProximoPagamentoResposta {
  ciclo: { dataInicio: string; dataFim: string };
  dataPagamento: string;
  /** `opa`: date written on the cycle's OPAs; `prevista`: computed, because the cycle has no OPA yet. */
  origemDataPagamento: 'opa' | 'prevista';
  dataPagamentoCalculada: string;
  remetido: boolean;
  /** A day of the previous / next cycle, for navigation. */
  cicloAnterior: string;
  cicloSeguinte: string;
  contas: ContaProximoPagamentoResposta[];
  geradoEm: string;
}

function validarData(valor: string | undefined, campo: string): void {
  if (valor === undefined) return;
  const data = new Date(`${valor}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(valor) || Number.isNaN(data.getTime()) || data.toISOString().slice(0, 10) !== valor) {
    throw new HttpException({ error: `${campo} inválida: use uma data real no formato YYYY-MM-DD.` }, HttpStatus.BAD_REQUEST);
  }
}

/** How much each paying account (Bilhetagem, CETT) needs for a cycle's payment. */
@Injectable()
export class ProximoPagamentoService {
  constructor(private readonly proximoPagamentoRepository: ProximoPagamentoRepository, private readonly descontoRepository: DescontoConsorcioRepository) {}

  async proximoPagamento(filtro: ProximoPagamentoFiltro): Promise<ProximoPagamentoResposta> {
    validarData(filtro.data, 'data');
    validarData(filtro.hoje, 'hoje');

    const { ciclo, situacao } = await this.escolher(filtro);
    const filtroCiclo = { dataInicio: ciclo.dataInicio, dataFim: ciclo.dataFim };
    const [linhas, pagadores, descontos, valores, aplicados] = await Promise.all([
      this.proximoPagamentoRepository.valoresDoCiclo(filtroCiclo),
      this.proximoPagamentoRepository.pagadores(CONTAS_PROXIMO_PAGAMENTO.map((conta) => PAGADOR_ID_POR_CONTA[conta])),
      this.descontoRepository.vigentes(ciclo.dataInicio),
      this.proximoPagamentoRepository.preparadoPorConsorcio(filtroCiclo),
      this.descontoRepository.aplicadosDoCiclo(ciclo.dataInicio),
    ]);

    return {
      ciclo: filtroCiclo,
      dataPagamento: situacao.dataPagamento ?? ciclo.dataPagamento,
      origemDataPagamento: situacao.dataPagamento ? 'opa' : 'prevista',
      dataPagamentoCalculada: ciclo.dataPagamento,
      remetido: situacao.remetido,
      cicloAnterior: somarDias(ciclo.dataInicio, -1),
      cicloSeguinte: somarDias(ciclo.dataFim, 1),
      contas: montarContas(linhas, pagadores, descontos, { valores, aplicados }),
      geradoEm: new Date().toISOString(),
    };
  }

  /** With `data`: that day's cycle. Without: the first pending payment between the previous and the current cycle. */
  private async escolher(filtro: ProximoPagamentoFiltro): Promise<{ ciclo: CicloPagamento; situacao: SituacaoPagamentoCiclo }> {
    if (filtro.data) {
      const ciclo = cicloDoDia(filtro.data);
      return { ciclo, situacao: await this.proximoPagamentoRepository.situacaoDoCiclo(ciclo) };
    }
    const hoje = filtro.hoje ?? hojeEmBrasilia();
    const { anterior, atual } = ciclosCandidatos(hoje);
    const situacaoAnterior = await this.proximoPagamentoRepository.situacaoDoCiclo(anterior);
    if (escolherCiclo(hoje, situacaoAnterior) === 'anterior') {
      return { ciclo: anterior, situacao: situacaoAnterior };
    }
    return { ciclo: atual, situacao: await this.proximoPagamentoRepository.situacaoDoCiclo(atual) };
  }
}
