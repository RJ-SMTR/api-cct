import { Global, Module } from '@nestjs/common';
import { PermissaoTelaController } from './permissao-tela.controller';
import { PermissaoTelaService } from './permissao-tela.service';

/** Global porque o RolesGuard, usado em vários módulos, consulta as permissões de telas. */
@Global()
@Module({
  controllers: [PermissaoTelaController],
  providers: [PermissaoTelaService],
  exports: [PermissaoTelaService],
})
export class PermissaoTelaModule {}
