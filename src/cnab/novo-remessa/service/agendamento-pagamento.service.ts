import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { CustomLogger } from 'src/utils/custom-logger';
import { parseFimDoDia, parseInicioDoDia } from 'src/utils/date-utils';
import { DataSource } from 'typeorm';
import { AgendamentoPagamentoDto } from '../dto/agendamento-pagamento.dto';
import { METRO, PagamentoConsorcioService } from './pagamento-consorcio.service';
import { PagamentoGuardadorService } from './pagamento-guardador.service';
import { PagamentoModalService } from './pagamento-modal.service';
import { VALOR_MAXIMO_DESCONTO_INDEVIDO_PADRAO } from './remessa.service';
import {
  agoraEmBrasilia,
  AgendamentoParaExecutar,
  DATA_VALIDA,
  DIAS_METRO,
  DIAS_PERMITIDOS,
  diasAtendidos,
  periodoDoMetro,
  diaDaSemana,
  estaNaHora,
  periodoDoPagamento,
  TipoAgendamento,
} from './agendamento-pagamento.utils';

export interface AgendamentoPagamento {
  id: number;
  tipo: TipoAgendamento;
  hora: string;
  recorrente: boolean;
  diasSemana: number[] | null;
  data: string | null;
  descontarIndevido: boolean;
  valorDescontoIndevido: number | null;
  ativo: boolean;
  criadoEm: Date;
}

export interface ExecucaoAgendamento {
  id: number;
  tipo: TipoAgendamento;
  dataPagamento: string;
  /** `gerado`: preparado e com arquivo de remessa pronto para conferir e enviar (manualmente). */
  status: 'preparando' | 'preparado' | 'gerado' | 'erro';
  mensagem: string | null;
  periodoInicio: string | null;
  periodoFim: string | null;
  iniciadoEm: Date;
}

interface AgendamentoDevido {
  id: number;
  tipo: TipoAgendamento;
  recorrente: boolean;
  descontar_indevido?: boolean;
  valor_desconto_indevido?: string | number | null;
}

/** Execução parada em "preparando" há mais que isto é de uma instância que caiu. */
const HORAS_PARA_CONSIDERAR_INTERROMPIDA = 3;
const LIMITE_EXECUCOES = 50;

const erro = (mensagem: string, status = HttpStatus.UNPROCESSABLE_ENTITY) => new HttpException({ error: mensagem }, status);

/** Período que cobre o dos dias marcados (normalmente um só). Sem período definido em nenhum, `null`. */
function periodoDosDias(dias: string[]): { dataInicio: string; dataFim: string } | null {
  const periodos = dias.map(periodoDoPagamento).filter((p): p is { dataInicio: string; dataFim: string } => p !== null);
  if (periodos.length === 0) return null;
  return { dataInicio: periodos[0].dataInicio, dataFim: periodos[periodos.length - 1].dataFim };
}

/**
 * Roda, no horário agendado, o preparo dos pagamentos (agrupar e preparar a remessa), com o período da terça ou
 * da sexta (Metrô: todo dia útil), e gera o arquivo. Conferir e enviar ao banco continuam manuais.
 */
