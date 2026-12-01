import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Role } from 'src/roles/entities/role.entity';
import { User } from 'src/users/entities/user.entity';
import { PermissaoUsuariosController } from './permissao-usuarios.controller';
import { PermissaoUsuariosService } from './permissao-usuarios.service';

@Module({
  imports: [TypeOrmModule.forFeature([User, Role])],
  controllers: [PermissaoUsuariosController],
  providers: [PermissaoUsuariosService],
})
export class PermissaoUsuariosModule {}
