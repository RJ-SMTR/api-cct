import { Body, Controller, Get, Header, HttpCode, HttpException, HttpStatus, ParseArrayPipe, Post, Query, Res, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiQuery, ApiTags } from '@nestjs/swagger';
import { createReadStream } from 'fs';
import { ApiDescription } from 'src/utils/api-param/description-api-param';
import { ParseBooleanPipe } from 'src/utils/pipes/parse-boolean.pipe';
import { ParseDatePipe } from 'src/utils/pipes/parse-date.pipe';
import { ParseNumberPipe } from 'src/utils/pipes/parse-number.pipe';
import { Int32 } from 'typeorm';
import { ValidationPipe } from '@nestjs/common';
import { pipeline } from 'stream/promises';
import { FinancialMovementQueryDto } from '../dtos/pay-and-pending-query.dto';
import { FinancialMovementExportRequestDto } from '../dtos/financial-movement-export-request.dto';
import { RelatorioNovoRemessaService } from './relatorio-novo-remessa.service';
import { RelatorioNovoRemessaFinancialMovementService } from '../movimentacao-financeira/relatorio-novo-remessa-financial-movement.service';
import { Roles } from 'src/roles/roles.decorator';
import { RoleEnum } from 'src/roles/roles.enum';
import { RolesGuard } from 'src/roles/roles.guard';
import { Telas } from 'src/roles/telas.decorator';
import { Response } from 'express';

@ApiTags('Cnab')
@Controller({
  path: 'cnab/relatorio-novo-remessa',
  version: '1',
})
export class RelatorioNovoRemessaController {
  constructor(
    private relatorioNovoRemessaService: RelatorioNovoRemessaService,
    private relatorioNovoRemessaFinancialMovementService: RelatorioNovoRemessaFinancialMovementService
  ) { }

