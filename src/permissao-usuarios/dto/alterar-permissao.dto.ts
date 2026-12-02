import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, Min } from 'class-validator';

export class AlterarPermissaoDto {
  @ApiProperty({ example: 1, description: 'Id do perfil (role) que o usuário passa a ter.' })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  roleId: number;
}
