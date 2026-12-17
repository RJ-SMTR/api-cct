import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Req, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from 'src/roles/roles.decorator';
import { RoleEnum } from 'src/roles/roles.enum';
import { RolesGuard } from 'src/roles/roles.guard';
import { Telas } from 'src/roles/telas.decorator';
import { FeriadoDto } from '../dto/agendamento-pagamento.dto';
import { AgendamentoPagamentoService } from '../service/agendamento-pagamento.service';

/** Administração do Sistema > Feriados: valem para todos os pagamentos agendados. */
@ApiTags('Feriados')
@ApiBearerAuth()
@Controller({ path: 'administracao/feriados', version: '1' })
@Telas('feriados')
@Roles(RoleEnum.master_ti)
@UseGuards(AuthGuard('jwt'), RolesGuard)
export class FeriadoController {
  constructor(private readonly service: AgendamentoPagamentoService) {}

  @Get()
  listar() {
    return this.service.listarFeriados();
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  incluir(@Body() dto: FeriadoDto, @Req() req: any) {
    return this.service.incluirFeriado(dto.data, dto.descricao, Number(req.user.id));
  }

  @Delete(':data')
  excluir(@Param('data') data: string) {
    return this.service.excluirFeriado(data);
  }
}
