import { ApiProperty } from '@nestjs/swagger';
import { ArrayUnique, IsArray, IsDateString, IsInt, IsNotEmpty, IsOptional } from 'class-validator';

export class PagamentoUnicoPrepararDto {
  @ApiProperty({ example: '2026-11-10' })
  @IsNotEmpty()
  @IsDateString()
  dataInicio: string;

  @ApiProperty({ example: '2026-11-10' })
  @IsNotEmpty()
  @IsDateString()
  dataFim: string;

  /** Ids de `ordem_pagamento_unico` rejeitados que devem ter uma nova tentativa. */
  @ApiProperty({ required: false, type: [Number] })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsInt({ each: true })
  rejeitados?: number[];
}
