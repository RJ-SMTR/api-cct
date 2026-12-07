import { ApiProperty } from '@nestjs/swagger';
import { IsInt, IsOptional, Min } from 'class-validator';
import { PagamentoConsorcioPrepararDto } from './pagamento-consorcio-preparar.dto';

export class PagamentoPendentePrepararDto extends PagamentoConsorcioPrepararDto {
  /** Prepara só as pendências deste permissionário ou guardador. Sem ele, prepara as de todos. */
  @ApiProperty({ required: false })
  @IsOptional()
  @IsInt()
  @Min(1)
  userId?: number;
}