@Injectable()
export class AgendamentoPagamentoService {
  private logger = new CustomLogger(AgendamentoPagamentoService.name, { timestamp: true });
  private emFila: Promise<void> = Promise.resolve();

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly consorcios: PagamentoConsorcioService,
    private readonly modais: PagamentoModalService,
    private readonly guardadores: PagamentoGuardadorService,
  ) {}

  async listar(): Promise<AgendamentoPagamento[]> {
    const linhas = await this.dataSource.query(
      `SELECT id, tipo, hora, recorrente, dias_semana, data_unica::text AS data_unica, descontar_indevido, valor_desconto_indevido, ativo, criado_em
         FROM public.agendamento_pagamento WHERE excluido_em IS NULL ORDER BY tipo, hora, id`,
    );
    return linhas.map((l) => ({
      id: Number(l.id),
      tipo: l.tipo,
      hora: l.hora,
      recorrente: l.recorrente,
      diasSemana: l.dias_semana,
      data: l.data_unica,
      descontarIndevido: Boolean(l.descontar_indevido),
      valorDescontoIndevido: l.valor_desconto_indevido == null ? null : Number(l.valor_desconto_indevido),
      ativo: l.ativo,
      criadoEm: l.criado_em,
    }));
  }

  async listarFeriados(): Promise<{ data: string; descricao: string | null }[]> {
    return this.dataSource.query(`SELECT data::text AS data, descricao FROM public.feriado ORDER BY data`);
  }

  async incluirFeriado(data: string, descricao: string | undefined, usuarioId: number) {
    const instante = Date.parse(`${data}T00:00:00Z`);
    // Recusa datas que não existem no calendário (ex.: 31/02).
    if (Number.isNaN(instante) || new Date(instante).toISOString().slice(0, 10) !== data) throw erro('Informe uma data válida.');
    const inseridas = await this.dataSource.query(
      `INSERT INTO public.feriado (data, descricao, criado_por) VALUES ($1, $2, $3) ON CONFLICT (data) DO NOTHING RETURNING data`,
      [data, descricao?.trim() || null, usuarioId],
    );
    if (inseridas.length === 0) throw erro('Este feriado já está cadastrado.', HttpStatus.CONFLICT);
    return this.listarFeriados();
  }

  async excluirFeriado(data: string) {
    if (!DATA_VALIDA.test(data)) throw erro('Informe uma data válida.');
    await this.dataSource.query(`DELETE FROM public.feriado WHERE data = $1`, [data]);
    return this.listarFeriados();
  }

  /** O Metrô é sempre diário (dias úteis); o horário pode ser mudado. */
  private normalizar(dto: AgendamentoPagamentoDto): AgendamentoPagamentoDto {
    if (dto.tipo !== 'metro') return dto;
    return { ...dto, recorrente: true, diasSemana: [...DIAS_METRO], data: undefined };
  }

  private validar(dto: AgendamentoPagamentoDto) {
    const agora = agoraEmBrasilia();
    let diasSemana: number[] | null = null;
    let data: string | null = null;

    if (dto.recorrente) {
      diasSemana = [...new Set(dto.diasSemana ?? [])].sort();
      const permitidos = dto.tipo === 'metro' ? DIAS_METRO : DIAS_PERMITIDOS;
      if (diasSemana.length === 0 || diasSemana.some((d) => !permitidos.includes(d))) {
        throw erro('Escolha terça e/ou sexta: são os dias com período de pagamento definido.');
      }
    } else {
      if (!dto.data || Number.isNaN(Date.parse(`${dto.data}T00:00:00Z`))) throw erro('Informe a data da execução.');
      if (!DIAS_PERMITIDOS.includes(diaDaSemana(dto.data))) throw erro('A data precisa ser uma terça ou uma sexta-feira.');
      if (dto.data < agora.data || (dto.data === agora.data && dto.hora < agora.hora)) throw erro('Escolha uma data e um horário que ainda não passaram.');
      data = dto.data;
    }

    // O desconto de indevidos só existe no pagamento de guardadores.
    const descontar = dto.tipo === 'guardadores' && dto.descontarIndevido === true;
    const valorDesconto = descontar ? dto.valorDescontoIndevido ?? VALOR_MAXIMO_DESCONTO_INDEVIDO_PADRAO : null;

    return { diasSemana, data, descontar, valorDesconto };
  }

  async criar(pedido: AgendamentoPagamentoDto, usuarioId: number): Promise<AgendamentoPagamento[]> {
    const dto = this.normalizar(pedido);
    const { diasSemana, data, descontar, valorDesconto } = this.validar(dto);
    await this.dataSource.query(
      `INSERT INTO public.agendamento_pagamento (tipo, hora, recorrente, dias_semana, data_unica, criado_por, descontar_indevido, valor_desconto_indevido)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [dto.tipo, dto.hora, dto.recorrente, diasSemana, data, usuarioId, descontar, valorDesconto],
    );
    return this.listar();
  }

  /**
   * Muda um agendamento existente. O que já rodou hoje não roda de novo (uma execução por agendamento por dia),
   * e um agendamento único volta a ficar ativo, pois recebeu uma data que ainda vai chegar.
   */
  async atualizar(id: number, pedido: AgendamentoPagamentoDto): Promise<AgendamentoPagamento[]> {
    const dto = this.normalizar(pedido);
    const { diasSemana, data, descontar, valorDesconto } = this.validar(dto);
    const atualizados = await this.dataSource.query(
      `UPDATE public.agendamento_pagamento
          SET tipo = $2, hora = $3, recorrente = $4, dias_semana = $5, data_unica = $6, descontar_indevido = $7, valor_desconto_indevido = $8,
              ativo = CASE WHEN $4 THEN ativo ELSE true END
        WHERE id = $1 AND excluido_em IS NULL RETURNING id`,
      [id, dto.tipo, dto.hora, dto.recorrente, diasSemana, data, descontar, valorDesconto],
    );
    if (this.linhasAfetadas(atualizados) === 0) throw erro('Agendamento não encontrado.', HttpStatus.NOT_FOUND);
    return this.listar();
  }

  /** O driver do Postgres devolve UPDATE ... RETURNING como [linhas, quantidade]. */
  private linhasAfetadas(resultado: any[]): number {
    return Array.isArray(resultado?.[0]) ? resultado[0].length : resultado?.length ?? 0;
  }

  async ativar(id: number, ativo: boolean): Promise<AgendamentoPagamento[]> {
    const atualizados = await this.dataSource.query(`UPDATE public.agendamento_pagamento SET ativo = $2 WHERE id = $1 AND excluido_em IS NULL RETURNING id`, [id, ativo]);
    if (this.linhasAfetadas(atualizados) === 0) throw erro('Agendamento não encontrado.', HttpStatus.NOT_FOUND);
    return this.listar();
  }

  /** O agendamento sai da lista e para de rodar; o histórico de execuções continua. */
  async excluir(id: number): Promise<AgendamentoPagamento[]> {
    const excluidos = await this.dataSource.query(
      `UPDATE public.agendamento_pagamento SET excluido_em = now(), ativo = false WHERE id = $1 AND excluido_em IS NULL RETURNING id`,
      [id],
    );
    if (this.linhasAfetadas(excluidos) === 0) throw erro('Agendamento não encontrado.', HttpStatus.NOT_FOUND);
    return this.listar();
  }

  async execucoes(): Promise<ExecucaoAgendamento[]> {
    const linhas = await this.dataSource.query(
      `SELECT id, tipo, data_pagamento::text AS data_pagamento, status, mensagem, periodo_inicio::text AS periodo_inicio, periodo_fim::text AS periodo_fim, iniciado_em
         FROM public.execucao_agendamento_pagamento ORDER BY iniciado_em DESC, id DESC LIMIT ${LIMITE_EXECUCOES}`,
    );
    return linhas.map((l) => ({
      id: Number(l.id),
      tipo: l.tipo,
      dataPagamento: l.data_pagamento,
      status: l.status,
      mensagem: l.mensagem,
      periodoInicio: l.periodo_inicio,
      periodoFim: l.periodo_fim,
      iniciadoEm: l.iniciado_em,
    }));
  }

  /** Todo minuto. CRONJOBS=false (desenvolvimento local) desliga, como nos demais jobs. */
  @Cron('0 * * * * *')
  async verificar(): Promise<void> {
    if (process.env.CRONJOBS === 'false') return;
    try {
      await this.executarDevidos(new Date());
    } catch (error) {
      this.logger.error(`Falha ao verificar os agendamentos de pagamento: ${error?.message}`, error?.stack);
    }
  }

  /** Reserva e dispara os agendamentos que já estão na hora. Devolve quando as execuções foram reservadas. */
  async executarDevidos(instante: Date): Promise<number> {
    const agora = agoraEmBrasilia(instante);

    await this.dataSource.query(
      `UPDATE public.execucao_agendamento_pagamento
          SET status = 'erro', mensagem = 'Interrompida: o servidor foi reiniciado durante o preparo.', finalizado_em = now()
        WHERE status = 'preparando' AND iniciado_em < now() - interval '${HORAS_PARA_CONSIDERAR_INTERROMPIDA} hours'`,
    );

    const candidatos: (AgendamentoParaExecutar & AgendamentoDevido)[] = await this.dataSource.query(
      `SELECT id, tipo, hora, recorrente, dias_semana, data_unica::text AS data_unica, descontar_indevido, valor_desconto_indevido
         FROM public.agendamento_pagamento WHERE ativo AND excluido_em IS NULL`,
    );

    let reservadas = 0;
    const feriados = await this.feriados();
    // Em feriado nada roda; o dia útil seguinte atende o que estava marcado para ele, com o período daquele dia.
    const dias = diasAtendidos(agora.data, feriados);
    for (const agendamento of candidatos) {
      const marcados = dias.filter((data) => estaNaHora(agendamento, { data, hora: agora.hora, diaDaSemana: diaDaSemana(data) }));
      if (marcados.length === 0) continue;
      const periodo = agendamento.tipo === 'metro' ? periodoDoMetro(agora.data, feriados) : periodoDosDias(marcados);
      // A restrição única (agendamento, dia) garante uma execução por dia, mesmo com mais de uma instância.
      const reserva = await this.dataSource.query(
        `INSERT INTO public.execucao_agendamento_pagamento (agendamento_id, tipo, data_execucao, data_pagamento, periodo_inicio, periodo_fim, status, mensagem)
         VALUES ($1, $2, $3, $3, $4, $5, $6, $7)
         ON CONFLICT (agendamento_id, data_execucao) DO NOTHING RETURNING id`,
        [
          agendamento.id,
          agendamento.tipo,
          agora.data,
          periodo?.dataInicio ?? null,
          periodo?.dataFim ?? null,
          periodo ? 'preparando' : 'erro',
          periodo ? null : 'Sem período definido para este dia (só terça e sexta).',
        ],
      );
      if (reserva.length === 0) continue;
      reservadas += 1;
      if (periodo) this.enfileirar(Number(reserva[0].id), agendamento, periodo);
    }
    return reservadas;
  }

  private async feriados(): Promise<Set<string>> {
    const linhas: { data: string }[] = await this.dataSource.query(`SELECT data::text AS data FROM public.feriado`);
    return new Set(linhas.map((l) => l.data));
  }

  /** Uma execução por vez: o preparo mexe nas mesmas tabelas e os modais guardam estado em memória. */
  private enfileirar(execucaoId: number, agendamento: AgendamentoDevido, periodo: { dataInicio: string; dataFim: string }) {
    this.emFila = this.emFila.then(() => this.executar(execucaoId, agendamento, periodo));
  }

  async executar(execucaoId: number, agendamento: AgendamentoDevido, periodo: { dataInicio: string; dataFim: string }): Promise<void> {
    this.logger.log(`Preparando ${agendamento.tipo} (${periodo.dataInicio} a ${periodo.dataFim}), agendamento ${agendamento.id}`);
    try {
      await this.preparar(agendamento, periodo);
      const { status, mensagem } = await this.gerarArquivo(agendamento.tipo);
      await this.finalizar(execucaoId, status, mensagem);
    } catch (error) {
      const mensagem = String(error?.response?.error ?? error?.message ?? 'Erro desconhecido ao preparar.').slice(0, 500);
      this.logger.error(`Falha ao preparar ${agendamento.tipo}: ${mensagem}`, error?.stack);
      await this.finalizar(execucaoId, 'erro', mensagem);
    }
    if (!agendamento.recorrente) {
      await this.dataSource.query(`UPDATE public.agendamento_pagamento SET ativo = false WHERE id = $1`, [agendamento.id]);
    }
  }

  private async preparar(agendamento: AgendamentoDevido, periodo: { dataInicio: string; dataFim: string }): Promise<void> {
    const { tipo } = agendamento;
    const inicio = parseInicioDoDia(periodo.dataInicio);
    const fim = parseFimDoDia(periodo.dataFim);

    if (tipo === 'metro') {
      await this.consorcios.prepararPagamentos(inicio, fim, METRO);
    } else if (tipo === 'consorcios') {
      await this.consorcios.prepararPagamentos(inicio, fim);
    } else if (tipo === 'guardadores') {
      await this.guardadores.prepararPagamentos(inicio, fim, {
        descontar: Boolean(agendamento.descontar_indevido),
        valorMaximo: Number(agendamento.valor_desconto_indevido ?? VALOR_MAXIMO_DESCONTO_INDEVIDO_PADRAO),
      });
    } else {
      if (this.modais.getStatusPreparacao().preparando) throw erro('Já existe uma preparação de modais em andamento.', HttpStatus.CONFLICT);
      await this.modais.prepararPagamentos(inicio, fim, tipo === 'gratuidade');
    }
  }

  /**
   * Gera o arquivo de remessa do que foi preparado. Não envia nada ao banco. Se falhar, o preparo continua valendo e
   * o arquivo pode ser gerado pela tela do pagamento.
   */
  private async gerarArquivo(tipo: TipoAgendamento): Promise<{ status: 'preparado' | 'gerado'; mensagem: string | null }> {
    try {
      const arquivos =
        tipo === 'metro'
          ? await this.consorcios.gerarRemessa(METRO)
          : tipo === 'consorcios'
          ? await this.consorcios.gerarRemessa()
          : tipo === 'guardadores'
          ? await this.guardadores.gerarRemessa()
          : await this.modais.gerarRemessa(tipo === 'gratuidade');
      if (!arquivos?.length) return { status: 'preparado', mensagem: 'Nenhum pagamento para gerar arquivo.' };
      const nsas = arquivos.map((a) => a.headerArquivo?.nsa).filter((nsa) => nsa != null);
      return { status: 'gerado', mensagem: nsas.length ? `Arquivo gerado (NSA ${nsas.join(', ')}). Confira e envie ao banco.` : 'Arquivo gerado. Confira e envie ao banco.' };
    } catch (error) {
      const motivo = String(error?.response?.error ?? error?.message ?? 'erro desconhecido').slice(0, 400);
      this.logger.error(`Preparado, mas falhou a geração do arquivo de ${tipo}: ${motivo}`, error?.stack);
      return { status: 'preparado', mensagem: `Preparado, mas a geração do arquivo falhou: ${motivo}` };
    }
  }

  private async finalizar(execucaoId: number, status: 'preparado' | 'gerado' | 'erro', mensagem: string | null) {
    await this.dataSource.query(`UPDATE public.execucao_agendamento_pagamento SET status = $2, mensagem = $3, finalizado_em = now() WHERE id = $1`, [execucaoId, status, mensagem]);
  }
}
