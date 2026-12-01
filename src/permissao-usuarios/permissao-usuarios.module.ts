import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Role } from 'src/roles/entities/role.entity';
import { MailHistoryModule } from 'src/mail-history/mail-history.module';
import { User } from 'src/users/entities/user.entity';
import { PermissaoUsuariosController } from './permissao-usuarios.controller';
import { PermissaoUsuariosService } from './permissao-usuarios.service';

@Module({
  imports: [TypeOrmModule.forFeature([User, Role]), MailHistoryModule],
  controllers: [PermissaoUsuariosController],
  providers: [PermissaoUsuariosService],
})
export class PermissaoUsuariosModule {}
