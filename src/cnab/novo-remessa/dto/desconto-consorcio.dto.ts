import { ApiProperty } from '@nestjs/swagger';
import { Allow } from 'class-validator';
import { EFEITOS_DESCONTO, EfeitoDesconto, FormaDesconto, FORMAS_DESCONTO } from '../service/desconto-consorcio.utils';

/**
 * The fields are validated in `DescontoConsorcioService`, which answers 400 with a message for the screen; the global
 * ValidationPipe would answer 422. `@Allow` only keeps them from being stripped.
 */
export class AlterarDescontoConsorcioDto {
  @ApiProperty({ enum: EFEITOS_DESCONTO, description: 'debito_a_parte: só para a Intersul' })
  @Allow()
  efeito: EfeitoDesconto;

  @ApiProperty({ enum: FORMAS_DESCONTO })
  @Allow()
  forma: FormaDesconto;

  @ApiProperty({ example: 5, description: 'Percentual ou valor em R$, com até 2 casas decimais' })
  @Allow()
  quantia: number;

  @ApiProperty({ example: 'Desconto judicial', maxLength: 200 })
  @Allow()
  descritivo: string;

  @ApiProperty({ example: '2026-12-18', description: 'Qualquer dia do primeiro ciclo de pagamento com o desconto' })
  @Allow()
  cicloInicio: string;

  @ApiProperty({ required: false, nullable: true, example: '2026-12-22', description: 'Qualquer dia do último ciclo com o desconto; vazio: sem fim' })
  @Allow()
  cicloFim?: string | null;
}

export class CriarDescontoConsorcioDto extends AlterarDescontoConsorcioDto {
  @ApiProperty({ example: 'Intersul' })
  @Allow()
  consorcio: string;
}

export class EncerrarDescontoConsorcioDto {
  @ApiProperty({ example: '2026-12-22', description: 'Qualquer dia do primeiro ciclo já sem o desconto' })
  @Allow()
  aPartirDe: string;
}
