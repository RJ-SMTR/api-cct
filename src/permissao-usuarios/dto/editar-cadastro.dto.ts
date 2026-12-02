import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsEmail, IsIn, IsInt, IsOptional, IsString, Matches, MaxLength, Min, MinLength } from 'class-validator';

const vazioParaNulo = ({ value }: { value: unknown }) => (typeof value === 'string' && value.trim() === '' ? null : value);
const soDigitos = ({ value }: { value: unknown }) => {
  if (typeof value !== 'string') return value;
  const digitos = value.replace(/\D/g, '');
  return digitos === '' ? null : digitos;
};

/** Campos do cadastro que o Admin Master TI pode editar. Campo ausente = não muda; texto vazio = limpa. */
export class EditarCadastroDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  nome?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @Transform(({ value }) => {
    const v = vazioParaNulo({ value });
    return typeof v === 'string' ? v.trim().toLowerCase() : v;
  })
  @IsEmail()
  @MaxLength(255)
  email?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @Transform(({ value }) => {
    const v = vazioParaNulo({ value });
    return typeof v === 'string' ? v.trim() : v;
  })
  @IsString()
  @MaxLength(30)
  phone?: string | null;

  @ApiPropertyOptional({ nullable: true, description: 'CPF (11 dígitos) ou CNPJ (14). A pontuação é removida.' })
  @IsOptional()
  @Transform(soDigitos)
  @Matches(/^(\d{11}|\d{14})$/, { message: 'CPF/CNPJ deve ter 11 ou 14 dígitos.' })
  cpfCnpj?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @Transform(({ value }) => {
    const v = vazioParaNulo({ value });
    return typeof v === 'string' ? v.trim() : v;
  })
  @IsString()
  @MaxLength(50)
  permitCode?: string | null;

  @ApiPropertyOptional({ description: 'true = status ativo; false = inativo.' })
  @IsOptional()
  @IsBoolean()
  ativo?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  bloqueado?: boolean;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @Transform(({ value }) => (value === '' ? null : value))
  @Type(() => Number)
  @IsInt()
  @Min(0)
  bankCode?: number | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @Transform(({ value }) => {
    const v = vazioParaNulo({ value });
    return typeof v === 'string' ? v.trim() : v;
  })
  @IsString()
  @MaxLength(5)
  bankAgency?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @Transform(({ value }) => {
    const v = vazioParaNulo({ value });
    return typeof v === 'string' ? v.trim() : v;
  })
  @IsString()
  @MaxLength(20)
  bankAccount?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @Transform(({ value }) => {
    const v = vazioParaNulo({ value });
    return typeof v === 'string' ? v.trim() : v;
  })
  @IsString()
  @MaxLength(2)
  bankAccountDigit?: string | null;

  @ApiPropertyOptional({ enum: ['corrente', 'poupanca'] })
  @IsOptional()
  @IsIn(['corrente', 'poupanca'])
  bankAccountType?: string;
}
