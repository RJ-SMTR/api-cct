import { Injectable } from '@nestjs/common';
import { Pagador } from 'src/cnab/entity/pagamento/pagador.entity';
import { DataSource } from 'typeorm';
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
}
