import { Injectable, CanActivate, ExecutionContext, Optional } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PermissaoTelaService } from 'src/permissao-telas/permissao-tela.service';
import { PERFIS_EDITAVEIS } from 'src/permissao-telas/telas';
import { RoleEnum } from './roles.enum';
import { TelasDaRota } from './telas.decorator';

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private reflector: Reflector, @Optional() private permissoes?: PermissaoTelaService) {}

  canActivate(context: ExecutionContext): boolean | Promise<boolean> {
    const roles = this.reflector.getAllAndOverride<number[]>('roles', [
      context.getClass(),
      context.getHandler(),
    ]);
    const request = context.switchToHttp().getRequest();
    const roleId = request.user?.role?.id;
    // Admin Master TI acessa qualquer rota protegida por role
    if (roleId === RoleEnum.master_ti) {
      return true;
    }
    const padrao = !roles?.length || roles.includes(roleId);

    const telas = this.reflector.getAllAndOverride<TelasDaRota>('telas', [context.getHandler(), context.getClass()]);
    if (!telas || !this.permissoes || !PERFIS_EDITAVEIS.includes(roleId)) {
      return padrao;
    }
    const chaves = typeof telas === 'function' ? telas(request) : telas;

    return this.permissoes.personalizadas().then((personalizadas) =>
      // Basta uma das telas que usam a rota liberar o perfil.
      chaves.some((chave) => personalizadas.get(chave)?.includes(roleId) ?? padrao),
    );
  }
}
