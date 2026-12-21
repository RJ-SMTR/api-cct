import { Injectable } from '@nestjs/common';
import { Pagador } from 'src/cnab/entity/pagamento/pagador.entity';
import { DataSource, EntityManager } from 'typeorm';
import { ContaTransferencia, LinhaGuardador, Parcela } from './transferencia-arrecadacao.utils';

export type SituacaoPreparo = 'aguardandoAprovacao' | 'cancelado' | 'enviando' | 'enviado' | 'erroEnvio';
export type SituacaoTransferencia = SituacaoPreparo | 'efetivado' | 'rejeitado';

/** Transfers whose amount counts as already transferred (ARR-08). */
export const SITUACOES_TRANSFERIDAS: SituacaoTransferencia[] = ['enviando', 'enviado', 'efetivado'];
/** Transfers that reached the sending step: they mark the first registered cycle (ARR-50). */
const SITUACOES_REGISTRADAS: SituacaoTransferencia[] = ['enviando', 'enviado', 'erroEnvio', 'efetivado', 'rejeitado'];

export interface TransferenciaRegistro {
  id: number;
  conta: ContaTransferencia;
  pagadorDestinoId: number;
  valorCentavos: number;
  numeroDocumento: number | null;
  situacao: SituacaoTransferencia;
  ocorrencias: string | null;
  retornoEm: Date | null;
  parcelas: Parcela[];
}

export interface PreparoRegistro {
  id: number;
  cicloInicio: string;
  cicloFim: string;
  dataPagamento: string;
  situacao: SituacaoPreparo;
  origem: 'job' | 'manual';
  preparadoPor: string | null;
  preparadoEm: Date;
  aprovadoPor: string | null;
  aprovadoEm: Date | null;
  nsa: number | null;
  nomeArquivo: string | null;
  enviadoEm: Date | null;
  motivoCancelamento: string | null;
  transferencias: TransferenciaRegistro[];
}

export interface NovoPreparo {
  cicloInicio: string;
  cicloFim: string;
  dataPagamento: string;
  origem: 'job' | 'manual';
  /** Null when the job prepares. */
  preparadoPor: number | null;
  /** Only accounts with something to transfer; each amount is the sum of its parcels. */
  transferencias: { conta: ContaTransferencia; pagadorDestinoId: number; parcelas: Parcela[] }[];
}

/** Transfer as it leaves for the bank, with its document number. */
export interface TransferenciaEnviando {
  id: number;
  conta: ContaTransferencia;
  pagadorDestinoId: number;
  valorCentavos: number;
  numeroDocumento: number;
}

const COLUNAS_PREPARO = `p.id, p.ciclo_inicio::text AS "cicloInicio", p.ciclo_fim::text AS "cicloFim", p.data_pagamento::text AS "dataPagamento",
  p.situacao, p.origem, up."fullName" AS "preparadoPor", p.preparado_em AS "preparadoEm", ua."fullName" AS "aprovadoPor",
  p.aprovado_em AS "aprovadoEm", p.nsa, p.nome_arquivo AS "nomeArquivo", p.enviado_em AS "enviadoEm", p.motivo_cancelamento AS "motivoCancelamento"`;
const ORIGEM_PREPARO = `public.transferencia_arrecadacao_preparo p
  LEFT JOIN public."user" up ON up.id = p.preparado_por
  LEFT JOIN public."user" ua ON ua.id = p.aprovado_por`;

/** Persistence of the Arrecadação transfers (ADR 0026). Rows are never deleted: changes are `situacao` transitions. */
@Injectable()
export class TransferenciaArrecadacaoRepository {
  constructor(private readonly dataSource: DataSource) {}

  async pagadorArrecadacao(): Promise<Pagador | null> {
    const [pagador] = await this.dataSource.query(`SELECT * FROM public.pagador WHERE chave = 'arrecadacao'`);
    return pagador ?? null;
  }

  async pagadores(ids: number[]): Promise<Pagador[]> {
    return this.dataSource.query(`SELECT * FROM public.pagador WHERE id = ANY($1) ORDER BY id`, [ids]);
  }

  /** Guardador payment orders of the cycle (`dataOrdem` between both days), decimals as text. */
  async linhasGuardador(cicloInicio: string, cicloFim: string): Promise<LinhaGuardador[]> {
    return this.dataSource.query(
      `SELECT "userId", "dataOrdem"::text AS "dataOrdem", "valorRepasseGuardador"::text AS valor
         FROM public.ordem_pagamento_guardador
        WHERE "dataOrdem" BETWEEN $1 AND $2 AND "valorRepasseGuardador" IS NOT NULL
        ORDER BY "dataOrdem", "userId", id`,
      [cicloInicio, cicloFim],
    );
  }

