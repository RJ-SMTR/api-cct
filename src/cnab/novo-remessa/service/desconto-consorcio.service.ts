import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { AlterarDescontoConsorcioDto, CriarDescontoConsorcioDto, EncerrarDescontoConsorcioDto } from '../dto/desconto-consorcio.dto';
import { DescontoConsorcioRepository, VersaoDesconto } from '../repository/desconto-consorcio.repository';
import { CONSORCIOS_BILHETAGEM } from './dashboard-pagamentos.utils';
import { EFEITOS_DESCONTO, FORMAS_DESCONTO } from './desconto-consorcio.utils';
import { cicloDoDia, hojeEmBrasilia } from './proximo-pagamento.utils';

export type SituacaoDesconto = 'vigente' | 'programado' | 'encerrado';

export type DescontoResposta = Omit<VersaoDesconto, 'quantia'> & { quantia: number };

/** Newest version of a discount, which may only start in a later cycle. */
export interface DescontoListado extends DescontoResposta {
  situacao: SituacaoDesconto;
  /** Version valid in the current cycle. */
  vigente: DescontoResposta | null;
}

/** Only Intersul has part of the payment debited separately by the bank (ADR 0024). */
const CONSORCIO_COM_DEBITO_A_PARTE = 'Intersul';
/** Consórcios que aceitam desconto: os da conta Bilhetagem (inclui JAE) e o Metrô, que tem arquivo próprio mas o mesmo preparo. */
const CONSORCIOS_COM_DESCONTO = [...CONSORCIOS_BILHETAGEM, 'Metrô'];
const TAMANHO_DESCRITIVO = 200;
/** First amount that does not fit `numeric(14,2)`. */
const LIMITE_VALOR = 1e12;

const erro = (mensagem: string, status = HttpStatus.BAD_REQUEST) => new HttpException({ error: mensagem }, status);

const resposta = (versao: VersaoDesconto): DescontoResposta => ({ ...versao, quantia: Number(versao.quantia) });

/** Payment cycle of a day sent by the screen. */
function lerCiclo(dia: unknown, campo: string) {
  const data = typeof dia === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dia) ? new Date(`${dia}T12:00:00.000Z`) : null;
  if (!data || isNaN(data.getTime()) || data.toISOString().slice(0, 10) !== dia) throw erro(`${campo}: informe uma data válida (AAAA-MM-DD).`);
  return cicloDoDia(dia as string);
}

/** Discounts by consortium (Pagamentos > Descontos). Changes and endings are new versions, valid from a cycle on. */
@Injectable()
export class DescontoConsorcioService {
  constructor(private readonly repository: DescontoConsorcioRepository) {}

  async listar(): Promise<DescontoListado[]> {
    const cicloAtual = cicloDoDia(hojeEmBrasilia()).dataInicio;
    const [ultimas, vigentes] = await Promise.all([this.repository.ultimasVersoes(), this.repository.vigentes(cicloAtual)]);
    const lista: DescontoListado[] = [];
    for (const ultima of ultimas) {
      const vigente = vigentes.find((v) => v.descontoId === ultima.descontoId);
      const situacao = vigente ? 'vigente' : (await this.temCicloFuturo(ultima, cicloAtual)) ? 'programado' : 'encerrado';
      lista.push({ ...resposta(ultima), situacao, vigente: vigente ? resposta(vigente) : null });
    }
    return lista;
  }

  /** An ending scheduled for later does not cancel the future cycles before it. */
  private async temCicloFuturo(ultima: VersaoDesconto, cicloAtual: string) {
    if (ultima.cicloInicio <= cicloAtual) return false;
    if (!ultima.encerrado) return true;
    return (await this.repository.versoes(ultima.descontoId)).some((v) => !v.encerrado && v.cicloInicio > cicloAtual && v.cicloInicio < ultima.cicloInicio);
  }

  async historico(descontoId: number): Promise<DescontoResposta[]> {
    return (await this.versoesOuErro(descontoId)).map(resposta);
  }

  async criar(dto: CriarDescontoConsorcioDto, usuarioId: number): Promise<DescontoResposta> {
    const { dados, fimDoUltimoCiclo } = this.validar(dto.consorcio, dto);
    await this.garantirNaoEnviado(dto.consorcio, dados.cicloInicio, fimDoUltimoCiclo);
    return resposta(await this.repository.inserir({ descontoId: null, ...dados, encerrado: false, usuarioId }));
  }

