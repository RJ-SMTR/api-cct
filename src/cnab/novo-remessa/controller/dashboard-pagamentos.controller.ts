import { Body, Controller, Get, HttpCode, HttpStatus, Put, Query, Request, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from 'src/roles/roles.decorator';
import { RoleEnum } from 'src/roles/roles.enum';
import { RolesGuard } from 'src/roles/roles.guard';
import { Telas } from 'src/roles/telas.decorator';
import { IRequest } from 'src/utils/interfaces/request.interface';
import { DashboardPagamentosDetalheQueryDto, DashboardPagamentosResumoQueryDto, DescontoGrupoPagamentoDto, ProximoPagamentoQueryDto } from '../dto/dashboard-pagamentos.dto';
import { DashboardPagamentosService } from '../service/dashboard-pagamentos.service';
import { ProximoPagamentoService } from '../service/proximo-pagamento.service';

@ApiTags('DashboardPagamentos')
@Controller({
  path: 'dashboard/pagamentos',
  version: '1',
})
@Telas('dashboard-pagamentos')
export class DashboardPagamentosController {
  constructor(
    private readonly dashboardPagamentosService: DashboardPagamentosService,
    private readonly proximoPagamentoService: ProximoPagamentoService,
  ) {}

  /** Conta Bilhetagem, Conta Rotativo e Conta CETT: pago, não pago e em aberto por consórcio/modal, com motivos. */
  @Get('resumo')
  @Roles(RoleEnum.master, RoleEnum.admin)
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  async resumo(@Query() query: DashboardPagamentosResumoQueryDto) {
    return this.dashboardPagamentosService.resumo({ dataInicio: query.dataInicio, dataFim: query.dataFim });
  }

  /** Pagamentos que compõem um ponto do gráfico (conta, grupo, situação e/ou motivo), paginados. */
  @Get('detalhe')
  @Roles(RoleEnum.master, RoleEnum.admin)
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  async detalhe(@Query() query: DashboardPagamentosDetalheQueryDto) {
    return this.dashboardPagamentosService.detalhe(query);
  }

  /** Ordens que compõem os pagamentos do filtro, sem paginação, para a exportação em Excel. */
  @Get('exportar')
  @Roles(RoleEnum.master, RoleEnum.admin)
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  async exportar(@Query() query: DashboardPagamentosDetalheQueryDto) {
    return this.dashboardPagamentosService.exportar(query);
  }

  /** Quanto as contas Bilhetagem e CETT precisam ter no próximo pagamento pendente (ou no ciclo de `data`), por consórcio/modal. */
  @Get('proximo-pagamento')
  @Roles(RoleEnum.master, RoleEnum.admin)
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  async proximoPagamento(@Query() query: ProximoPagamentoQueryDto) {
    return this.proximoPagamentoService.proximoPagamento({ data: query.data, hoje: query.hoje });
  }

  /** Grava o desconto de um consórcio/modal a partir do ciclo de `data` (histórico) e devolve o ciclo recalculado. */
  @Put('proximo-pagamento/desconto')
  @Roles(RoleEnum.master, RoleEnum.admin)
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  async salvarDesconto(@Body() body: DescontoGrupoPagamentoDto, @Request() request: IRequest) {
    const usuarioId = Number(request.user?.id);
    return this.proximoPagamentoService.salvarDesconto(body, Number.isFinite(usuarioId) && usuarioId > 0 ? usuarioId : null);
  }
}
