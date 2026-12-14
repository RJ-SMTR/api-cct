import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsNotEmpty, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { CONTAS, ContaDashboard, SITUACOES, SituacaoDashboard } from '../service/dashboard-pagamentos.utils';
import { CONTAS_PROXIMO_PAGAMENTO, ContaProximoPagamento } from '../service/proximo-pagamento.utils';

const DATA_ISO = /^\d{4}-\d{2}-\d{2}$/;

export class DashboardPagamentosResumoQueryDto {
  @ApiProperty({ description: 'Primeira data de pagamento (YYYY-MM-DD)', example: '2026-09-01' })
  @Matches(DATA_ISO, { message: 'dataInicio deve estar no formato YYYY-MM-DD' })
  dataInicio: string;

  @ApiProperty({ description: 'Última data de pagamento (YYYY-MM-DD)', example: '2026-09-30' })
  @Matches(DATA_ISO, { message: 'dataFim deve estar no formato YYYY-MM-DD' })
  dataFim: string;
}

export class DashboardPagamentosDetalheQueryDto extends DashboardPagamentosResumoQueryDto {
  @ApiProperty({ enum: CONTAS })
  @IsIn(CONTAS)
  conta: ContaDashboard;

  @ApiPropertyOptional({ description: 'Consórcio, modal ou grupo (ex.: VLT, STPL, Guardador, Pagamento único); vários separados por vírgula' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  grupo?: string;

  @ApiPropertyOptional({ enum: SITUACOES })
  @IsOptional()
  @IsIn(SITUACOES)
  situacao?: SituacaoDashboard;

  @ApiPropertyOptional({ description: 'Código do motivo (ocorrência do banco ou etapa), como devolvido no resumo' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  motivo?: string;

  @ApiPropertyOptional({ description: 'Favorecido: parte do nome ou do CPF/CNPJ (mínimo 2 caracteres)' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  busca?: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: 50, maximum: 200 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  pageSize?: number;
}

export class ProximoPagamentoQueryDto {
  @ApiPropertyOptional({ description: 'Qualquer dia do ciclo desejado (YYYY-MM-DD). Sem ele, mostra o próximo pagamento pendente.', example: '2026-11-19' })
  @IsOptional()
  @Matches(DATA_ISO, { message: 'data deve estar no formato YYYY-MM-DD' })
  data?: string;

  @ApiPropertyOptional({ description: 'Data de hoje do cliente (YYYY-MM-DD), usada sem `data`. Padrão: data de Brasília.', example: '2026-11-21' })
  @IsOptional()
  @Matches(DATA_ISO, { message: 'hoje deve estar no formato YYYY-MM-DD' })
  hoje?: string;
}

export class DescontoGrupoPagamentoDto {
  @ApiProperty({ description: 'Qualquer dia do ciclo editado (YYYY-MM-DD). O desconto vale a partir desse ciclo.', example: '2026-12-07' })
  @Matches(DATA_ISO, { message: 'data deve estar no formato YYYY-MM-DD' })
  data: string;

  @ApiProperty({ enum: CONTAS_PROXIMO_PAGAMENTO, example: 'bilhetagem' })
  @IsIn(CONTAS_PROXIMO_PAGAMENTO as readonly string[])
  conta: ContaProximoPagamento;

  @ApiProperty({ description: 'Consórcio/modal, como aparece no "Próximo pagamento"', example: 'Intersul' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  grupo: string;

  @ApiProperty({ description: 'Valor final do consórcio/modal neste ciclo, já com o desconto (R$)', example: 95000 })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2, allowNaN: false, allowInfinity: false })
  @Min(0)
  valorFinal: number;
}
