import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Post, Put, Req, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from 'src/roles/roles.decorator';
import { RoleEnum } from 'src/roles/roles.enum';
import { RolesGuard } from 'src/roles/roles.guard';
import { Telas } from 'src/roles/telas.decorator';
import { AlterarDescontoConsorcioDto, CriarDescontoConsorcioDto, EncerrarDescontoConsorcioDto } from '../dto/desconto-consorcio.dto';
import { DescontoConsorcioService } from '../service/desconto-consorcio.service';

/** Pagamentos > Descontos: por padrão só o Admin Master TI (a tela pode ser liberada em Permissão de Usuários). */
@ApiTags('DescontoConsorcio')
@ApiBearerAuth()
@Controller({ path: 'pagamentos/descontos', version: '1' })
@Telas('pagamentos-descontos')
@Roles(RoleEnum.master_ti)
@UseGuards(AuthGuard('jwt'), RolesGuard)
export class DescontoConsorcioController {
  constructor(private readonly service: DescontoConsorcioService) {}

  @Get()
  listar() {
    return this.service.listar();
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  criar(@Body() dto: CriarDescontoConsorcioDto, @Req() req: any) {
    return this.service.criar(dto, Number(req.user.id));
  }

  @Put(':id')
  alterar(@Param('id', ParseIntPipe) id: number, @Body() dto: AlterarDescontoConsorcioDto, @Req() req: any) {
    return this.service.alterar(id, dto, Number(req.user.id));
  }

  @Post(':id/encerrar')
  @HttpCode(HttpStatus.OK)
  encerrar(@Param('id', ParseIntPipe) id: number, @Body() dto: EncerrarDescontoConsorcioDto, @Req() req: any) {
    return this.service.encerrar(id, dto, Number(req.user.id));
  }

  /** Versões do desconto, da mais recente para a mais antiga. */
  @Get(':id/historico')
  historico(@Param('id', ParseIntPipe) id: number) {
    return this.service.historico(id);
  }
}
