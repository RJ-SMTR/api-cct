import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString } from 'class-validator';

export class PrepararTransferenciaDto {
  /** Any day of the cycle (`YYYY-MM-DD`); the service rejects a date that is not real with 400. */
  @ApiProperty({ example: '2026-12-21' })
  @IsString()
  @IsNotEmpty()
  data: string;
}
