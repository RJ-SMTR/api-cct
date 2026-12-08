import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsInt } from 'class-validator';

export class SalvarPermissaoTelaDto {
  /** Ids dos perfis com acesso à tela (o Admin Master TI sempre tem). */
  @ApiProperty({ type: [Number], example: [0, 1] })
  @IsArray()
  @ArrayMaxSize(20)
  @IsInt({ each: true })
  perfis: number[];
}
