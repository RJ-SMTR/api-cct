import { ApiProperty } from '@nestjs/swagger';
import { IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, Matches } from 'class-validator';
import { DATA_VALIDA, HORA_VALIDA, TIPOS_AGENDAMENTO, TipoAgendamento } from '../service/agendamento-pagamento.utils';

export class AgendamentoPagamentoDto {
  @ApiProperty({ enum: TIPOS_AGENDAMENTO })
  @IsIn(TIPOS_AGENDAMENTO as unknown as string[])
  tipo: TipoAgendamento;

  /** Horário de Brasília, HH:mm. */
  @ApiProperty({ example: '08:00' })
  @IsString()
  @Matches(HORA_VALIDA)
  hora: string;

  @ApiProperty()
  @IsBoolean()
  recorrente: boolean;

  /** Recorrente: dias da semana (2 = terça, 5 = sexta). */
  @ApiProperty({ required: false, type: [Number], example: [2, 5] })
  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  diasSemana?: number[];

  /** Não recorrente: a data da execução (YYYY-MM-DD), terça ou sexta. */
  @ApiProperty({ required: false, example: '2026-12-15' })
  @IsOptional()
  @Matches(DATA_VALIDA)
  data?: string;
}

export class AtivarAgendamentoDto {
  @ApiProperty()
  @IsBoolean()
  ativo: boolean;
}