  /** The consortium does not change: another consortium is another discount. */
  async alterar(descontoId: number, dto: AlterarDescontoConsorcioDto, usuarioId: number): Promise<DescontoResposta> {
    const atual = await this.atualNaoEncerrado(descontoId);
    const { dados } = this.validar(atual.consorcio, dto);
    // The new version replaces the previous one in every later cycle, even after its own last cycle.
    await this.garantirNaoEnviado(atual.consorcio, dados.cicloInicio, null);
    return resposta(await this.repository.inserir({ descontoId, ...dados, encerrado: false, usuarioId }));
  }

  async encerrar(descontoId: number, dto: EncerrarDescontoConsorcioDto, usuarioId: number): Promise<DescontoResposta> {
    const { consorcio, efeito, forma, quantia, descritivo } = await this.atualNaoEncerrado(descontoId);
    const cicloInicio = lerCiclo(dto.aPartirDe, 'Encerrar a partir de').dataInicio;
    await this.garantirNaoEnviado(consorcio, cicloInicio, null);
    return resposta(await this.repository.inserir({ descontoId, consorcio, efeito, forma, quantia, descritivo, cicloInicio, cicloFim: null, encerrado: true, usuarioId }));
  }

  private validar(consorcio: string, dto: AlterarDescontoConsorcioDto) {
    const { efeito, forma, quantia } = dto;
    if (!CONSORCIOS_COM_DESCONTO.includes(consorcio)) throw erro('Consórcio inválido.');
    if (!EFEITOS_DESCONTO.includes(efeito)) throw erro('Efeito do desconto inválido.');
    if (efeito === 'debito_a_parte' && consorcio !== CONSORCIO_COM_DEBITO_A_PARTE) throw erro(`"Débito à parte" só vale para a ${CONSORCIO_COM_DEBITO_A_PARTE}.`);
    if (!FORMAS_DESCONTO.includes(forma)) throw erro('Informe se o desconto é por percentual ou por valor.');
    if (typeof quantia !== 'number' || !Number.isFinite(quantia) || Number(quantia.toFixed(2)) !== quantia) throw erro('A quantia deve ser um número com até 2 casas decimais.');
    if (forma === 'percentual' && !(quantia > 0 && quantia < 100)) throw erro('O percentual deve ser maior que 0 e menor que 100.');
    if (forma === 'valor' && !(quantia >= 0.01 && quantia < LIMITE_VALOR)) throw erro('O valor deve ser de pelo menos R$ 0,01 e menor que R$ 1 trilhão.');
    const descritivo = typeof dto.descritivo === 'string' ? dto.descritivo.trim() : '';
    if (!descritivo || descritivo.length > TAMANHO_DESCRITIVO) throw erro(`Informe um descritivo de até ${TAMANHO_DESCRITIVO} caracteres.`);

    const inicio = lerCiclo(dto.cicloInicio, 'Ciclo inicial');
    const fim = dto.cicloFim ? lerCiclo(dto.cicloFim, 'Ciclo final') : null;
    if (fim && fim.dataInicio < inicio.dataInicio) throw erro('O ciclo final não pode ser anterior ao inicial.');
    return {
      dados: { consorcio, efeito, forma, quantia, descritivo, cicloInicio: inicio.dataInicio, cicloFim: fim?.dataInicio ?? null },
      fimDoUltimoCiclo: fim?.dataFim ?? null,
    };
  }

  private async garantirNaoEnviado(consorcio: string, de: string, ate: string | null) {
    if (await this.repository.temPagamentoEnviado(consorcio, de, ate)) {
      throw erro(`O pagamento de ${consorcio} já foi enviado ao banco em um dos ciclos informados. Use um ciclo ainda não enviado.`, HttpStatus.CONFLICT);
    }
  }

  private async versoesOuErro(descontoId: number): Promise<VersaoDesconto[]> {
    const versoes = await this.repository.versoes(descontoId);
    if (!versoes.length) throw erro('Desconto não encontrado.', HttpStatus.NOT_FOUND);
    return versoes;
  }

  private async atualNaoEncerrado(descontoId: number): Promise<VersaoDesconto> {
    const [atual] = await this.versoesOuErro(descontoId);
    if (atual.encerrado) throw erro('Este desconto já foi encerrado. Cadastre um novo.');
    return atual;
  }
}
