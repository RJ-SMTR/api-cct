import { ApiProperty } from '@nestjs/swagger';
import { IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, Matches, MaxLength, Min } from 'class-validator';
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

  /** Só guardadores: abate os pagamentos indevidos no preparo. Sem informar, não desconta. */
  @ApiProperty({ required: false })
  @IsOptional()
  @IsBoolean()
  descontarIndevido?: boolean;

  /** Máximo, em R$, descontado de cada indevido por preparo (padrão 100). */
  @ApiProperty({ required: false, default: 100 })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  valorDescontoIndevido?: number;
}

export class FeriadoDto {
  @ApiProperty({ example: '2026-12-25' })
  @Matches(DATA_VALIDA)
  data: string;

  @ApiProperty({ required: false, example: 'Natal' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  descricao?: string;
}

export class AtivarAgendamentoDto {
  @ApiProperty()
  @IsBoolean()
  ativo: boolean;
}
