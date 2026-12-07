import { ApiProperty } from '@nestjs/swagger';
import { IsDateString, IsNotEmpty, IsNumberString, IsOptional } from 'class-validator';

export class PagamentoPendenteConsultaDto {
  @ApiProperty()
  @IsNotEmpty()
  @IsDateString()
  dataInicio: string;

  @ApiProperty()
  @IsNotEmpty()
  @IsDateString()
  dataFim: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsNumberString({ no_symbols: true })
  userId?: string;
}
