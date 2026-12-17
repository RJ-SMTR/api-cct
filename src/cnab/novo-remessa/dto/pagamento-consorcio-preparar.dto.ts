import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsDateString, IsNotEmpty, IsOptional, IsString } from 'class-validator';

export class PagamentoConsorcioPrepararDto {
  @ApiProperty()
  @IsNotEmpty()
  @IsDateString()
  dataInicio: string;

  @ApiProperty()
  @IsNotEmpty()
  @IsDateString()
  dataFim: string;

  /** Só usado por Modais: agrupa por "valorGratuidade" (pagador CETT) em vez do fluxo normal. */
  @ApiProperty({ required: false })
  @IsOptional()
  @IsBoolean()
  gratuidade?: boolean;

  /** Só usado por Consórcios: prepara o pagamento de um consórcio só. */
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  consorcio?: string;
}