  /** Cents already transferred to `conta` for each origin cycle (ARR-08); cycles without parcels get 0. */
  async jaTransferidoPorCiclo(conta: ContaTransferencia, ciclosInicio: string[]): Promise<Map<string, number>> {
    const linhas: { ciclo: string; centavos: string }[] = await this.dataSource.query(
      `SELECT pa.ciclo_inicio_origem::text AS ciclo, SUM(pa.valor_centavos)::text AS centavos
         FROM public.transferencia_arrecadacao_parcela pa
         JOIN public.transferencia_arrecadacao t ON t.id = pa.transferencia_id
        WHERE t.conta = $1 AND t.situacao = ANY($2) AND pa.ciclo_inicio_origem = ANY($3::date[])
        GROUP BY pa.ciclo_inicio_origem`,
      [conta, SITUACOES_TRANSFERIDAS, ciclosInicio],
    );
    const porCiclo = new Map(linhas.map((l) => [l.ciclo, Number(l.centavos)]));
    return new Map(ciclosInicio.map((ciclo) => [ciclo, porCiclo.get(ciclo) ?? 0]));
  }

  /** First cycle with a transfer that reached the sending step; null while there is none (ARR-50). */
  async primeiroCicloRegistrado(): Promise<string | null> {
    const [linha] = await this.dataSource.query(
      `SELECT MIN(p.ciclo_inicio)::text AS ciclo
         FROM public.transferencia_arrecadacao_preparo p
         JOIN public.transferencia_arrecadacao t ON t.preparo_id = p.id
        WHERE t.situacao = ANY($1)`,
      [SITUACOES_REGISTRADAS],
    );
    return linha?.ciclo ?? null;
  }

  /** Newest preparo of the cycle, whatever its state. */
  async preparoAtual(cicloInicio: string): Promise<PreparoRegistro | null> {
    const [preparo] = await this.preparos(`WHERE p.ciclo_inicio = $1 ORDER BY p.id DESC LIMIT 1`, [cicloInicio]);
    return preparo ?? null;
  }

  async preparoPorId(id: number): Promise<PreparoRegistro | null> {
    const [preparo] = await this.preparos(`WHERE p.id = $1`, [id]);
    return preparo ?? null;
  }

  /** Preparos from the newest cycle to the oldest; within a cycle, newest first (ARR-10). */
  async historico(limite = 200): Promise<PreparoRegistro[]> {
    return this.preparos(`ORDER BY p.ciclo_inicio DESC, p.id DESC LIMIT $1`, [limite]);
  }

  private async preparos(filtro: string, parametros: unknown[]): Promise<PreparoRegistro[]> {
    const preparos: Omit<PreparoRegistro, 'transferencias'>[] = await this.dataSource.query(
      `SELECT ${COLUNAS_PREPARO} FROM ${ORIGEM_PREPARO} ${filtro}`,
      parametros,
    );
    if (preparos.length === 0) return [];
    const transferencias = await this.transferenciasDe(preparos.map((p) => p.id));
    return preparos.map((p) => ({ ...p, transferencias: transferencias.get(p.id) ?? [] }));
  }

  private async transferenciasDe(preparoIds: number[]): Promise<Map<number, TransferenciaRegistro[]>> {
    const linhas: (Omit<TransferenciaRegistro, 'valorCentavos' | 'parcelas'> & {
      preparoId: number;
      valorCentavos: string;
      parcelas: { cicloInicioOrigem: string; centavos: string }[];
    })[] = await this.dataSource.query(
      `SELECT t.preparo_id AS "preparoId", t.id, t.conta, t.pagador_destino_id AS "pagadorDestinoId",
              t.valor_centavos::text AS "valorCentavos", t.numero_documento AS "numeroDocumento", t.situacao,
              t.ocorrencias, t.retorno_em AS "retornoEm",
              COALESCE((SELECT json_agg(json_build_object('cicloInicioOrigem', pa.ciclo_inicio_origem::text, 'centavos', pa.valor_centavos::text)
                                        ORDER BY pa.ciclo_inicio_origem DESC, pa.id)
                          FROM public.transferencia_arrecadacao_parcela pa WHERE pa.transferencia_id = t.id), '[]') AS parcelas
         FROM public.transferencia_arrecadacao t
        WHERE t.preparo_id = ANY($1)
        ORDER BY t.preparo_id, CASE t.conta WHEN 'bilhetagem' THEN 0 ELSE 1 END`,
      [preparoIds],
    );
    const porPreparo = new Map<number, TransferenciaRegistro[]>();
    for (const { preparoId, valorCentavos, parcelas, ...t } of linhas) {
      const lista = porPreparo.get(preparoId) ?? [];
      lista.push({
        ...t,
        valorCentavos: Number(valorCentavos),
        parcelas: parcelas.map((p) => ({ cicloInicioOrigem: p.cicloInicioOrigem, centavos: Number(p.centavos) })),
      });
      porPreparo.set(preparoId, lista);
    }
    return porPreparo;
  }

