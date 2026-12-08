import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Query, Request, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from 'src/roles/roles.decorator';
import { RoleEnum } from 'src/roles/roles.enum';
import { RolesGuard } from 'src/roles/roles.guard';
import { Telas } from 'src/roles/telas.decorator';
import { parseFimDoDia, parseInicioDoDia } from 'src/utils/date-utils';
import { IRequest } from 'src/utils/interfaces/request.interface';
import { ParseNumberPipe } from 'src/utils/pipes/parse-number.pipe';
import { PagamentoConsorcioEnviarBancoDto } from '../dto/pagamento-consorcio-enviar-banco.dto';
import { PagamentoPendentePrepararDto } from '../dto/pagamento-pendente-preparar.dto';
import { PagamentoConsorcioValorBiDto } from '../dto/pagamento-consorcio-valor-bi.dto';
import { PagamentoPendenteGratuidadeService } from '../service/pagamento-pendente-gratuidade.service';
import { PagamentoPendenteConsultaDto } from '../dto/pagamento-pendente-consulta.dto';
import { ConsultaPendentesService } from '../service/consulta-pendentes.service';

/** Pendências de permissionários com a opção "Gratuidade": mesmos passos, pagos pelo pagador CETT. */
@ApiTags('PagamentoPendenteGratuidade')
@Controller({ path: 'pagamentos/pendentes-gratuidade', version: '1' })
@Roles(RoleEnum.master, RoleEnum.admin)
@UseGuards(AuthGuard('jwt'), RolesGuard)
@ApiBearerAuth()
@Telas('pendentes-permissionarios')
export class PagamentoPendenteGratuidadeController {
  constructor(private readonly service: PagamentoPendenteGratuidadeService, private readonly consultaService: ConsultaPendentesService) {}

  /** O que o preparo agruparia, sem gravar nada. */
  @Get('consulta')
  @HttpCode(HttpStatus.OK)
  async consulta(@Query() dto: PagamentoPendenteConsultaDto) {
    return this.consultaService.consultar(dto, true);
  }

  @Post('preparar')
  @HttpCode(HttpStatus.OK)
  preparar(@Body() dto: PagamentoPendentePrepararDto) {
    this.service.iniciarPreparacao(parseInicioDoDia(dto.dataInicio.slice(0, 10)), parseFimDoDia(dto.dataFim.slice(0, 10)), dto.userId);
    return { iniciado: true };
  }

  @Get('preparar/status')
  @HttpCode(HttpStatus.OK)
  statusPreparacao() {
    return this.service.getStatusPreparacao();
  }

  @Get('preparados')
  @HttpCode(HttpStatus.OK)
  async preparados() {
    return this.service.listarPreparados();
  }

  @Patch('valor-bi/:detalheAId')
  @HttpCode(HttpStatus.OK)
  async atualizarValorBi(
    @Request() request: IRequest,
    @Param('detalheAId', new ParseNumberPipe({ min: 1 })) detalheAId: number,
    @Body() dto: PagamentoConsorcioValorBiDto,
  ) {
    return this.service.atualizarValorBi(detalheAId, dto.novoValor, dto.senha, request.user.id);
  }

  @Get('valor-bi/:detalheAId/auditoria')
  @HttpCode(HttpStatus.OK)
  async auditoria(@Param('detalheAId', new ParseNumberPipe({ min: 1 })) detalheAId: number) {
    return this.service.listarAuditoria(detalheAId);
  }

  @Get('valor-bi/:detalheAId/detalhamento')
  @HttpCode(HttpStatus.OK)
  async detalhamento(@Param('detalheAId', new ParseNumberPipe({ min: 1 })) detalheAId: number) {
    return this.service.detalharPorDia(detalheAId);
  }

  @Delete('preparo')
  @HttpCode(HttpStatus.OK)
  async limparPreparo() {
    return this.service.limparPreparoAtual();
  }

  @Post('gerar-remessa')
  @HttpCode(HttpStatus.OK)
  async gerarRemessa() {
    return this.service.gerarRemessa();
  }

  @Post('enviar-banco')
  @HttpCode(HttpStatus.OK)
  async enviarBanco(@Request() request: IRequest, @Body() dto: PagamentoConsorcioEnviarBancoDto) {
    return this.service.enviarParaBanco(dto.senha, request.user.id);
  }
}
