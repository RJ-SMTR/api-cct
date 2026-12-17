import { ApiProperty } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';
import { PagamentoConsorcioEnviarBancoDto } from './pagamento-consorcio-enviar-banco.dto';

/** Qual arquivo: o do Metrô (consorcio = "Metrô") ou o dos demais consórcios. */
export class PagamentoConsorcioArquivoDto {
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  consorcio?: string;
}

export class PagamentoConsorcioEnviarArquivoDto extends PagamentoConsorcioEnviarBancoDto {
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  consorcio?: string;
}
