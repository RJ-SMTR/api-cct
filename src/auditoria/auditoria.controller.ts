import { Body, Controller, Get, HttpException, HttpStatus, Param, ParseIntPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { OrdemPagamentoService } from 'src/cnab/novo-remessa/service/ordem-pagamento.service';
import { SincronizarOrdensPeriodoDto } from 'src/cnab/novo-remessa/dto/sincronizar-ordens-periodo.dto';
import { AuditoriaAcessoGuard } from './auditoria-acesso.guard';
import { AuditoriaService, paginar } from './auditoria.service';
import { ReconciliacaoService } from './reconciliacao.service';

const numero = (valor?: string) => (valor === undefined || valor === '' ? undefined : Number(valor));

/** Área de auditoria: restrita (AuditoriaAcessoGuard) aos usuários liberados, por padrão só o id 45. */
@Controller({ path: 'auditoria', version: '1' })
@UseGuards(AuthGuard('jwt'), AuditoriaAcessoGuard)
export class AuditoriaController {
  constructor(
    private readonly service: AuditoriaService,
    private readonly reconciliacaoService: ReconciliacaoService,
    private readonly ordemPagamentoService: OrdemPagamentoService,
  ) {}

  @Get('execucoes')
  execucoes(@Query() q: Record<string, string>) {
    return this.service.execucoes({ origem: q.origem, status: q.status }, paginar(q.page, q.pageSize));
  }

  @Get('execucoes/:id')
  execucao(@Param('id', ParseIntPipe) id: number) {
    return this.service.execucao(id);
  }

  @Get('ordens')
  ordens(@Query() q: Record<string, string>) {
    return this.service.ordens(
      { acao: q.acao, bqId: numero(q.bqId), ordemId: numero(q.ordemId), execucaoId: numero(q.execucaoId), dataInicio: q.dataInicio, dataFim: q.dataFim },
      paginar(q.page, q.pageSize),
    );
  }

  @Get('quarentena')
  quarentena(@Query() q: Record<string, string>) {
    return this.service.quarentena({ status: q.status, bqId: numero(q.bqId) }, paginar(q.page, q.pageSize));
  }

  @Post('quarentena/:id/aprovar')
  aprovar(@Param('id', ParseIntPipe) id: number, @Body() body: { observacao?: string }, @Req() req: any) {
    return this.service.revisarQuarentena(id, 'aprovar', Number(req.user.id), body?.observacao);
  }

  @Post('quarentena/:id/rejeitar')
  rejeitar(@Param('id', ParseIntPipe) id: number, @Body() body: { observacao?: string }, @Req() req: any) {
    if (!body?.observacao?.trim()) {
      throw new HttpException({ error: 'Informe o motivo da rejeição.' }, HttpStatus.UNPROCESSABLE_ENTITY);
    }
    return this.service.revisarQuarentena(id, 'rejeitar', Number(req.user.id), body.observacao);
  }

  /** O que a aprovação em lote vai aplicar: quantidade, ordens e diferença de valor. */
  @Get('quarentena-pendentes/resumo')
  resumoPendentes(@Query() q: Record<string, string>) {
    return this.service.resumoPendentes({ bqId: numero(q.bqId) });
  }

  /** Aprova um lote de pendentes (até o `ateId` do resumo); a tela repete a chamada enquanto houver restantes. */
  @Post('quarentena-pendentes/aprovar')
  aprovarPendentes(@Body() body: { ateId: number; aposId?: number; bqId?: number; observacao?: string }, @Req() req: any) {
    return this.service.aprovarPendentes(
      { ateId: body?.ateId, aposId: body?.aposId, bqId: body?.bqId ? Number(body.bqId) : undefined, observacao: body?.observacao },
      Number(req.user.id),
    );
  }

  @Get('reconciliacao')
  reconciliacao(@Query() q: Record<string, string>) {
    return this.service.reconciliacao(
      { dataInicio: q.dataInicio, dataFim: q.dataFim, somenteDivergentes: q.somenteDivergentes === 'true' },
      paginar(q.page, q.pageSize),
    );
  }

  /** Recalcula só o lado do banco (BigQuery fica como na última sincronização) para os dias informados. */
  @Post('reconciliacao/recalcular')
  recalcular(@Body() body: { dataInicio: string; dataFim: string }) {
    return this.reconciliacaoService.recalcularBanco(body?.dataInicio, body?.dataFim);
  }

  /**
   * Sincroniza com o BigQuery as ordens de pagamento capturadas entre dataInicio e dataFim (YYYY-MM-DD, inclusive).
   * Mesma rotina do cron, forçada: grava só o que falta ou mudou (ordem alterada vai para a quarentena, conforme as regras
   * do sincronismo) e fica registrada em Execuções. Não agrupa nada.
   */
  @Post('sincronizar')
  sincronizar(@Body() body: SincronizarOrdensPeriodoDto, @Req() req: any) {
    const dataInicio = new Date(`${body?.dataInicio}T00:00:00.000Z`);
    const dataFim = new Date(`${body?.dataFim}T00:00:00.000Z`);
    return this.ordemPagamentoService.sincronizarOrdensPorPeriodo(dataInicio, dataFim, body?.consorcios, Number(req.user?.id));
  }

  @Get('guarda')
  guarda(@Query() q: Record<string, string>) {
    const desde = q.desde && /^\d{4}-\d{2}-\d{2}$/.test(q.desde) ? q.desde : new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
    return this.service.guarda(desde, paginar(q.page, q.pageSize));
  }

  @Get('sistema/tabelas')
  tabelas() {
    return this.service.tabelasAuditadas();
  }

  @Get('sistema')
  sistema(@Query() q: Record<string, string>) {
    return this.service.sistema(
      {
        tabela: q.tabela,
        operacao: q.operacao,
        registroId: q.registroId,
        usuarioId: numero(q.usuarioId),
        dataInicio: q.dataInicio,
        dataFim: q.dataFim,
        texto: q.texto,
      },
      paginar(q.page, q.pageSize),
    );
  }

  @Get('requisicoes')
  requisicoes(@Query() q: Record<string, string>) {
    return this.service.requisicoes(
      { usuarioId: numero(q.usuarioId), metodo: q.metodo, rota: q.rota, dataInicio: q.dataInicio, dataFim: q.dataFim },
      paginar(q.page, q.pageSize),
    );
  }
}
