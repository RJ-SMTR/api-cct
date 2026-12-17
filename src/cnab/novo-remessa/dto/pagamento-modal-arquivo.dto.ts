import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsOptional } from 'class-validator';
import { PagamentoConsorcioEnviarBancoDto } from './pagamento-consorcio-enviar-banco.dto';
import { PagamentoRenovarNsaDto } from './pagamento-renovar-nsa.dto';

/** Qual arquivo dos modais: o normal ou o de gratuidade. Sem informar, o do último preparo. */
export class PagamentoModalArquivoDto {
  @ApiProperty({ required: false })
  @IsOptional()
  @IsBoolean()
  gratuidade?: boolean;
}

export class PagamentoModalEnviarBancoDto extends PagamentoConsorcioEnviarBancoDto {
  @ApiProperty({ required: false })
  @IsOptional()
  @IsBoolean()
  gratuidade?: boolean;
}

export class PagamentoModalRenovarNsaDto extends PagamentoRenovarNsaDto {
  @ApiProperty({ required: false })
  @IsOptional()
  @IsBoolean()
  gratuidade?: boolean;
}