  /**
   * Stores a preparo waiting for approval (ARR-16) and cancels the one already waiting for the same cycle (ARR-17).
   * The transaction lock serialises concurrent preparos of a cycle; the partial unique index is the last barrier (ARR-03).
   */
  async gravarPreparo(novo: NovoPreparo): Promise<number> {
    return this.dataSource.transaction(async (manager) => {
      await manager.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`transf-arrec:${novo.cicloInicio}`]);
      await this.cancelarAguardando(manager, `p.ciclo_inicio = $1`, [novo.cicloInicio], 'Substituído por um novo preparo');
      const [{ id }] = await manager.query(
        `INSERT INTO public.transferencia_arrecadacao_preparo (ciclo_inicio, ciclo_fim, data_pagamento, situacao, origem, preparado_por)
         VALUES ($1, $2, $3, 'aguardandoAprovacao', $4, $5) RETURNING id`,
        [novo.cicloInicio, novo.cicloFim, novo.dataPagamento, novo.origem, novo.preparadoPor],
      );
      for (const transferencia of novo.transferencias) {
        const valorCentavos = transferencia.parcelas.reduce((soma, p) => soma + p.centavos, 0);
        const [{ id: transferenciaId }] = await manager.query(
          `INSERT INTO public.transferencia_arrecadacao (preparo_id, conta, pagador_destino_id, valor_centavos, situacao)
           VALUES ($1, $2, $3, $4, 'aguardandoAprovacao') RETURNING id`,
          [id, transferencia.conta, transferencia.pagadorDestinoId, valorCentavos],
        );
        for (const parcela of transferencia.parcelas) {
          await manager.query(
            `INSERT INTO public.transferencia_arrecadacao_parcela (transferencia_id, ciclo_inicio_origem, valor_centavos) VALUES ($1, $2, $3)`,
            [transferenciaId, parcela.cicloInicioOrigem, parcela.centavos],
          );
        }
      }
      return id as number;
    });
  }

  /** Locks the preparo row until the caller's transaction ends (ARR-33). */
  async travarPreparo(manager: EntityManager, id: number): Promise<Pick<PreparoRegistro, 'id' | 'cicloInicio' | 'cicloFim' | 'dataPagamento' | 'situacao'> | null> {
    const [preparo] = await manager.query(
      `SELECT id, ciclo_inicio::text AS "cicloInicio", ciclo_fim::text AS "cicloFim", data_pagamento::text AS "dataPagamento", situacao
         FROM public.transferencia_arrecadacao_preparo WHERE id = $1 FOR UPDATE`,
      [id],
    );
    return preparo ?? null;
  }

  /**
   * "Limpar preparo" on the screen: locks the preparo and cancels it only while it waits for approval, recording who
   * cleared it. Returns the situation found, or null when the preparo does not exist; nothing changes unless it was waiting.
   */
  async limpar(id: number, userId: number): Promise<SituacaoPreparo | null> {
    return this.dataSource.transaction(async (manager) => {
      const preparo = await this.travarPreparo(manager, id);
      if (!preparo) return null;
      if (preparo.situacao === 'aguardandoAprovacao') {
        const [usuario] = await manager.query(`SELECT "fullName" FROM public."user" WHERE id = $1`, [userId]);
        await this.cancelarAguardando(manager, `p.id = $1`, [id], `Preparo limpo por ${usuario?.fullName || `usuário ${userId}`}`);
      }
      return preparo.situacao;
    });
  }

  /** Cancels a preparo that is still waiting for approval, with the reason (ARR-29). */
  async cancelar(id: number, motivo: string, manager: EntityManager = this.dataSource.manager): Promise<void> {
    await this.cancelarAguardando(manager, `p.id = $1`, [id], motivo);
  }

  /**
   * Approval: records NSA and approver, moves the preparo and its transfers to `enviando` before anything is sent
   * (ARR-53) and gives each transfer a document number from its own sequence.
   */
  async marcarEnviando(manager: EntityManager, id: number, args: { nsa: number; aprovadoPor: number }): Promise<TransferenciaEnviando[]> {
    await manager.query(
      `UPDATE public.transferencia_arrecadacao_preparo SET situacao = 'enviando', nsa = $2, aprovado_por = $3, aprovado_em = now() WHERE id = $1`,
      [id, args.nsa, args.aprovadoPor],
    );
    const linhas = await manager.query(
      `UPDATE public.transferencia_arrecadacao
          SET situacao = 'enviando', numero_documento = nextval('public.transferencia_arrecadacao_numero_documento_seq')
        WHERE preparo_id = $1 AND situacao = 'aguardandoAprovacao'
        RETURNING id, conta, pagador_destino_id AS "pagadorDestinoId", valor_centavos::text AS "valorCentavos", numero_documento AS "numeroDocumento"`,
      [id],
    );
    // pg returns [rows, count] for UPDATE ... RETURNING through EntityManager.query.
    const transferencias: (Omit<TransferenciaEnviando, 'valorCentavos'> & { valorCentavos: string })[] = Array.isArray(linhas[0]) ? linhas[0] : linhas;
    return transferencias
      .map((t) => ({ ...t, valorCentavos: Number(t.valorCentavos) }))
      .sort((a, b) => (a.conta === b.conta ? 0 : a.conta === 'bilhetagem' ? -1 : 1));
  }

  async marcarEnviado(id: number, nomeArquivo: string): Promise<void> {
    await this.encerrarEnvio(id, 'enviado', nomeArquivo);
  }

  async marcarErroEnvio(id: number): Promise<void> {
    await this.encerrarEnvio(id, 'erroEnvio', null);
  }

  /** Transfer of the return line: by document number, among those that may have reached the bank (ARR-34). */
  async acharParaRetorno(numeroDocumento: number): Promise<{ id: number; preparoId: number; conta: ContaTransferencia; situacao: SituacaoTransferencia } | null> {
    const [transferencia] = await this.dataSource.query(
      `SELECT id, preparo_id AS "preparoId", conta, situacao FROM public.transferencia_arrecadacao
        WHERE numero_documento = $1 AND situacao IN ('enviando', 'enviado', 'erroEnvio')`,
      [numeroDocumento],
    );
    return transferencia ?? null;
  }

  async registrarRetorno(id: number, situacao: 'efetivado' | 'rejeitado', ocorrencias: string): Promise<void> {
    await this.dataSource.query(`UPDATE public.transferencia_arrecadacao SET situacao = $2, ocorrencias = $3, retorno_em = now() WHERE id = $1`, [
      id,
      situacao,
      ocorrencias,
    ]);
  }

  private async cancelarAguardando(manager: EntityManager, filtro: string, parametros: unknown[], motivo: string): Promise<void> {
    const ids: { id: number }[] = await manager.query(
      `SELECT p.id FROM public.transferencia_arrecadacao_preparo p WHERE p.situacao = 'aguardandoAprovacao' AND ${filtro}`,
      parametros,
    );
    if (ids.length === 0) return;
    const lista = ids.map((l) => l.id);
    await manager.query(
      `UPDATE public.transferencia_arrecadacao_preparo SET situacao = 'cancelado', motivo_cancelamento = $2 WHERE id = ANY($1)`,
      [lista, motivo],
    );
    await manager.query(`UPDATE public.transferencia_arrecadacao SET situacao = 'cancelado' WHERE preparo_id = ANY($1) AND situacao = 'aguardandoAprovacao'`, [lista]);
  }

  private async encerrarEnvio(id: number, situacao: 'enviado' | 'erroEnvio', nomeArquivo: string | null): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      await manager.query(
        `UPDATE public.transferencia_arrecadacao_preparo
            SET situacao = $2::varchar, nome_arquivo = COALESCE($3::varchar, nome_arquivo), enviado_em = CASE WHEN $2::varchar = 'enviado' THEN now() ELSE enviado_em END
          WHERE id = $1 AND situacao = 'enviando'`,
        [id, situacao, nomeArquivo],
      );
      await manager.query(`UPDATE public.transferencia_arrecadacao SET situacao = $2 WHERE preparo_id = $1 AND situacao = 'enviando'`, [id, situacao]);
    });
  }
}
