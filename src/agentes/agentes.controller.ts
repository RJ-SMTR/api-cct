import {
  BadRequestException,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseArrayPipe,
  Post,
  Query,
  Request,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiQuery, ApiTags } from '@nestjs/swagger';
import { FileTypeValidationPipe } from 'src/utils/file-type/pipes/file-type-validation.pipe';
import { Roles } from 'src/roles/roles.decorator';
import { RolesGuard } from 'src/roles/roles.guard';
import { Telas } from 'src/roles/telas.decorator';
import { RoleEnum } from 'src/roles/roles.enum';
import { IRequest } from 'src/utils/interfaces/request.interface';
import { ParseNumberPipe } from 'src/utils/pipes/parse-number.pipe';
import { canProceed } from 'src/utils/request-utils';
import { PagamentosIndevidosGuardadoresService } from 'src/pagamento_indevido/service/pagamentos-indevidos-guardadores.service';
import { AgentesService } from './agentes.service';
import { ImportacaoDadosBancariosService } from './dados-bancarios/importacao-dados-bancarios.service';

@ApiTags('Agentes')
@ApiBearerAuth()
@Roles(RoleEnum.master, RoleEnum.admin, RoleEnum.agentes)
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Controller({
  path: 'agentes',
  version: '1',
})
@Telas('guardadores')
export class AgentesController {
  constructor(
    private readonly agentesService: AgentesService,
    private readonly pagamentosIndevidosGuardadoresService: PagamentosIndevidosGuardadoresService,
    private readonly importacaoDadosBancarios: ImportacaoDadosBancariosService,
  ) { }

  /**
   * Importa os dados bancários dos guardadores de uma planilha, casando pelo CPF. Só preenche quem ainda não tem conta.
   * Sem `aplicar=true` é só simulação: devolve o que seria feito e não grava nada.
   */
  @Post('dados-bancarios/importar')
  @Roles(RoleEnum.master, RoleEnum.admin)
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } } } })
  @ApiQuery({ name: 'aplicar', required: false, type: Boolean })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024 } }))
  @HttpCode(HttpStatus.OK)
  async importarDadosBancarios(@UploadedFile(new FileTypeValidationPipe(['spreadsheet'])) file: Express.Multer.File, @Query('aplicar') aplicar?: string) {
    return this.importacaoDadosBancarios.importar(file.buffer, aplicar === 'true');
  }

  /** Valor indevido a pagar do guardador (tabela pagamento_indevido): linhas e totais. O agente só enxerga o próprio. */
  @Get('pagamento-indevido')
  @HttpCode(HttpStatus.OK)
  async getPagamentoIndevido(
    @Request() request: IRequest,
    @Query('userId', new ParseNumberPipe({ min: 1, optional: false }))
    userId: number,
  ) {
    canProceed(request, Number(userId));
    return this.pagamentosIndevidosGuardadoresService.porUsuario(Number(userId));
  }

  /**
   * Extrato do guardador: tudo que foi pago a ele no período (dataInicio..dataFim, yyyy-MM-dd) e o que foi debitado por
   * pagamento indevido. O agente só enxerga o próprio.
   */
  @Get('extrato')
  @HttpCode(HttpStatus.OK)
  async getExtrato(
    @Request() request: IRequest,
    @Query('userId', new ParseNumberPipe({ min: 1, optional: false })) userId: number,
    @Query('dataInicio') dataInicio: string,
    @Query('dataFim') dataFim: string,
  ) {
    canProceed(request, Number(userId));
    const isoDate = /^\d{4}-\d{2}-\d{2}$/;
    if (!isoDate.test(dataInicio ?? '') || !isoDate.test(dataFim ?? '')) {
      throw new BadRequestException('dataInicio e dataFim devem estar no formato yyyy-MM-dd');
    }
    if (dataInicio > dataFim) {
      throw new BadRequestException('dataInicio não pode ser maior que dataFim');
    }
    return this.pagamentosIndevidosGuardadoresService.extrato(Number(userId), dataInicio, dataFim);
  }

  /** Evolução mês a mês do guardador: pago e a pagar. O agente só enxerga a própria. */
  @Get('evolucao-mensal')
  @HttpCode(HttpStatus.OK)
  async getEvolucaoMensal(
    @Request() request: IRequest,
    @Query('userId', new ParseNumberPipe({ min: 1, optional: false })) userId: number,
    @Query('meses') meses?: string,
  ) {
    canProceed(request, Number(userId));
    return this.pagamentosIndevidosGuardadoresService.evolucaoMensal(Number(userId), Number(meses));
  }

  @Get('users')
  @Telas('guardadores', 'relatorios', 'ordem-pagamento-guardador')
  @HttpCode(HttpStatus.OK)
  async getAgentUsers() {
    return this.agentesService.getAgentUsers();
  }

  @Get('ordem-pagamento/mensal')
  @HttpCode(HttpStatus.OK)
  async getMonthly(
    @Request() request: IRequest,
    @Query('yearMonth') yearMonth: string,
    @Query('userId', new ParseNumberPipe({ min: 1, optional: false }))
    userId: number,
  ) {
    canProceed(request, Number(userId));
    return this.agentesService.getMonthly(yearMonth, Number(userId));
  }

  @Get('ordem-pagamento/semanal')
  @HttpCode(HttpStatus.OK)
  async getWeekly(
    @Request() request: IRequest,
    @Query('ordemPagamentoAgrupadoIds') ordemPagamentoAgrupadoIds: string,
    @Query('endDate') endDate: string,
    @Query('userId', new ParseNumberPipe({ min: 1, optional: false }))
    userId: number,
  ) {
    canProceed(request, Number(userId));
    return this.agentesService.getWeekly(
      ordemPagamentoAgrupadoIds,
      Number(userId),
      endDate,
    );
  }

  @Get('ordem-pagamento/diario')
  @HttpCode(HttpStatus.OK)
  async getDaily(
    @Request() request: IRequest,
    @Query('ordemPagamentoIds', new ParseArrayPipe()) ordemPagamentoIds: number[],
    @Query('userId', new ParseNumberPipe({ min: 1, optional: false }))
    userId: number,
  ) {
    canProceed(request, Number(userId));
    return this.agentesService.getDaily(
      ordemPagamentoIds.join(','),
      Number(userId),
    );
  }

  @Get('ordem-pagamento/transacoes-dias-anteriores/:ordemPagamentoAgrupadoIds')
  @HttpCode(HttpStatus.OK)
  async getPreviousDays(
    @Request() request: IRequest,
    @Param('ordemPagamentoAgrupadoIds') ordemPagamentoAgrupadoIds: string,
    @Query('userId', new ParseNumberPipe({ min: 1, optional: false }))
    userId: number,
  ) {
    canProceed(request, Number(userId));
    return this.agentesService.getPreviousDays(
      ordemPagamentoAgrupadoIds,
      Number(userId),
    );
  }
}