import { Body, Controller, Delete, Get, Param, Put, Req, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from 'src/roles/roles.decorator';
import { RoleEnum } from 'src/roles/roles.enum';
import { RolesGuard } from 'src/roles/roles.guard';
import { SalvarPermissaoTelaDto } from './dto/salvar-permissao-tela.dto';
import { PermissaoTelaService } from './permissao-tela.service';

/** Acessos por tela. Todo usuário logado lê (o app monta o menu); só o Admin Master TI altera. */
@ApiTags('PermissaoTelas')
@ApiBearerAuth()
@Controller({ path: 'permissao-telas', version: '1' })
export class PermissaoTelaController {
  constructor(private readonly service: PermissaoTelaService) {}

  @Get()
  @UseGuards(AuthGuard('jwt'))
  consultar() {
    return this.service.consultar();
  }

  @Put(':tela')
  @Roles(RoleEnum.master_ti)
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  salvar(@Param('tela') tela: string, @Body() body: SalvarPermissaoTelaDto, @Req() req: any) {
    return this.service.salvar(tela, body.perfis, Number(req.user.id));
  }

  @Delete(':tela')
  @Roles(RoleEnum.master_ti)
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  restaurar(@Param('tela') tela: string, @Req() req: any) {
    return this.service.restaurarPadrao(tela, Number(req.user.id));
  }
}
