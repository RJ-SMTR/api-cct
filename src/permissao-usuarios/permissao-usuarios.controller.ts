import { Body, Controller, Get, Param, ParseIntPipe, Patch, Query, Req, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from 'src/roles/roles.decorator';
import { RoleEnum } from 'src/roles/roles.enum';
import { RolesGuard } from 'src/roles/roles.guard';
import { AlterarPermissaoDto } from './dto/alterar-permissao.dto';
import { EditarCadastroDto } from './dto/editar-cadastro.dto';
import { PermissaoUsuariosService } from './permissao-usuarios.service';

/** Permissão de Usuários (Administração do Sistema): só a role Admin Master TI. */
@ApiTags('PermissaoUsuarios')
@ApiBearerAuth()
@Controller({ path: 'permissao-usuarios', version: '1' })
@Roles(RoleEnum.master_ti)
@UseGuards(AuthGuard('jwt'), RolesGuard)
export class PermissaoUsuariosController {
  constructor(private readonly service: PermissaoUsuariosService) {}

  @Get()
  listar(@Query() q: Record<string, string>, @Req() req: any) {
    return this.service.listar(
      {
        busca: q.busca?.slice(0, 100),
        roleId: q.roleId === undefined || q.roleId === '' ? undefined : Number(q.roleId),
        page: Number(q.page),
        pageSize: Number(q.pageSize),
      },
      Number(req.user.id),
    );
  }

  @Get('perfis')
  perfis(@Req() req: any) {
    return this.service.listarPerfis(Number(req.user.id));
  }

  @Get(':id')
  obter(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    return this.service.obterCadastro(id, Number(req.user.id));
  }

  @Patch(':id/cadastro')
  editarCadastro(@Param('id', ParseIntPipe) id: number, @Body() body: EditarCadastroDto, @Req() req: any) {
    return this.service.editarCadastro(id, body, Number(req.user.id));
  }

  @Patch(':id')
  alterar(@Param('id', ParseIntPipe) id: number, @Body() body: AlterarPermissaoDto, @Req() req: any) {
    return this.service.alterarPerfil(id, body.roleId, Number(req.user.id));
  }
}