  @ApiQuery({ name: 'dataInicio', description: 'Data da Ordem de Pagamento Inicial', required: true, type: String })
  @ApiQuery({ name: 'dataFim', description: 'Data da Ordem de Pagamento Final', required: true, type: String })
  @ApiQuery({ name: 'userIds', description: 'Pesquisa o id dos usuários.', required: false, type: [Number] })
  @ApiQuery({ name: 'consorcioNome', description: ApiDescription({ _: 'Pesquisa o nome exato dos consórcios, sem distinção de acento ou maiúsculas.', 'STPC/STPL': 'Agrupa todos os vanzeiros sob o consórcio' }), required: false, type: [String] })
  @ApiQuery({ name: 'valorMin', description: 'Somatório do valor bruto.', required: false, type: Number })
  @ApiQuery({ name: 'valorMax', description: 'Somatório do valor bruto.', required: false, type: Number })
  @ApiQuery({ name: 'pago', required: false, type: Boolean, description: ApiDescription({ _: 'Se o pagamento foi pago com sucesso.', default: false }) })
  @ApiQuery({ name: 'aPagar', required: false, type: Boolean, description: ApiDescription({ _: 'Se o status for a pagar', default: false }) })
  @ApiQuery({ name: 'emProcessamento', required: false, type: Boolean, description: ApiDescription({ _: 'Se o status for a emProcessamento', default: false }) })
  @ApiQuery({ name: 'erro', required: false, type: Boolean, description: ApiDescription({ _: 'Se o status do pagamento é de erro', default: false }) })
  @ApiQuery({ name: 'todosVanzeiros', required: false, type: Boolean, description: ApiDescription({ _: 'Se a pesquisa deve ser feita para todos os vanzeiros', default: false }) })
  @ApiQuery({ name: 'todosConsorcios', required: false, type: Boolean, description: ApiDescription({ _: 'Se a pesquisa deve ser feita para todos os consórcios', default: false }) })
  @ApiQuery({ name: 'eleicao', required: false, type: Boolean, description: ApiDescription({ _: 'eleicao', default: false }) })
  @ApiQuery({ name: 'desativados', required: false, type: Boolean, description: ApiDescription({ _: 'desativados', default: false }) })
  @ApiQuery({ name: 'pendentes', required: false, type: Boolean, description: ApiDescription({ _: 'pendentes', default: false }) })
  @ApiQuery({ name: 'stucGratuidade', required: false, type: Boolean, description: ApiDescription({ _: 'stucGratuidade', default: false }) })
  @ApiQuery({ name: 'page', description: 'Página atual (base 1)', required: false, type: Number })
  @ApiQuery({ name: 'pageSize', description: 'Quantidade de linhas por página', required: false, type: Number })
  @ApiBearerAuth()
  @UseGuards(AuthGuard('jwt'))
  @Get('consolidado')
  async getConsolidado(
    @Query('dataInicio', new ParseDatePipe({ dateOnly: true }))
    dataInicio: Date,
    @Query('dataFim', new ParseDatePipe({ dateOnly: true }))
    dataFim: Date,
    @Query('userIds', new ParseArrayPipe({ items: Int32, separator: ',', optional: true }))
    userIds: number[],
    @Query('consorcioNome', new ParseArrayPipe({ items: String, separator: ',', optional: true }))
    consorcioNome: string[],
    @Query('valorMin', new ParseNumberPipe({ optional: true }))
    valorMin: number | undefined,
    @Query('valorMax', new ParseNumberPipe({ optional: true }))
    valorMax: number | undefined,
    @Query('pago', new ParseBooleanPipe({ optional: true })) pago: boolean | undefined,
    @Query('aPagar', new ParseBooleanPipe({ optional: true })) aPagar: boolean | undefined,
    @Query('emProcessamento', new ParseBooleanPipe({ optional: true })) emProcessamento: boolean | undefined,
    @Query('erro', new ParseBooleanPipe({ optional: true })) erro: boolean | undefined,
    @Query('todosVanzeiros', new ParseBooleanPipe({ optional: true })) todosVanzeiros: boolean | undefined,
    @Query('todosConsorcios', new ParseBooleanPipe({ optional: true })) todosConsorcios: boolean | undefined,
    @Query('eleicao', new ParseBooleanPipe({ optional: true })) eleicao: boolean | undefined,
    @Query('desativados', new ParseBooleanPipe({ optional: true })) desativados: boolean | undefined,
    @Query('pendentes', new ParseBooleanPipe({ optional: true })) pendentes: boolean | undefined,
    @Query('rejeitado', new ParseBooleanPipe({ optional: true })) rejeitado: boolean | undefined,
    @Query('estorno', new ParseBooleanPipe({ optional: true })) estorno: boolean | undefined,
    @Query('pendenciaPaga', new ParseBooleanPipe({ optional: true })) pendenciaPaga: boolean | undefined,
    @Query('stucGratuidade', new ParseBooleanPipe({ optional: true })) stucGratuidade: boolean | undefined,
    @Query('page', new ParseNumberPipe({ optional: true })) page: number | undefined,
    @Query('pageSize', new ParseNumberPipe({ optional: true })) pageSize: number | undefined
  ) {
    try {
      const result = await this.relatorioNovoRemessaService.findConsolidado({
        dataInicio, dataFim, userIds, consorcioNome, valorMin, valorMax, pago, aPagar, emProcessamento, erro, todosVanzeiros, todosConsorcios, eleicao, desativados, pendentes, rejeitado, estorno, pendenciaPaga, stucGratuidade, page, pageSize
      });
      return result;
    } catch (e) {
      throw new HttpException({ error: e.message }, HttpStatus.BAD_REQUEST);
    }
  }

