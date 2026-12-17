import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Query, Request, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Roles } from 'src/roles/roles.decorator';
import { RoleEnum } from 'src/roles/roles.enum';
import { RolesGuard } from 'src/roles/roles.guard';
import { Telas } from 'src/roles/telas.decorator';
import { ParseNumberPipe } from 'src/utils/pipes/parse-number.pipe';
import { IRequest } from 'src/utils/interfaces/request.interface';
import { parseFimDoDia, parseInicioDoDia } from 'src/utils/date-utils';
import { PagamentoModalService } from '../service/pagamento-modal.service';
import { PagamentoConsorcioPrepararDto } from '../dto/pagamento-consorcio-preparar.dto';
import { PagamentoRenovarNsaDto } from '../dto/pagamento-renovar-nsa.dto';
import { PagamentoModalArquivoDto, PagamentoModalEnviarBancoDto } from '../dto/pagamento-modal-arquivo.dto';

/** Sem informar, o serviço vale o modo do último preparo. */
const lerGratuidade = (valor?: string) => (valor === undefined ? undefined : String(valor) === 'true');

@ApiTags('PagamentoModal')
@Controller({
  path: 'pagamentos/modais',
  version: '1',
})
@Telas('pagamentos-modais')
export class PagamentoModalController {
  constructor(private readonly pagamentoModalService: PagamentoModalService) {}

  @Post('preparar')
  @Roles(RoleEnum.master, RoleEnum.admin)
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  preparar(@Body() dto: PagamentoConsorcioPrepararDto) {
    this.pagamentoModalService.iniciarPreparacaoAssincrona(
      parseInicioDoDia(dto.dataInicio),
      parseFimDoDia(dto.dataFim),
      dto.gratuidade,
    );
    return { iniciado: true };
  }

  @Get('preparar/status')
  @Roles(RoleEnum.master, RoleEnum.admin)
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  statusPreparacao() {
    return this.pagamentoModalService.getStatusPreparacao();
  }

  @Get('preparados')
  @Roles(RoleEnum.master, RoleEnum.admin)
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @ApiBearerAuth()
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'pageSize', required: false, type: Number })
  @ApiQuery({ name: 'busca', required: false, type: String })
  @HttpCode(HttpStatus.OK)
  async listarPreparados(
    @Query('page', new ParseNumberPipe({ min: 1, optional: true })) page?: number,
    @Query('pageSize', new ParseNumberPipe({ min: 1, optional: true })) pageSize?: number,
    @Query('busca') busca?: string,
    @Query('gratuidade') gratuidade?: string,
  ) {
    return this.pagamentoModalService.listarPreparadosAtual(page, pageSize, busca, lerGratuidade(gratuidade));
  }

  @Get('valor-bi/:detalheAId/detalhamento')
  @Roles(RoleEnum.master, RoleEnum.admin)
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  async detalhamento(@Param('detalheAId', new ParseNumberPipe({ min: 1 })) detalheAId: number) {
    return this.pagamentoModalService.detalharPorDia(detalheAId);
  }

  @Delete('preparo')
  @Roles(RoleEnum.master, RoleEnum.admin)
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @ApiBearerAuth()
  @ApiQuery({ name: 'gratuidade', required: false, type: Boolean })
  @HttpCode(HttpStatus.OK)
  async limparPreparo(@Query('gratuidade') gratuidade?: string) {
    return this.pagamentoModalService.limparPreparoAtual(gratuidade === undefined ? undefined : String(gratuidade) === 'true');
  }

  @Post('renovar-nsa')
  @Roles(RoleEnum.master, RoleEnum.admin)
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  async renovarNsa(@Body() dto: PagamentoRenovarNsaDto) {
    return this.pagamentoModalService.renovarNsa(dto.nsa);
  }

  @Post('gerar-remessa')
  @Roles(RoleEnum.master, RoleEnum.admin)
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  async gerarRemessa(@Body() dto: PagamentoModalArquivoDto) {
    return this.pagamentoModalService.gerarRemessa(dto?.gratuidade);
  }

  @Post('enviar-banco')
  @Roles(RoleEnum.master, RoleEnum.admin)
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  async enviarBanco(@Request() request: IRequest, @Body() dto: PagamentoModalEnviarBancoDto) {
    return this.pagamentoModalService.enviarParaBanco(dto.senha, request.user.id, dto.gratuidade);
  }
}
