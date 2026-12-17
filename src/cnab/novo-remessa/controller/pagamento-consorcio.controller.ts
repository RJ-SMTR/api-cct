import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Query, Request, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from 'src/roles/roles.decorator';
import { RoleEnum } from 'src/roles/roles.enum';
import { RolesGuard } from 'src/roles/roles.guard';
import { Telas } from 'src/roles/telas.decorator';
import { ParseNumberPipe } from 'src/utils/pipes/parse-number.pipe';
import { IRequest } from 'src/utils/interfaces/request.interface';
import { parseFimDoDia, parseInicioDoDia } from 'src/utils/date-utils';
import { PagamentoConsorcioService } from '../service/pagamento-consorcio.service';
import { PagamentoConsorcioPrepararDto } from '../dto/pagamento-consorcio-preparar.dto';
import { PagamentoConsorcioValorBiDto } from '../dto/pagamento-consorcio-valor-bi.dto';
import { PagamentoConsorcioArquivoDto, PagamentoConsorcioEnviarArquivoDto } from '../dto/pagamento-consorcio-arquivo.dto';

@ApiTags('PagamentoConsorcio')
@Controller({
  path: 'pagamentos/consorcios',
  version: '1',
})
@Telas('pagamentos-consorcios')
export class PagamentoConsorcioController {
  constructor(private readonly pagamentoConsorcioService: PagamentoConsorcioService) {}

  @Post('preparar')
  @Roles(RoleEnum.master, RoleEnum.admin)
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  async preparar(@Body() dto: PagamentoConsorcioPrepararDto) {
    return this.pagamentoConsorcioService.prepararPagamentos(parseInicioDoDia(dto.dataInicio), parseFimDoDia(dto.dataFim), dto.consorcio);
  }

  @Patch('valor-bi/:detalheAId')
  @Roles(RoleEnum.master, RoleEnum.admin)
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  async atualizarValorBi(
    @Request() request: IRequest,
    @Param('detalheAId', new ParseNumberPipe({ min: 1 })) detalheAId: number,
    @Body() dto: PagamentoConsorcioValorBiDto,
  ) {
    return this.pagamentoConsorcioService.atualizarValorBi(detalheAId, dto.novoValor, dto.senha, request.user.id);
  }

  @Get('valor-bi/:detalheAId/auditoria')
  @Roles(RoleEnum.master, RoleEnum.admin)
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  async auditoria(@Param('detalheAId', new ParseNumberPipe({ min: 1 })) detalheAId: number) {
    return this.pagamentoConsorcioService.listarAuditoria(detalheAId);
  }

  @Get('valor-bi/:detalheAId/detalhamento')
  @Roles(RoleEnum.master, RoleEnum.admin)
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  async detalhamento(@Param('detalheAId', new ParseNumberPipe({ min: 1 })) detalheAId: number) {
    return this.pagamentoConsorcioService.detalharPorDia(detalheAId);
  }

  @Delete('preparo')
  @Roles(RoleEnum.master, RoleEnum.admin)
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  async limparPreparo(@Query('consorcio') consorcio?: string) {
    return this.pagamentoConsorcioService.limparPreparoAtual(consorcio);
  }

  @Get('preparados')
  @Roles(RoleEnum.master, RoleEnum.admin)
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  async listarPreparados() {
    return this.pagamentoConsorcioService.listarPreparadosAtual();
  }

  @Post('gerar-remessa')
  @Roles(RoleEnum.master, RoleEnum.admin)
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  async gerarRemessa(@Body() dto: PagamentoConsorcioArquivoDto) {
    return this.pagamentoConsorcioService.gerarRemessa(dto?.consorcio);
  }

  @Post('enviar-banco')
  @Roles(RoleEnum.master, RoleEnum.admin)
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  async enviarBanco(@Request() request: IRequest, @Body() dto: PagamentoConsorcioEnviarArquivoDto) {
    return this.pagamentoConsorcioService.enviarParaBanco(dto.senha, request.user.id, dto.consorcio);
  }
}
