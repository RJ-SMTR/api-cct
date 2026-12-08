import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Post, Query, Request, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from 'src/roles/roles.decorator';
import { RoleEnum } from 'src/roles/roles.enum';
import { RolesGuard } from 'src/roles/roles.guard';
import { Telas } from 'src/roles/telas.decorator';
import { IRequest } from 'src/utils/interfaces/request.interface';
import { PagamentoConsorcioEnviarBancoDto } from '../dto/pagamento-consorcio-enviar-banco.dto';
import { PagamentoUnicoPrepararDto } from '../dto/pagamento-unico-preparar.dto';
import { PagamentoUnicoService } from '../service/pagamento-unico.service';

/** Pendência de pagamento único: conferir, preparar, gerar a remessa e enviar ao banco. */
@ApiTags('PagamentoUnico')
@Controller({ path: 'pagamentos/unico', version: '1' })
@Roles(RoleEnum.master, RoleEnum.admin)
@UseGuards(AuthGuard('jwt'), RolesGuard)
@ApiBearerAuth()
@Telas('pendente-unico')
export class PagamentoUnicoController {
  constructor(private readonly service: PagamentoUnicoService) {}

  @Get('previa')
  @HttpCode(HttpStatus.OK)
  async previa(@Query('dataInicio') dataInicio: string, @Query('dataFim') dataFim: string) {
    return this.service.previa(dataInicio, dataFim);
  }

  @Post('preparar')
  @HttpCode(HttpStatus.OK)
  async preparar(@Request() request: IRequest, @Body() dto: PagamentoUnicoPrepararDto) {
    return this.service.preparar(dto.dataInicio.slice(0, 10), dto.dataFim.slice(0, 10), dto.rejeitados ?? [], request.user.id);
  }

  @Get('preparados')
  @HttpCode(HttpStatus.OK)
  async preparados() {
    return this.service.listarPreparados();
  }

  @Delete('preparo')
  @HttpCode(HttpStatus.OK)
  async limparPreparo() {
    return this.service.limparPreparo();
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
