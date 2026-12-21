import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Roles } from 'src/roles/roles.decorator';
import { RoleEnum } from 'src/roles/roles.enum';
import { RolesGuard } from 'src/roles/roles.guard';
import { Telas } from 'src/roles/telas.decorator';
import { PrepararTransferenciaDto } from './dto/preparar-transferencia.dto';
import { TransferenciaAprovacaoService } from './transferencia-aprovacao.service';
import { TransferenciaConsultaService } from './transferencia-consulta.service';
import { TransferenciaPreparoService } from './transferencia-preparo.service';

/**
 * Pagamentos > Transferência Arrecadação (ADR 0026). By default only Admin Master TI; the screen may be granted in
 * Permissão de Usuários, but approving still requires Admin Master or Admin Master TI (checked in the service).
 */
@ApiTags('TransferenciaArrecadacao')
@ApiBearerAuth()
@Controller({ path: 'pagamentos/transferencia-arrecadacao', version: '1' })
@Telas('pagamentos-transferencia-arrecadacao')
@Roles(RoleEnum.master_ti)
@UseGuards(AuthGuard('jwt'), RolesGuard)
export class TransferenciaArrecadacaoController {
  constructor(
    private readonly consultaService: TransferenciaConsultaService,
    private readonly preparoService: TransferenciaPreparoService,
    private readonly aprovacaoService: TransferenciaAprovacaoService,
  ) {}

  @Get()
  @ApiQuery({ name: 'data', required: false, description: 'Any day of the cycle (YYYY-MM-DD). Default: today.' })
  consultar(@Query('data') data?: string) {
    return this.consultaService.consultar(data);
  }

  @Get('detalhamento')
  @ApiQuery({ name: 'data', required: false, description: 'Any day of the cycle (YYYY-MM-DD). Default: today.' })
  detalhamento(@Query('data') data?: string) {
    return this.consultaService.detalhamento(data);
  }

  @Get('historico')
  historico() {
    return this.consultaService.historico();
  }

  @Post('preparos')
  @HttpCode(HttpStatus.OK)
  preparar(@Body() dto: PrepararTransferenciaDto, @Req() req: any) {
    return this.preparoService.preparar(dto.data, { userId: Number(req.user.id) });
  }

  @Post('preparos/:id/limpar')
  @HttpCode(HttpStatus.OK)
  limpar(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    return this.preparoService.limpar(id, { userId: Number(req.user.id) });
  }

  @Post('preparos/:id/aprovar')
  @HttpCode(HttpStatus.OK)
  aprovar(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    return this.aprovacaoService.aprovar(id, { userId: Number(req.user.id), roleId: Number(req.user.role?.id) });
  }
}
