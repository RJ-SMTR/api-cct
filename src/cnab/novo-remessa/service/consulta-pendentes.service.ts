import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { formatDateISODate, getInicioDoDiaBrasilia } from 'src/utils/date-utils';
import { ConsultaPendentesRepository, ILinhaConsultaPendente } from '../repository/consulta-pendentes.repository';
import { FavorecidoPendenteRepository } from '../repository/favorecido-pendente.repository';
import { PagamentoPendenteConsultaDto } from '../dto/pagamento-pendente-consulta.dto';
import type { TipoPendente } from '../repository/pagamento-pendente.repository';

export interface IConsultaPendentes {
  linhas: ILinhaConsultaPendente[];
  /** Por que a pessoa escolhida não pode ser preparada (bloqueada, sem conta...). */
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
    const { dataInicio, dataFim, userId } = this.filtro(dto);
    const aviso = userId ? await this.motivoInapto(userId) : null;
    const linhas = gratuidade
      ? await this.repository.consultarGratuidade(dataInicio, dataFim, formatDateISODate(getInicioDoDiaBrasilia()), userId)
      : await this.repository.consultar(dataInicio, dataFim, userId);
    return { linhas, aviso };
  }

  /** Guardadores: o que entra no preparo e, no período, o que está em aberto e fica de fora, com o motivo. */
  async consultarGuardadores(dto: PagamentoPendenteConsultaDto): Promise<IConsultaPendentes> {
    const { dataInicio, dataFim, userId } = this.filtro(dto);
    const aviso = userId ? await this.motivoInapto(userId, 'guardadores') : null;
    const hoje = formatDateISODate(getInicioDoDiaBrasilia());
    return { linhas: await this.repository.consultarGuardadores(dataInicio, dataFim, hoje, userId), aviso };
  }

  private filtro(dto: PagamentoPendenteConsultaDto) {
    const dataInicio = dto.dataInicio.slice(0, 10);
    const dataFim = dto.dataFim.slice(0, 10);
    if (!(dataInicio <= dataFim)) {
      throw new HttpException({ error: 'Informe um período válido.' }, HttpStatus.BAD_REQUEST);
    }
    return { dataInicio, dataFim, userId: dto.userId ? Number(dto.userId) : undefined };
  }

  private async motivoInapto(userId: number, tipo: TipoPendente = 'permissionarios'): Promise<string | null> {
    try {
      await this.favorecidoRepository.exigirApto(userId, tipo);
      return null;
    } catch (error) {
      if (error instanceof HttpException) {
        return (error.getResponse() as { error: string }).error;
      }
      throw error;
    }
  }
}
