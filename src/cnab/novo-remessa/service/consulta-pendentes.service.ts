import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { formatDateISODate, getInicioDoDiaBrasilia } from 'src/utils/date-utils';
import { ConsultaPendentesRepository, ILinhaConsultaPendente } from '../repository/consulta-pendentes.repository';
import { FavorecidoPendenteRepository } from '../repository/favorecido-pendente.repository';
import { PagamentoPendenteConsultaDto } from '../dto/pagamento-pendente-consulta.dto';

export interface IConsultaPendentes {
  linhas: ILinhaConsultaPendente[];
  /** Por que o permissionário escolhido não pode ser preparado (bloqueado, sem conta...). */
  aviso: string | null;
}

/** Conferência das pendências antes do preparo. Só leitura. */
@Injectable()
export class ConsultaPendentesService {
  constructor(
    private readonly repository: ConsultaPendentesRepository,
    private readonly favorecidoRepository: FavorecidoPendenteRepository,
  ) {}

  async consultar(dto: PagamentoPendenteConsultaDto, gratuidade: boolean): Promise<IConsultaPendentes> {
    const dataInicio = dto.dataInicio.slice(0, 10);
    const dataFim = dto.dataFim.slice(0, 10);
    if (!(dataInicio <= dataFim)) {
      throw new HttpException({ error: 'Informe um período válido.' }, HttpStatus.BAD_REQUEST);
    }
    const userId = dto.userId ? Number(dto.userId) : undefined;
    const aviso = userId ? await this.motivoInapto(userId) : null;
    const linhas = gratuidade
      ? await this.repository.consultarGratuidade(dataInicio, dataFim, formatDateISODate(getInicioDoDiaBrasilia()), userId)
      : await this.repository.consultar(dataInicio, dataFim, userId);
    return { linhas, aviso };
  }

  private async motivoInapto(userId: number): Promise<string | null> {
    try {
      await this.favorecidoRepository.exigirApto(userId);
      return null;
    } catch (error) {
      if (error instanceof HttpException) {
        return (error.getResponse() as { error: string }).error;
      }
      throw error;
    }
  }
}