  @ApiQuery({ name: 'dataInicio', description: 'Data da Ordem de Pagamento Inicial', required: true, type: String })
  @ApiQuery({ name: 'dataFim', description: 'Data da Ordem de Pagamento Final', required: true, type: String })
  @ApiQuery({ name: 'userIds', description: 'Pesquisa o id dos usuários.', required: false, type: [Number] })
  @ApiQuery({ name: 'consorcioNome', description: ApiDescription({ _: 'Pesquisa o nome parcial dos consórcios, sem distinção de acento ou maiúsculas.', 'STPC/STPL': 'Agrupa todos os vanzeiros sob o consórcio' }), required: false, type: String })
  @ApiQuery({ name: 'valorMin', description: 'Somatório do valor bruto.', required: false, type: Number })
  @ApiQuery({ name: 'valorMax', description: 'Somatório do valor bruto.', required: false, type: Number })
  @ApiQuery({ name: 'pago', required: false, type: Boolean, description: ApiDescription({ _: 'Se o pagamento foi pago com sucesso.', default: false }) })
  @ApiQuery({ name: 'aPagar', required: false, type: Boolean, description: ApiDescription({ _: 'Se o status for a pagar', default: false }) })
  @ApiQuery({ name: 'emProcessamento', required: false, type: Boolean, description: ApiDescription({ _: 'Se o status for a emProcessamento', default: false }) })
  @ApiQuery({ name: 'erro', required: false, type: Boolean, description: ApiDescription({ _: 'Se o status do pagamento é de erro', default: false }) })
  @ApiQuery({ name: 'todosVanzeiros', required: false, type: Boolean, description: ApiDescription({ _: 'Se a pesquisa deve ser feita para todos os vanzeiros', default: false }) })
  @ApiQuery({ name: 'todosConsorcios', required: false, type: Boolean, description: ApiDescription({ _: 'Se a pesquisa deve ser feita para todos os consórcios', default: false }) })
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @UseGuards(AuthGuard('jwt'))
  @Get('sintetico')
  @Header('Cache-Control', 'no-store')
  async getSintetico(
    @Query('dataInicio', new ParseDatePipe({ dateOnly: true }))
    dataInicio: Date,
    @Query('dataFim', new ParseDatePipe({ dateOnly: true }))
    dataFim: Date,
    @Query('userIds', new ParseArrayPipe({ items: Int32, separator: ',', optional: true }))
    userIds: number[],
    @Query('consorcioNome', new ParseArrayPipe({ items: String, separator: ',', optional: true }))
    consorcioNome: string[],
    @Query('valorMin', new ParseNumberPipe({ optional: true }))
    valorMin: number | undefined,
    @Query('valorMax', new ParseNumberPipe({ optional: true }))
    valorMax: number | undefined,
    @Query('pago', new ParseBooleanPipe({ optional: true })) pago: boolean | undefined,
    @Query('aPagar', new ParseBooleanPipe({ optional: true })) aPagar: boolean | undefined,
    @Query('emProcessamento', new ParseBooleanPipe({ optional: true })) emProcessamento: boolean | undefined,
    @Query('erro', new ParseBooleanPipe({ optional: true })) erro: boolean | undefined,
    @Query('todosVanzeiros', new ParseBooleanPipe({ optional: true })) todosVanzeiros: boolean | undefined,
    @Query('todosConsorcios', new ParseBooleanPipe({ optional: true })) todosConsorcios: boolean | undefined,
  ) {
    try {
      // const result = await this.relatorioNovoRemessaService.findSintetico({
      //   dataInicio, dataFim, userIds, consorcioNome, valorMin, valorMax, pago, aPagar, emProcessamento, erro, todosVanzeiros, todosConsorcios
      // });
      return '';
    } catch (e) {
      throw new HttpException({ error: e.message }, HttpStatus.BAD_REQUEST);
    }
  }

  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @UseGuards(AuthGuard('jwt'))
  @Get('report/summary')
  async getFinancialMovementSummary(
    @Query(new ValidationPipe({ transform: true })) queryParams: FinancialMovementQueryDto,
  ) {
    try {
      const result = await this.relatorioNovoRemessaFinancialMovementService.findFinancialMovementSummary(queryParams);
      return result;
    } catch (e) {
      throw new HttpException({ error: e.message }, HttpStatus.BAD_REQUEST);
    }
  }

  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @UseGuards(AuthGuard('jwt'))
  @Get('report/page')
  async getFinancialMovementPage(
    @Query(new ValidationPipe({ transform: true })) queryParams: FinancialMovementQueryDto,
  ) {
    try {
      const result = await this.relatorioNovoRemessaFinancialMovementService.findFinancialMovementPage(queryParams);
      return result;
    } catch (e) {
      throw new HttpException({ error: e.message }, HttpStatus.BAD_REQUEST);
    }
  }

  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @Roles(RoleEnum.master, RoleEnum.admin)
  @Telas('relatorios')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Post('report/export/download')
  async downloadFinancialMovementReport(
    @Body(new ValidationPipe({ transform: true })) body: FinancialMovementExportRequestDto,
    @Res() response: Response,
  ) {
    let generatedFile: Awaited<ReturnType<RelatorioNovoRemessaFinancialMovementService['downloadFinancialMovementExport']>> | undefined;

    try {
      generatedFile = await this.relatorioNovoRemessaFinancialMovementService.downloadFinancialMovementExport(body);
      const file = generatedFile;

      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('Content-Type', file.contentType);
      response.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);

      await pipeline(createReadStream(file.filePath), response);
    } catch (e) {
      if (!response.headersSent) {
        response.status(HttpStatus.BAD_REQUEST).json({ error: e.message });
      }
    } finally {
      if (generatedFile) {
        await this.relatorioNovoRemessaFinancialMovementService.removeGeneratedExportFile(generatedFile.filePath);
      }
    }
  }

  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @UseGuards(AuthGuard('jwt'))
  @Get('guardador/report/summary')
  async getGuardadorFinancialMovementSummary(
    @Query(new ValidationPipe({ transform: true })) queryParams: FinancialMovementQueryDto,
  ) {
    try {
      return await this.relatorioNovoRemessaFinancialMovementService.findGuardadorFinancialMovementSummary(queryParams);
    } catch (e) {
      throw new HttpException({ error: e.message }, HttpStatus.BAD_REQUEST);
    }
  }

  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @UseGuards(AuthGuard('jwt'))
  @Get('agentes/report/summary')
  async getAgentesFinancialMovementSummary(
    @Query(new ValidationPipe({ transform: true })) queryParams: FinancialMovementQueryDto,
  ) {
    return this.getGuardadorFinancialMovementSummary(queryParams);
  }

  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @UseGuards(AuthGuard('jwt'))
  @Get('guardador/report/page')
  async getGuardadorFinancialMovementPage(
    @Query(new ValidationPipe({ transform: true })) queryParams: FinancialMovementQueryDto,
  ) {
    try {
      return await this.relatorioNovoRemessaFinancialMovementService.findGuardadorFinancialMovementPage(queryParams);
    } catch (e) {
      throw new HttpException({ error: e.message }, HttpStatus.BAD_REQUEST);
    }
  }

  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @UseGuards(AuthGuard('jwt'))
  @Get('agentes/report/page')
  async getAgentesFinancialMovementPage(
    @Query(new ValidationPipe({ transform: true })) queryParams: FinancialMovementQueryDto,
  ) {
    return this.getGuardadorFinancialMovementPage(queryParams);
  }

  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @Roles(RoleEnum.master, RoleEnum.admin)
  @Telas('relatorios')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Post('guardador/report/export/download')
  async downloadGuardadorFinancialMovementReport(
    @Body(new ValidationPipe({ transform: true })) body: FinancialMovementExportRequestDto,
    @Res() response: Response,
  ) {
    let generatedFile: Awaited<ReturnType<RelatorioNovoRemessaFinancialMovementService['downloadGuardadorFinancialMovementExport']>> | undefined;

    try {
      generatedFile = await this.relatorioNovoRemessaFinancialMovementService.downloadGuardadorFinancialMovementExport(body);
      const file = generatedFile;

      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('Content-Type', file.contentType);
      response.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);

      await pipeline(createReadStream(file.filePath), response);
    } catch (e) {
      if (!response.headersSent) {
        response.status(HttpStatus.BAD_REQUEST).json({ error: e.message });
      }
    } finally {
      if (generatedFile) {
        await this.relatorioNovoRemessaFinancialMovementService.removeGeneratedExportFile(generatedFile.filePath);
      }
    }
  }

  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @Roles(RoleEnum.master, RoleEnum.admin)
  @Telas('relatorios')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Post('agentes/report/export/download')
  async downloadAgentesFinancialMovementReport(
    @Body(new ValidationPipe({ transform: true })) body: FinancialMovementExportRequestDto,
    @Res() response: Response,
  ) {
    return this.downloadGuardadorFinancialMovementReport(body, response);
  }

  @ApiQuery({ name: 'todosConsorcios', required: false, type: Boolean, description: ApiDescription({ _: 'Se a pesquisa deve trazer os pagamentos diretos das associações cadastradas, em vez dos guardadores', default: false }) })
  @ApiBearerAuth()
  @UseGuards(AuthGuard('jwt'))
  @Get('guardador/consolidado')
  async getGuardadorConsolidado(
    @Query('dataInicio', new ParseDatePipe({ dateOnly: true })) dataInicio: Date,
    @Query('dataFim', new ParseDatePipe({ dateOnly: true })) dataFim: Date,
    @Query('userIds', new ParseArrayPipe({ items: Int32, separator: ',', optional: true })) userIds: number[],
    @Query('consorcioNome', new ParseArrayPipe({ items: String, separator: ',', optional: true })) consorcioNome: string[],
    @Query('valorMin', new ParseNumberPipe({ optional: true })) valorMin: number | undefined,
    @Query('valorMax', new ParseNumberPipe({ optional: true })) valorMax: number | undefined,
    @Query('pago', new ParseBooleanPipe({ optional: true })) pago: boolean | undefined,
    @Query('aPagar', new ParseBooleanPipe({ optional: true })) aPagar: boolean | undefined,
    @Query('emProcessamento', new ParseBooleanPipe({ optional: true })) emProcessamento: boolean | undefined,
    @Query('erro', new ParseBooleanPipe({ optional: true })) erro: boolean | undefined,
    @Query('desativados', new ParseBooleanPipe({ optional: true })) desativados: boolean | undefined,
    @Query('pendentes', new ParseBooleanPipe({ optional: true })) pendentes: boolean | undefined,
    @Query('rejeitado', new ParseBooleanPipe({ optional: true })) rejeitado: boolean | undefined,
    @Query('estorno', new ParseBooleanPipe({ optional: true })) estorno: boolean | undefined,
    @Query('pendenciaPaga', new ParseBooleanPipe({ optional: true })) pendenciaPaga: boolean | undefined,
    @Query('todosConsorcios', new ParseBooleanPipe({ optional: true })) todosConsorcios: boolean | undefined,
  ) {
    try {
      return await this.relatorioNovoRemessaService.findConsolidadoGuardadorNovoRemessa({
        dataInicio, dataFim, userIds, consorcioNome, valorMin, valorMax, pago, aPagar, emProcessamento, erro, desativados, pendentes, rejeitado, estorno, pendenciaPaga, todosConsorcios
      });
    } catch (e) {
      throw new HttpException({ error: e.message }, HttpStatus.BAD_REQUEST);
    }
  }

  @ApiQuery({ name: 'todosConsorcios', required: false, type: Boolean, description: ApiDescription({ _: 'Se a pesquisa deve trazer os pagamentos diretos das associações cadastradas, em vez dos guardadores', default: false }) })
  @ApiBearerAuth()
  @UseGuards(AuthGuard('jwt'))
  @Get('agentes/consolidado')
  async getAgentesConsolidado(
    @Query('dataInicio', new ParseDatePipe({ dateOnly: true })) dataInicio: Date,
    @Query('dataFim', new ParseDatePipe({ dateOnly: true })) dataFim: Date,
    @Query('userIds', new ParseArrayPipe({ items: Int32, separator: ',', optional: true })) userIds: number[],
    @Query('consorcioNome', new ParseArrayPipe({ items: String, separator: ',', optional: true })) consorcioNome: string[],
    @Query('valorMin', new ParseNumberPipe({ optional: true })) valorMin: number | undefined,
    @Query('valorMax', new ParseNumberPipe({ optional: true })) valorMax: number | undefined,
    @Query('pago', new ParseBooleanPipe({ optional: true })) pago: boolean | undefined,
    @Query('aPagar', new ParseBooleanPipe({ optional: true })) aPagar: boolean | undefined,
    @Query('emProcessamento', new ParseBooleanPipe({ optional: true })) emProcessamento: boolean | undefined,
    @Query('erro', new ParseBooleanPipe({ optional: true })) erro: boolean | undefined,
    @Query('desativados', new ParseBooleanPipe({ optional: true })) desativados: boolean | undefined,
    @Query('pendentes', new ParseBooleanPipe({ optional: true })) pendentes: boolean | undefined,
    @Query('rejeitado', new ParseBooleanPipe({ optional: true })) rejeitado: boolean | undefined,
    @Query('estorno', new ParseBooleanPipe({ optional: true })) estorno: boolean | undefined,
    @Query('pendenciaPaga', new ParseBooleanPipe({ optional: true })) pendenciaPaga: boolean | undefined,
    @Query('todosConsorcios', new ParseBooleanPipe({ optional: true })) todosConsorcios: boolean | undefined,
  ) {
    return this.getGuardadorConsolidado(
      dataInicio, dataFim, userIds, consorcioNome, valorMin, valorMax, pago, aPagar, emProcessamento, erro, desativados, pendentes, rejeitado, estorno, pendenciaPaga, todosConsorcios
    );
  }
}
