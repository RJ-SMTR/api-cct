import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Patch, Post, Put, Req, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from 'src/roles/roles.decorator';
import { RoleEnum } from 'src/roles/roles.enum';
import { RolesGuard } from 'src/roles/roles.guard';
import { Telas } from 'src/roles/telas.decorator';
import { AgendamentoPagamentoDto, AtivarAgendamentoDto, FeriadoDto } from '../dto/agendamento-pagamento.dto';
import { AgendamentoPagamentoService } from '../service/agendamento-pagamento.service';

/** Pagamentos > Configurações: por padrão só o Admin Master TI (a tela pode ser liberada em Permissão de Usuários). */
@ApiTags('AgendamentoPagamento')
@ApiBearerAuth()
@Controller({ path: 'pagamentos/configuracoes', version: '1' })
@Telas('pagamentos-configuracoes')
@Roles(RoleEnum.master_ti)
@UseGuards(AuthGuard('jwt'), RolesGuard)
export class AgendamentoPagamentoController {
  constructor(private readonly service: AgendamentoPagamentoService) {}

  @Get('agendamentos')
  listar() {
    return this.service.listar();
  }

  @Post('agendamentos')
  @HttpCode(HttpStatus.OK)
  criar(@Body() dto: AgendamentoPagamentoDto, @Req() req: any) {
    return this.service.criar(dto, Number(req.user.id));
  }

  /** Edita tipo, horário, recorrência e desconto de um agendamento existente. */
  @Put('agendamentos/:id')
  atualizar(@Param('id', ParseIntPipe) id: number, @Body() dto: AgendamentoPagamentoDto) {
    return this.service.atualizar(id, dto);
  }

  @Patch('agendamentos/:id')
  ativar(@Param('id', ParseIntPipe) id: number, @Body() dto: AtivarAgendamentoDto) {
    return this.service.ativar(id, dto.ativo);
  }

  @Delete('agendamentos/:id')
  excluir(@Param('id', ParseIntPipe) id: number) {
    return this.service.excluir(id);
  }

  /** Feriados em que o agendamento do Metrô não roda. */
  @Get('feriados')
  listarFeriados() {
    return this.service.listarFeriados();
  }

  @Post('feriados')
  @HttpCode(HttpStatus.OK)
  incluirFeriado(@Body() dto: FeriadoDto, @Req() req: any) {
    return this.service.incluirFeriado(dto.data, dto.descricao, Number(req.user.id));
  }

  @Delete('feriados/:data')
  excluirFeriado(@Param('data') data: string) {
    return this.service.excluirFeriado(data);
  }

  /** Últimos preparos feitos pelo agendador. */
  @Get('execucoes')
  execucoes() {
    return this.service.execucoes();
  }
}
