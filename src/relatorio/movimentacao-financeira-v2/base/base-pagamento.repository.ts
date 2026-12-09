import { Injectable, Logger, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { format } from 'date-fns';
import { isQueryCanceledError, RelatorioTimeoutError } from '../../utils/relatorio-timeout.error';
import { StatusPagamento } from '../../enum/statusRemessafinancial-movement';
import {
  pendenciaAgrupamentoNuncaEnviadoGuardador,
  pendenciaOrdemSoltaGuardador,
  pendenciaOrdemSoltaPermissionario,
  pendenciaRejeitadaGuardador,
  pendenciaRejeitadaPermissionario,
} from '../../novo-remessa/queries/regras-pendencia';
import { GUARDADOR_CONSORCIO_CASE, guardadorValorPendenciaPaga } from '../../novo-remessa/queries/guardador-novo-remessa-query-builder';
import { buildCodigoErroSql } from '../../novo-remessa/queries/descricao-erro';
import { chaveOrdemAlfabeticaSql } from '../../utils/ordem-alfabetica-sql';
import { buildConsorcioCaseSql, buildConsorcioDaOrdemSql, CONSORCIOS, INSTITUTIONAL_CPF_CNPJ, MODAIS } from '../status/consorcio-resolver';
import { resolveInicioAPagar } from '../status/data-minima-a-pagar';
import { buildEleicaoStatusPagamentoCaseSql, buildStatusPagamentoCaseSql } from '../status/status-resolver';
import {
  ABATIMENTO_DUPLICIDADE_CTES,
  abatimentoDuplicidadeJoin,
  abatimentoDuplicidadeJoinComPai,
  naoEhAbatimentoDuplicidade,
  statusComAbatimentoDuplicidade,
} from '../status/abatimento-duplicidade';

export type Perfil = 'permissionario' | 'guardador';

export interface BasePagamentoFilter {
  dataInicio: Date;
  dataFim: Date;
  statuses?: StatusPagamento[];
  valorMin?: number;
  valorMax?: number;
  // Listagem e exportacao: ordens sem favorecido saem das linhas e aparecem so no resumo.
  excluirSemFavorecido?: boolean;
  // Favorecido/Consorcio/Modal (T3, Permissionario apenas - Guardador nesta camada so suporta
  // userIds, sem a distincao modal/consorcio que nao existe nesse perfil). "Nenhum selecionado"
  // (nem userIds nem consorcio) normaliza para o mesmo comportamento de todosVanzeiros=true
  // (ADR 0014), aplicado dentro do repository - nao precisa ser setado explicitamente pelo
  // chamador.
  userIds?: number[];
  consorcioNome?: string[];
  todosConsorcios?: boolean;
  // Guardador: "Todos os guardadores" selecionado. Com "Todas as associacoes" vira uniao (todos os guardadores +
  // pagamento das associacoes); com associacao especifica nao muda nada (so os guardadores dela); sozinho e' o mesmo
  // que nenhum filtro.
  todosGuardadores?: boolean;
  // Guardador: com consorcioNome, so entra o guardador vinculado a TODAS as associacoes da lista (ex. ANGLAE e
  // SINGAERJ ao mesmo tempo), sem o pagamento proprio das associacoes. Ignorado sem consorcioNome.
  exigirTodasAssociacoes?: boolean;
  // Sem o flag, favorecido bloqueado fica de fora; com ele, so os bloqueados. Ordem sem usuario
  // (pu NULL) continua visivel no modo padrao e nunca aparece em desativados.
  desativados?: boolean;
}

/** Dados extras por linha do relatorio (ver BasePagamentoRepository.enriquecerLinhas). */
export interface LinhaEnriquecida {
  email: string | null;
  codBanco: number | null;
  nomeBanco: string | null;
  /** dd/MM/yyyy; so preenchida quando a data efetiva deve aparecer no relatorio. */
  dataEfetivaPagamento: string | null;
}

export interface BasePagamentoRow {
  dataReferencia: Date;
  nomes: string;
  cpfCnpj: string;
  nomeConsorcio: string | null;
  valor: string;
  status: StatusPagamento;
  // Codigo(s) de ocorrencia do banco (motivoStatusRemessa), so em linha de Estorno/Rejeitado;
  // lista separada por virgula quando a linha soma lotes. Vira a descricaoErro da tela e do
  // export (getDescricaoErro) - sem ele toda linha de erro saia "Motivo nao informado pelo banco".
  codigoErro?: string | null;
  // Chave estavel por linha (ver CURSOR_ORDER_BY); ausente nas linhas de Eleicao, que nao paginam
  // por cursor. Nunca vai para as colunas de saida (toExportRow escolhe os campos).
  chaveLinha?: string;
  // Motivo do status, hoje so do "Abatimento por duplicidade" (Guardador); null nas demais linhas.
  motivo?: string | null;
}

// Totals by status bucket, same shape as RelatorioFinancialMovementNovoRemessaSummaryDto.
export interface BasePagamentoSummaryTotals {
  count: number;
  valorTotal: number;
  valorPago: number;
  valorRejeitado: number;
  valorEstornado: number;
  valorAguardandoPagamento: number;
  valorAPagar: number;
  valorPendente: number;
  valorPendenciaPaga: number;
  valorAbatimentoDuplicidade: number;
  valorSemFavorecido: number;
}

// One Consolidado group (favorecido or consorcio) with its total and its A Pagar total.
export interface BasePagamentoTotalPorGrupo {
  nome: string | null;
  cpfCnpj?: string | null;
  valor: number;
  valorAPagar: number;
}

// Guardador: an association's own payment and the value of the guardadores linked to it, under the report filters.
export interface BasePagamentoTotalPorAssociacao {
  nome: string;
  valorAssociacao: number;
  valorGuardadores: number;
}

// Keyset cursor (T4, AC-19/ADR 0002): every field of BasePagamentoRow doubles as a
// tie-breaker, in the exact order used by CURSOR_ORDER_BY/CURSOR_TUPLE_COMPARE below - not
// opaque to the frontend (ADR 0021 decision 6), same as the legacy Guardador cursor shape. Not
// a subset (the bug this fixes, in the legacy Permissionario cursor, was using fewer columns
// than the "grouped" source actually distinguishes rows by).
export interface BasePagamentoCursor {
  dataReferencia: Date | string | null;
  nomes: string | null;
  cpfCnpj: string | null;
  nomeConsorcio: string | null;
  status: string | null;
  valor: string | null;
  // Opcional: um cliente que ainda nao envia cursorChaveLinha continua paginando pelas 6 colunas.
  chaveLinha?: string | null;
}

export interface BasePagamentoPage {
  rows: BasePagamentoRow[];
  // null means "no more rows" - never a cursor that would repeat the last page.
  nextCursor: BasePagamentoCursor | null;
}

// Mesma lista de expressoes no ORDER BY e na comparacao de tupla do keyset: com ORDER BY na
// coluna pura, NULL ordena por ultimo mas COALESCE(nomes, '') o trata como menor valor, e a linha
// sem favorecido sumia num corte de pagina. Row comparison do Postgres tambem nao aceita NULL, por
// isso o COALESCE nos dois lados. Efeito visivel: linhas sem favorecido vem primeiro.
// Nome antes da data: relatorio sempre em ordem alfabetica, qualquer filtro, na tela e no export.
// O nome usa a mesma ordem do Consolidado (pt-BR, espaco contando - chaveOrdemAlfabeticaSql).
const CURSOR_TUPLE = `
  ${chaveOrdemAlfabeticaSql('nomes')},
  "dataReferencia",
  COALESCE("cpfCnpj", ''),
  COALESCE("nomeConsorcio", ''),
  COALESCE(status, ''),
  COALESCE(valor::numeric, 0)
`;

// chaveLinha desempata linhas identicas nas 6 colunas (que o keyset perdia num corte de pagina):
// prefixo da fonte + id da linha, sempre texto, comparado na collation padrao como o ORDER BY.
const CURSOR_ORDER_BY = `${CURSOR_TUPLE}, "chaveLinha"`;

// Dois pontos de resolucao porque os aliases disponiveis diferem por fonte: "nunca_enviada" tem a
// tabela de ordem em si (op), "agrupada" so tem o representante trazido pela LATERAL. Permissionario:
// consorcio da ordem, como o Dashboard de Pagamentos (buildConsorcioDaOrdemSql). Guardador resolve pela
// associacao (mesmo CASE do legado, depende do join com "assoc" abaixo).
const NOME_CONSORCIO_NUNCA_ENVIADA: Record<Perfil, string> = {
  permissionario: buildConsorcioDaOrdemSql('pu', 'op'),
  guardador: GUARDADOR_CONSORCIO_CASE,
};

const NOME_CONSORCIO_AGRUPADA: Record<Perfil, string> = {
  permissionario: buildConsorcioDaOrdemSql('pu', 'representante'),
  guardador: GUARDADOR_CONSORCIO_CASE,
};

// public."user"."roleId" do guardador (associacoes tem pagamento proprio, mas nao sao guardadores).
const GUARDADOR_ROLE_ID = 6;

// Associacoes agregadas uma vez por usuario (um guardador pode ter mais de uma): o join nao
// multiplica a linha de pagamento. Mesmo desenho do legado (GUARDADOR_ASSOCIACAO_CTE).
const ASSOCIACAO_CTE: Record<Perfil, string> = {
  permissionario: '',
  guardador: `assoc AS MATERIALIZED (
        SELECT
          ur.user_id,
          STRING_AGG(a."fullName", ' / ' ORDER BY a."fullName") AS "fullName",
          ARRAY_AGG(UPPER(TRIM(a."fullName"))) AS "nomesUpper"
        FROM user_relationships ur
        INNER JOIN public."user" a ON a.id = ur.related_user_id
        WHERE a."fullName" IS NOT NULL
        GROUP BY ur.user_id
      ),`,
};

const ASSOCIACAO_JOIN: Record<Perfil, string> = {
  permissionario: '',
  guardador: 'LEFT JOIN assoc ON assoc.user_id = pu.id',
};

// ordem_pagamento_guardador nao tem coluna nomeConsorcio - so o Permissionario precisa dela na
// LATERAL (o alias de saida precisa se chamar "nomeConsorcio" para casar com o CASE acima).
const REPRESENTANTE_EXTRA_COLUMN: Record<Perfil, string> = {
  permissionario: ', rep."nomeConsorcio"',
  guardador: '',
};

// "Abatimento por duplicidade" (abatimento-duplicidade.ts) so existe para Guardador: o Permissionario
// nao tem pagamento indevido descontado na remessa. Em cada fonte com detalhe_a ("da"), o Guardador
// junta o abatimento da linha e o status dele prevalece; as demais fontes saem com motivo NULL.
interface AbatimentoPerfil {
  ctes: string;
  join: (daAlias: string) => string;
  // Pendencia Paga: o desconto fica no lancamento do PAI; a filha sai como abatimento quando ele o tem.
  joinPendencia: (daAlias: string | null, paiIdSql: string) => string;
  status: (statusSql: string) => string;
  motivo: string;
  // Status 4 so entra em "agrupada" quando e' o lancamento zerado pelo abatimento.
  agrupadaStatus: string;
  // Fora das fontes de Rejeitado/Estorno: o lancamento zerado ja sai como abatimento em "agrupada".
  foraDoRejeitado: (daAlias: string) => string;
}

const ABATIMENTO: Record<Perfil, AbatimentoPerfil> = {
  permissionario: {
    ctes: '',
    join: () => '',
    joinPendencia: () => '',
    status: (statusSql) => statusSql,
    motivo: 'NULL::text',
    agrupadaStatus: 'oph."statusRemessa" NOT IN (4, 5)',
    foraDoRejeitado: () => '',
  },
  guardador: {
    ctes: ABATIMENTO_DUPLICIDADE_CTES,
    join: abatimentoDuplicidadeJoin,
    joinPendencia: abatimentoDuplicidadeJoinComPai,
    status: statusComAbatimentoDuplicidade,
    motivo: 'ab.motivo',
    agrupadaStatus: '(oph."statusRemessa" NOT IN (4, 5) OR (oph."statusRemessa" = 4 AND ab."detalheAId" IS NOT NULL))',
    foraDoRejeitado: (daAlias) => `AND ${naoEhAbatimentoDuplicidade(daAlias)}`,
  },
};

const ORDEM_TABLE: Record<Perfil, string> = {
  permissionario: 'ordem_pagamento',
  guardador: 'ordem_pagamento_guardador',
};

// ordem_pagamento_guardador has no dataCaptura column (only dataOrdem) - it stands in as the
// "never-grouped" cutoff date for that profile.
const DATA_CAPTURA_COLUMN: Record<Perfil, string> = {
  permissionario: 'dataCaptura',
  guardador: 'dataOrdem',
};

const VALOR_COLUMN: Record<Perfil, string> = {
  permissionario: 'valor',
  guardador: 'valorRepasseGuardador',
};

// Pendencia Paga/Pendencia de Pagamento (T5, ADR 0021) sao lidas sempre pela ordem_pagamento_
// agrupado - guardador nao tem tabela propria para essas duas fontes (ordem_pagamento_guardador
// so entra via a LATERAL "representante", igual as fontes acima).
const AGRUPAMENTO_SEM_FILHAS = (alias: string) =>
  `NOT EXISTS (SELECT 1 FROM ordem_pagamento_agrupado filha WHERE filha."ordemPagamentoAgrupadoId" = ${alias}.id)`;

const representanteLateral = (perfil: Perfil, ordemTable: string) => `
  INNER JOIN LATERAL (
    SELECT rep."userId"${REPRESENTANTE_EXTRA_COLUMN[perfil]} FROM ${ordemTable} rep WHERE rep."ordemPagamentoAgrupadoId" = opa.id LIMIT 1
  ) representante ON true
  LEFT JOIN public."user" pu ON pu.id = representante."userId"
  ${ASSOCIACAO_JOIN[perfil]}
`;

function resolveElegibilidadeRejeitado(perfil: Perfil): string {
  return perfil === 'guardador'
    ? pendenciaRejeitadaGuardador({ oph: 'oph', da: 'da', opa: 'opa', pu: 'pu' })
    : pendenciaRejeitadaPermissionario({ oph: 'oph', da: 'da', opa: 'opa', users: ['pu'] });
}

// T6 (ADR 0021/AC-18): "Pendentes" (OPs atrasadas) reusa regras-pendencia.ts como fonte de
// verdade - a mesma elegibilidade que a geracao real de remessa usa pra decidir o que
// reprocessar, nunca re-derivada. pendenciaOrdemSoltaPermissionario ja devolve um fragmento
// "AND ..." (espera que o chamador tenha filtrado a ordem solta antes); pendenciaOrdemSolta
// Guardador devolve uma condicao booleana completa (inclui o proprio "ordemPagamentoAgrupado
// Id IS NULL"), por isso entra entre parenteses com "AND" na frente.
function resolveElegibilidadePendenteOrdemSolta(perfil: Perfil): string {
  return perfil === 'guardador'
    ? `AND (${pendenciaOrdemSoltaGuardador('op', 'pu')})`
    : pendenciaOrdemSoltaPermissionario('op', 'pu');
}

// Mesma regra acima, mas como expressao booleana pura (sem "AND" na frente) - usada para
// EXCLUIR da fonte "A Pagar nunca enviado" o que ja e Pendente, pra nao duplicar a mesma ordem
// solta nos dois buckets (A Pagar teria janela aberta, sem corte de 10 dias/elegibilidade).
// pendenciaOrdemSoltaPermissionario devolve um fragmento "AND x AND y..."; "(TRUE AND x AND y)"
// o transforma numa condicao booleana valida sem reescrever o fragmento.
function resolveCondicaoPendenteOrdemSolta(perfil: Perfil): string {
  return perfil === 'guardador'
    ? `(${pendenciaOrdemSoltaGuardador('op', 'pu')})`
    : `(TRUE ${pendenciaOrdemSoltaPermissionario('op', 'pu')})`;
}

// Resolve a lista de nomeConsorcio aceitos no filtro final e se os CNPJs institucionais devem
// ser excluidos - so se aplica ao Permissionario (Guardador nao tem esse conceito nesta
// camada, T3). Espelha a Desired Behavior de docs/tasks/T3.md:
// - userIds especifico: sem restricao de consorcio/modal (favorecido ja escolhido a dedo).
// - consorcioNome especifico ou todosConsorcios: lista correspondente, CNPJs institucionais
//   inclusos, sem restricao a modais (ADR 0018).
// - nada selecionado (nem userIds, nem consorcio): só modais, CNPJs institucionais excluidos
//   (ADR 2026-11-04/MODAIS_FILTER) - mesmo efeito de "Favorecido = Todos" default (ADR 0014).
function resolveConsorcioFilter(perfil: Perfil, filter: BasePagamentoFilter): { nomeConsorcioList: string[] | null; excludeInstitutional: boolean } {
  if (perfil === 'guardador') {
    return { nomeConsorcioList: null, excludeInstitutional: false };
  }
  const consorciosSelecionados = resolveConsorciosSelecionados(filter);
  if (consorciosSelecionados) {
    return { nomeConsorcioList: consorciosSelecionados, excludeInstitutional: false };
  }
  if (filter.userIds?.length) {
    return { nomeConsorcioList: null, excludeInstitutional: false };
  }
  return { nomeConsorcioList: MODAIS.map((nome) => nome.toUpperCase()), excludeInstitutional: true };
}

// Lista de consorcios pedida explicitamente (consorcioNome, senao todosConsorcios), ja em
// uppercase para casar com o UPPER(TRIM(...)) da coluna; null quando nenhum foi pedido.
function resolveConsorciosSelecionados(filter: Pick<BasePagamentoFilter, 'consorcioNome' | 'todosConsorcios'>): string[] | null {
  if (filter.consorcioNome?.length) {
    return filter.consorcioNome.map((nome) => nome.trim().toUpperCase());
  }
  if (filter.todosConsorcios) {
    // CONSORCIOS tem grafia mista (ex. "Internorte") - o legado so faz UPPER(TRIM()) no branch
    // de consorcio especifico, aqui os dois sao tratados igual.
    return CONSORCIOS.map((nome) => nome.toUpperCase());
  }
  return null;
}

function condicaoBloqueado(filter: Pick<BasePagamentoFilter, 'desativados'>): string {
  return filter.desativados ? 'AND pu.bloqueado = true' : 'AND pu.bloqueado IS NOT TRUE';
}

// Filtro por favorecido comum a todas as fontes de "combinado" - um unico fragmento para nenhum
// ramo de UNION ficar sem a condicao de bloqueado.
function resolveFiltroFavorecido(perfil: Perfil, filter: BasePagamentoFilter): { sql: string; params: unknown[] } {
  const associacao = resolveFiltroAssociacao(perfil, filter);
  return {
    sql: `AND ($6::integer[] IS NULL OR pu.id = ANY($6))
          ${condicaoBloqueado(filter)}
          ${associacao.sql}`,
    params: associacao.params,
  };
}

// The payment row of an association itself (SINGAERJ/ANGLAE): its user is the related side of a guardador link.
const PAGAMENTO_DA_ASSOCIACAO = `EXISTS (SELECT 1 FROM user_relationships ur_assoc WHERE ur_assoc.related_user_id = pu.id)`;

// So o pagamento proprio das associacoes (sem guardador selecionado): a lista de ids das associacoes e' calculada uma
// vez (InitPlan) e filtra pu.id direto. Com o EXISTS acima sozinho o Postgres so descartava as linhas no fim e a
// consulta ficava ~6x mais lenta (api_test: 6,1 s contra 1 s; HML: ~45 s). $10 = nomes em maiusculas, ou ausente.
const somentePagamentoDasAssociacoes = (comNomes: boolean) =>
  `AND pu.id = ANY(ARRAY(
        SELECT a.id FROM public."user" a
        WHERE a.id IN (SELECT ur_assoc.related_user_id FROM user_relationships ur_assoc)
        ${comNomes ? 'AND UPPER(TRIM(a."fullName")) = ANY($10::text[])' : ''}
      ))`;

// Guardador: todosConsorcios ("Todas as Associacoes") tem precedencia sobre consorcioNome. Regra de
// Rayanne (2026-11-13): o filtro de associacao traz os guardadores vinculados E o pagamento da propria
// associacao (o legado nunca trazia esse pagamento: divergencia registrada). Sem filtro ("Todos os
// guardadores") so entra quem tem o papel de guardador, como no legado, sem o pagamento da associacao.
// "Todos os guardadores" + "Todas as associacoes" e' uniao: todo guardador, com ou sem associacao, mais o pagamento
// das associacoes. "Todos os guardadores" + associacao especifica = so os guardadores daquela associacao e o pagamento
// dela, igual a associacao sozinha (regra de Rayanne, 2026-11-18: ANGLAE + Todos nao traz guardador do SINGAERJ, e
// vice-versa).
// Sem guardador selecionado (nem "Todos" nem especificos) + associacao(oes), inclusive "Todas": so o pagamento proprio
// das associacoes, sem os guardadores (regra de Rayanne, 2026-11-18: "deveria exibir somente os nomes das associacoes
// com o seu valor").
// Associacao = usuario apontado por user_relationships.related_user_id.
// $10 so entra na lista de parametros quando o SQL o referencia.
function resolveFiltroAssociacao(perfil: Perfil, filter: BasePagamentoFilter): { sql: string; params: unknown[] } {
  if (perfil !== 'guardador') return { sql: '', params: [] };
  const guardadores = filter.todosGuardadores ? `pu."roleId" = ${GUARDADOR_ROLE_ID}` : null;
  const semGuardador = !filter.todosGuardadores && !filter.userIds?.length;
  if (filter.todosConsorcios && semGuardador) {
    return { sql: somentePagamentoDasAssociacoes(false), params: [] };
  }
  if (filter.todosConsorcios) {
    return {
      sql: `AND (${guardadores ?? `(pu."roleId" = ${GUARDADOR_ROLE_ID} AND assoc."nomesUpper" IS NOT NULL)`} OR ${PAGAMENTO_DA_ASSOCIACAO})`,
      params: [],
    };
  }
  // Guardadores vinculados a todas as associacoes pedidas ao mesmo tempo (@> = contem todas). Tem precedencia sobre
  // qualquer outra selecao de guardador: a intersecao e' o pedido explicito. Pagamento da associacao nao entra: nao e' guardador.
  if (filter.consorcioNome?.length && filter.exigirTodasAssociacoes) {
    return {
      // Ids dos guardadores vinculados a todas as associacoes da lista, calculados uma vez (InitPlan): com o @> sobre
      // assoc o Postgres so descartava as linhas no fim (api_test: ~8,5 s contra ~1,5 s de "Todos + Todas").
      sql: `AND pu."roleId" = ${GUARDADOR_ROLE_ID} AND pu.id = ANY(ARRAY(
              SELECT ur_ambas.user_id
              FROM user_relationships ur_ambas
              INNER JOIN public."user" a_ambas ON a_ambas.id = ur_ambas.related_user_id
              WHERE UPPER(TRIM(a_ambas."fullName")) = ANY($10::text[])
              GROUP BY ur_ambas.user_id
              HAVING COUNT(DISTINCT UPPER(TRIM(a_ambas."fullName"))) = cardinality($10::text[])
            ))`,
      params: [filter.consorcioNome.map((nome) => nome.trim().toUpperCase())],
    };
  }
  if (filter.consorcioNome?.length && semGuardador) {
    return {
      sql: somentePagamentoDasAssociacoes(true),
      params: [filter.consorcioNome.map((nome) => nome.trim().toUpperCase())],
    };
  }
  if (filter.consorcioNome?.length) {
    return {
      sql: `AND ((pu."roleId" = ${GUARDADOR_ROLE_ID} AND assoc."nomesUpper" && $10::text[])
             OR (${PAGAMENTO_DA_ASSOCIACAO} AND UPPER(TRIM(pu."fullName")) = ANY($10::text[])))`,
      params: [filter.consorcioNome.map((nome) => nome.trim().toUpperCase())],
    };
  }
  // "Todos os guardadores": the guardadores' value only, never the association's own payment row (same as the
  // legacy, which requires the role always). An order with no user drops out too, as in the legacy.
  return { sql: `AND pu."roleId" = ${GUARDADOR_ROLE_ID}`, params: [] };
}

// ADR 0023: report queries stop after this limit (Postgres statement_timeout) instead of holding a
// connection indefinitely after the user gives up. Overridable by env and, in tests, by the constructor.
export const DEFAULT_REPORT_STATEMENT_TIMEOUT_MS = 120_000;

export interface BasePagamentoRepositoryOptions {
  statementTimeoutMs?: number;
  // T12: extra time the API waits for Postgres to cancel before answering the timeout itself.
  appTimeoutGraceMs?: number;
}

// T12: the load balancer cuts the connection at ~180 s; the API answers the 504 well before that.
export const DEFAULT_REPORT_APP_TIMEOUT_GRACE_MS = 5_000;

export function resolveReportStatementTimeoutMs(value: unknown): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : DEFAULT_REPORT_STATEMENT_TIMEOUT_MS;
}

@Injectable()
export class BasePagamentoRepository {
  private readonly statementTimeoutMs: number;
  private readonly appTimeoutGraceMs: number;
  private readonly logger = new Logger(BasePagamentoRepository.name);

  // The options argument is not injected by Nest (only DataSource is); specs build the repository directly.
  constructor(
    private readonly dataSource: DataSource,
    @Optional() options?: BasePagamentoRepositoryOptions,
  ) {
    this.statementTimeoutMs = resolveReportStatementTimeoutMs(options?.statementTimeoutMs ?? process.env.RELATORIO_STATEMENT_TIMEOUT_MS);
    this.appTimeoutGraceMs = options?.appTimeoutGraceMs ?? DEFAULT_REPORT_APP_TIMEOUT_GRACE_MS;
  }

  // Dados por linha que a consulta agrupada nao traz (nao ha join com usuario/banco nem com o detalhe_a na query
  // principal, que tem varias fontes unidas e cursor de paginacao): e-mail, banco do favorecido e a data efetiva do
  // pagamento. Roda so sobre as linhas da pagina (ou do lote do export), em consultas leves por chave.
  //  - e-mail / cod. banco / nome do banco: usuario (cpfCnpj) + banco (bankCode);
  //  - data efetiva (devolvida em dd/MM/yyyy): Pendencia Paga sempre mostra; os demais status so quando a
  //    dataEfetivacao do detalhe_a difere da data de tentativa (dataReferencia). O detalhe_a vem da chaveLinha
  //    ("agrupada:<id>" ou "pendencia_paga:<id>"); sem detalhe (ex.: passo 0), pendencia paga cai na dataReferencia.
  async enriquecerLinhas(rows: BasePagamentoRow[]): Promise<LinhaEnriquecida[]> {
    if (rows.length === 0) return [];

    const cpfs = [...new Set(rows.map((r) => r.cpfCnpj).filter((cpf): cpf is string => Boolean(cpf)))];
    const chaveDetalhe = (row: BasePagamentoRow): number | null => {
      const match = /^(?:agrupada|pendencia_paga):(\d+)$/.exec(row.chaveLinha ?? '');
      return match ? Number(match[1]) : null;
    };
    const detalheIds = [...new Set(rows.map(chaveDetalhe).filter((id): id is number => id !== null))];

    const [usuarios, detalhes] = await Promise.all([
      cpfs.length > 0
        ? this.runReportQuery<{ cpf: string; email: string | null; codBanco: number | null; nomeBanco: string | null }>(
            `SELECT u."cpfCnpj" AS cpf, u.email, u."bankCode" AS "codBanco", b.name AS "nomeBanco"
             FROM "user" u
             LEFT JOIN bank b ON b.code = u."bankCode"
             WHERE u."cpfCnpj" = ANY($1::text[])`,
            [cpfs],
          )
        : Promise.resolve([]),
      detalheIds.length > 0
        ? this.runReportQuery<{ id: number; efetivacao: string | null; vencimento: string | null }>(
            `SELECT da.id,
                    TO_CHAR(da."dataEfetivacao", 'YYYY-MM-DD') AS efetivacao,
                    TO_CHAR(da."dataVencimento", 'YYYY-MM-DD') AS vencimento
             FROM detalhe_a da
             WHERE da.id = ANY($1::int[])`,
            [detalheIds],
          )
        : Promise.resolve([]),
    ]);

    const usuarioPorCpf = new Map<string, (typeof usuarios)[number]>();
    for (const usuario of usuarios) {
      if (!usuarioPorCpf.has(usuario.cpf)) usuarioPorCpf.set(usuario.cpf, usuario);
    }
    const detalhePorId = new Map(detalhes.map((d) => [Number(d.id), d]));
    const paraBr = (iso: string): string => iso.split('-').reverse().join('/');

    return rows.map((row) => {
      const usuario = usuarioPorCpf.get(row.cpfCnpj);
      const detalheId = chaveDetalhe(row);
      const detalhe = detalheId !== null ? detalhePorId.get(detalheId) : undefined;
      const referencia = format(new Date(row.dataReferencia), 'yyyy-MM-dd');

      let efetiva: string | null = null;
      if (row.status === StatusPagamento.PENDENCIA_PAGA) {
        efetiva = detalhe?.efetivacao ?? detalhe?.vencimento ?? referencia;
      } else if (detalhe?.efetivacao && detalhe.efetivacao !== referencia) {
        efetiva = detalhe.efetivacao;
      }

      return {
        email: usuario?.email ?? null,
        codBanco: usuario?.codBanco ?? null,
        nomeBanco: usuario?.nomeBanco ?? null,
        dataEfetivaPagamento: efetiva ? paraBr(efetiva) : null,
      };
    });
  }

  // Runs a report query in its own read-only transaction with SET LOCAL statement_timeout, so the limit
  // never outlives the transaction on the pooled connection. SET cannot take a bind parameter: the value is
  // an integer validated by resolveReportStatementTimeoutMs.
  //
  // T12 (ADR 0023): on homolog a 1-year query was cut by the load balancer at ~184 s without the 504, although
  // Postgres honors the limit. The API keeps its own timer (limit + appTimeoutGraceMs): when it fires, it cancels
  // the query in Postgres (pg_cancel_backend), logs it and answers RelatorioTimeoutError right away. The
  // connection is released only when the abandoned query really ends, never while it is still busy.
  async runReportQuery<T = any>(sql: string, params: unknown[]): Promise<T[]> {
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    const inicio = Date.now();
    let pid: number | undefined;

    const execucao = (async (): Promise<T[]> => {
      try {
        await queryRunner.query('START TRANSACTION READ ONLY');
        await queryRunner.query(`SET LOCAL statement_timeout = ${this.statementTimeoutMs}`);
        const [backend] = await queryRunner.query('SELECT pg_backend_pid() AS pid');
        pid = backend?.pid;
        const rows: T[] = await queryRunner.query(sql, params);
        await queryRunner.query('COMMIT');
        return rows;
      } catch (error) {
        await queryRunner.query('ROLLBACK').catch(() => undefined);
        if (isQueryCanceledError(error)) {
          this.logger.warn(`Consulta de relatorio cancelada pelo Postgres apos ${Date.now() - inicio} ms (limite ${this.statementTimeoutMs} ms)`);
          throw new RelatorioTimeoutError(this.statementTimeoutMs);
        }
        throw error;
      } finally {
        await queryRunner.release();
      }
    })();

    let timer: NodeJS.Timeout | undefined;
    const limiteDaApi = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        this.logger.warn(
          `Consulta de relatorio sem resposta apos ${Date.now() - inicio} ms (limite ${this.statementTimeoutMs} ms): cancelando no Postgres (pid ${pid ?? 'desconhecido'})`,
        );
        if (pid !== undefined) {
          this.dataSource.query('SELECT pg_cancel_backend($1)', [pid]).catch(() => undefined);
        }
        reject(new RelatorioTimeoutError(this.statementTimeoutMs));
      }, this.statementTimeoutMs + this.appTimeoutGraceMs);
    });

    try {
      return await Promise.race([execucao, limiteDaApi]);
    } finally {
      clearTimeout(timer);
      // The abandoned query still settles later; its error must not become an unhandled rejection.
      execucao.catch(() => undefined);
    }
  }

  async findGroupedRows(perfil: Perfil, filter: BasePagamentoFilter): Promise<BasePagamentoRow[]> {
    const { sql, params } = this.buildCombinadoSql(perfil, filter);
    return this.runReportQuery(`${sql}\n      ORDER BY ${CURSOR_ORDER_BY}`, params);
  }

  // Summary totals by status bucket computed in Postgres (ADR 0023): same result as summing the rows of
  // findGroupedRows in JS (buildSummaryFromRows), without bringing tens of thousands of rows to Node. Rows
  // without favorecido stay out of count/valorTotal and only feed valorSemFavorecido.
  async findSummaryTotals(perfil: Perfil, filter: BasePagamentoFilter): Promise<BasePagamentoSummaryTotals> {
    const { sql, params } = this.buildCombinadoSql(perfil, filter);
    const somaPorStatus = (status: StatusPagamento) =>
      `COALESCE(SUM(valor) FILTER (WHERE nomes IS NOT NULL AND status = '${status}'), 0)::float8`;
    const [totais] = await this.runReportQuery<BasePagamentoSummaryTotals>(
      `
      SELECT
        COUNT(*) FILTER (WHERE nomes IS NOT NULL)::int AS count,
        COALESCE(SUM(valor) FILTER (WHERE nomes IS NOT NULL), 0)::float8 AS "valorTotal",
        ${somaPorStatus(StatusPagamento.PAGO)} AS "valorPago",
        ${somaPorStatus(StatusPagamento.ERRO_REJEITADO)} AS "valorRejeitado",
        ${somaPorStatus(StatusPagamento.ERRO_ESTORNO)} AS "valorEstornado",
        ${somaPorStatus(StatusPagamento.AGUARDANDO_PAGAMENTO)} AS "valorAguardandoPagamento",
        ${somaPorStatus(StatusPagamento.A_PAGAR)} AS "valorAPagar",
        ${somaPorStatus(StatusPagamento.PENDENTES)} AS "valorPendente",
        ${somaPorStatus(StatusPagamento.PENDENCIA_PAGA)} AS "valorPendenciaPaga",
        ${somaPorStatus(StatusPagamento.ABATIMENTO_DUPLICIDADE)} AS "valorAbatimentoDuplicidade",
        COALESCE(SUM(valor) FILTER (WHERE nomes IS NULL), 0)::float8 AS "valorSemFavorecido"
      FROM (${sql}) linhas
      `,
      params,
    );
    return totais;
  }

  // Consolidado by favorecido computed in Postgres (ADR 0023): one row per "nomes" with its total and its A Pagar
  // total, same grouping as VanzeiroAggregatorService used to do in JS over findGroupedRows. cpfCnpj is the one of
  // the group's first row in CURSOR_ORDER_BY (the order findGroupedRows returned). The NULL "nomes" group is the
  // value without favorecido. somenteIndividuais keeps only CPFs (up to 11 digits) and never drops that NULL group.
  async findTotaisPorFavorecido(
    perfil: Perfil,
    filter: BasePagamentoFilter,
    options: { somenteIndividuais?: boolean } = {},
  ): Promise<{ grupos: (BasePagamentoTotalPorGrupo & { nome: string })[]; valorSemFavorecido: number }> {
    const { sql, params } = this.buildCombinadoSql(perfil, filter);
    const recorteIndividual = options.somenteIndividuais ? `AND "cpfCnpj" <> '' AND length("cpfCnpj") <= 11` : '';
    const linhas = await this.runReportQuery<BasePagamentoTotalPorGrupo>(
      `
      SELECT
        nomes AS nome,
        (array_agg("cpfCnpj" ORDER BY ${CURSOR_ORDER_BY}))[1] AS "cpfCnpj",
        SUM(valor)::float8 AS valor,
        COALESCE(SUM(valor) FILTER (WHERE status = '${StatusPagamento.A_PAGAR}'), 0)::float8 AS "valorAPagar"
      FROM (${sql}) linhas
      WHERE nomes IS NULL OR (TRUE ${recorteIndividual})
      GROUP BY nomes
      `,
      params,
    );
    return {
      grupos: linhas.filter((linha): linha is BasePagamentoTotalPorGrupo & { nome: string } => linha.nome !== null),
      valorSemFavorecido: linhas.find((linha) => linha.nome === null)?.valor ?? 0,
    };
  }

  // Guardador: one row per association with its own payment (favorecido = the association) and the guardadores linked
  // to it, over the same combined rows as the screen, so it follows every filter. Associations are the ones in
  // consorcioNome, or every association with todosConsorcios; none without an association filter. The link of a
  // guardador row is its "nomeConsorcio" (associations joined by ' / ', GUARDADOR_CONSORCIO_CASE).
  async findTotaisPorAssociacao(filter: BasePagamentoFilter): Promise<BasePagamentoTotalPorAssociacao[]> {
    if (!filter.todosConsorcios && !filter.consorcioNome?.length) {
      return [];
    }
    const { sql, params } = this.buildCombinadoSql('guardador', filter);
    const nomesAssociacao = filter.todosConsorcios ? null : filter.consorcioNome!.map((nome) => nome.trim().toUpperCase());
    const paramNomes = `$${params.length + 1}`;
    return this.runReportQuery<BasePagamentoTotalPorAssociacao>(
      `
      WITH linhas AS MATERIALIZED (${sql}),
      associacao AS (
        SELECT DISTINCT ON (UPPER(TRIM(a."fullName"))) a."fullName" AS nome, UPPER(TRIM(a."fullName")) AS chave
        FROM public."user" a
        WHERE EXISTS (SELECT 1 FROM user_relationships ur WHERE ur.related_user_id = a.id)
          AND a."fullName" IS NOT NULL
          AND (${paramNomes}::text[] IS NULL OR UPPER(TRIM(a."fullName")) = ANY(${paramNomes}::text[]))
        ORDER BY UPPER(TRIM(a."fullName")), a.id
      )
      SELECT
        associacao.nome,
        COALESCE(SUM(linhas.valor) FILTER (WHERE UPPER(TRIM(linhas.nomes)) = associacao.chave), 0)::float8 AS "valorAssociacao",
        COALESCE(SUM(linhas.valor) FILTER (
          WHERE UPPER(TRIM(linhas.nomes)) <> associacao.chave
            AND associacao.chave = ANY(ARRAY(SELECT UPPER(TRIM(parte)) FROM unnest(string_to_array(linhas."nomeConsorcio", ' / ')) parte))
        ), 0)::float8 AS "valorGuardadores"
      FROM associacao
      LEFT JOIN linhas ON linhas.nomes IS NOT NULL
      GROUP BY associacao.nome
      ORDER BY associacao.nome
      `,
      [...params, nomesAssociacao],
    );
  }

  // Consolidado by favorecido and status in one query (ADR 0023, T11): the Guardador screen shows one block per
  // status and used to send one request per status, each running the whole combined query.
  async findTotaisPorFavorecidoEStatus(
    perfil: Perfil,
    filter: BasePagamentoFilter,
  ): Promise<(BasePagamentoTotalPorGrupo & { nome: string; status: StatusPagamento })[]> {
    const { sql, params } = this.buildCombinadoSql(perfil, filter);
    return this.runReportQuery(
      `
      SELECT
        nomes AS nome,
        status,
        (array_agg("cpfCnpj" ORDER BY ${CURSOR_ORDER_BY}))[1] AS "cpfCnpj",
        SUM(valor)::float8 AS valor,
        COALESCE(SUM(valor) FILTER (WHERE status = '${StatusPagamento.A_PAGAR}'), 0)::float8 AS "valorAPagar"
      FROM (${sql}) linhas
      WHERE nomes IS NOT NULL
      GROUP BY nomes, status
      `,
      params,
    );
  }

  // Consolidado by consorcio computed in Postgres (ADR 0023), Permissionario only: one row per "nomeConsorcio"
  // among rows with favorecido, same grouping ConsorcioAggregatorService used to do in JS. Rows with favorecido
  // but no resolved consorcio stay out; the value without favorecido is summed over every row of the filter.
  async findTotaisPorConsorcio(filter: BasePagamentoFilter): Promise<{ grupos: (BasePagamentoTotalPorGrupo & { nome: string })[]; valorSemFavorecido: number }> {
    const { sql, params } = this.buildCombinadoSql('permissionario', filter);
    const linhas = await this.runReportQuery<BasePagamentoTotalPorGrupo & { semFavorecido: boolean }>(
      `
      SELECT
        nomes IS NULL AS "semFavorecido",
        CASE WHEN nomes IS NULL THEN NULL ELSE "nomeConsorcio" END AS nome,
        SUM(valor)::float8 AS valor,
        COALESCE(SUM(valor) FILTER (WHERE status = '${StatusPagamento.A_PAGAR}'), 0)::float8 AS "valorAPagar"
      FROM (${sql}) linhas
      WHERE nomes IS NULL OR "nomeConsorcio" IS NOT NULL
      GROUP BY 1, 2
      `,
      params,
    );
    return {
      grupos: linhas
        .filter((linha) => !linha.semFavorecido)
        .map(({ nome, valor, valorAPagar }) => ({ nome: nome as string, valor, valorAPagar })),
      valorSemFavorecido: linhas.find((linha) => linha.semFavorecido)?.valor ?? 0,
    };
  }

  // Keyset-cursor pagination (T4, AC-19/ADR 0002) over the same "combinado" result as
  // findGroupedRows - never OFFSET-based, so a page cut never skips/repeats rows as the
  // underlying data is captured/updated between pages. Fetches pageSize+1 rows to know whether
  // there is a next page without a separate COUNT query; nextCursor is built from the last row
  // actually returned to the caller (never from the probe row).
  async findGroupedRowsPage(
    perfil: Perfil,
    filter: BasePagamentoFilter,
    pageSize: number,
    cursor?: BasePagamentoCursor,
  ): Promise<BasePagamentoPage> {
    const { sql, params } = this.buildCombinadoSql(perfil, filter);
    const base = params.length; // last positional param already used by buildCombinadoSql
    // Mesma ordem de colunas de CURSOR_TUPLE (nome, depois data).
    const tuplaCursor = `(
            ${chaveOrdemAlfabeticaSql(`$${base + 2}::text`)},
            $${base + 1}::date,
            COALESCE($${base + 3}::text, ''),
            COALESCE($${base + 4}::text, ''),
            COALESCE($${base + 5}::text, ''),
            COALESCE($${base + 6}::numeric, 0)
          )`;
    // Sem a chave no pedido, compara so as 6 colunas: tratar a chave ausente como '' repetiria a
    // propria linha do cursor.
    const pagedSql = `
      ${sql}
        AND (
          $${base + 1}::date IS NULL
          OR (${CURSOR_TUPLE}) > ${tuplaCursor}
          OR ($${base + 8}::text IS NOT NULL AND (${CURSOR_TUPLE}) = ${tuplaCursor} AND "chaveLinha" > $${base + 8}::text)
        )
      ORDER BY ${CURSOR_ORDER_BY}
      LIMIT $${base + 7}
    `;

    const rows: BasePagamentoRow[] = await this.runReportQuery(pagedSql, [
      ...params,
      cursor?.dataReferencia ?? null,
      cursor?.nomes ?? null,
      cursor?.cpfCnpj ?? null,
      cursor?.nomeConsorcio ?? null,
      cursor?.status ?? null,
      cursor?.valor ?? null,
      pageSize + 1,
      cursor?.chaveLinha ?? null,
    ]);

    const hasMore = rows.length > pageSize;
    const pageRows = hasMore ? rows.slice(0, pageSize) : rows;
    const lastRow = pageRows[pageRows.length - 1];
    const nextCursor: BasePagamentoCursor | null =
      hasMore && lastRow
        ? {
            dataReferencia: lastRow.dataReferencia,
            nomes: lastRow.nomes,
            cpfCnpj: lastRow.cpfCnpj,
            nomeConsorcio: lastRow.nomeConsorcio,
            status: lastRow.status,
            valor: lastRow.valor,
            chaveLinha: lastRow.chaveLinha ?? null,
          }
        : null;

    return { rows: pageRows, nextCursor };
  }

  // Builds the shared "combinado" CTE chain + final filtered SELECT (everything findGroupedRows
  // and findGroupedRowsPage have in common), without ORDER BY/LIMIT so each caller can append
  // its own (plain order for a full scan, keyset WHERE + order + limit for a page).
  private buildCombinadoSql(perfil: Perfil, filter: BasePagamentoFilter): { sql: string; params: unknown[] } {
    const ordemTable = ORDEM_TABLE[perfil];
    const dataCapturaColumn = DATA_CAPTURA_COLUMN[perfil];
    const valorColumn = VALOR_COLUMN[perfil];
    const statusCase = buildStatusPagamentoCaseSql('oph');
    const { nomeConsorcioList, excludeInstitutional } = resolveConsorcioFilter(perfil, filter);
    const lateral = representanteLateral(perfil, ordemTable);
    const { sql: filtroFavorecido, params: paramsAssociacao } = resolveFiltroFavorecido(perfil, filter);
    // ADR 0001/0020: Pendencia Paga (5) e Rejeitado/Estorno (4) nunca vem desta fonte, que
    // filtra por data de VENCIMENTO - as duas tem data/regra propria (pendencia_paga*,
    // pendencia_pagamento abaixo), filtradas por data de PAGAMENTO.
    const isSingleDate = dateOnly(filter.dataInicio) === dateOnly(filter.dataFim);
    // valorMin/valorMax valem sobre o total do periodo, como no Consolidado: por consorcio quando
    // ha filtro de consorcio, senao por favorecido. A janela roda antes do cursor, entao o total
    // nao muda entre paginas.
    const temFiltroConsorcio = perfil === 'permissionario' && (Boolean(filter.consorcioNome?.length) || Boolean(filter.todosConsorcios));
    const chaveDoTotal = temFiltroConsorcio ? '"nomeConsorcio"' : 'nomes';
    // ADR 0023 (T9): the per-group total only matters for valorMin/valorMax. Without them, skip the window
    // function, which forces Postgres to sort and partition every row of the period.
    const temFiltroValor = filter.valorMin != null || filter.valorMax != null;
    const totalDoGrupo = temFiltroValor ? `SUM(valor) FILTER (WHERE nomes IS NOT NULL) OVER (PARTITION BY ${chaveDoTotal})` : 'NULL::numeric';
    const abatimento = ABATIMENTO[perfil];

    const sql = `
      WITH ${ASSOCIACAO_CTE[perfil]} ${abatimento.ctes} agrupada AS (
        -- Ordens ja agrupadas com detalhe_a (Pago / A Pagar enviado / Aguardando Pagamento, via
        -- resolver de status compartilhado). Dedupe de fan-out (ADR 0011): uma linha
        -- representativa por agrupamento (LATERAL), nunca uma por ordem filha. Guardador: o
        -- lancamento com abatimento do pagamento indevido sai como "Abatimento por duplicidade",
        -- inclusive o zerado pelo abatimento e rejeitado pelo banco (status 4, valor 0).
        SELECT
          da."dataVencimento"::date AS "dataReferencia",
          pu."fullName" AS nomes,
          pu."cpfCnpj" AS "cpfCnpj",
          ${NOME_CONSORCIO_AGRUPADA[perfil]} AS "nomeConsorcio",
          da."valorLancamento" AS valor,
          ${abatimento.status(statusCase)} AS status,
          da.id AS "detalheAId",
          ${buildCodigoErroSql(statusCase, 'oph')} AS "codigoErro",
          ${abatimento.motivo} AS motivo
        FROM ordem_pagamento_agrupado opa
        INNER JOIN ordem_pagamento_agrupado_historico oph ON oph."ordemPagamentoAgrupadoId" = opa.id
        INNER JOIN detalhe_a da ON da."ordemPagamentoAgrupadoHistoricoId" = oph.id
        ${abatimento.join('da')}
        ${lateral}
        WHERE da."dataVencimento"::date BETWEEN $1::date AND $2::date
          AND ${abatimento.agrupadaStatus}
          ${filtroFavorecido}
      ),
      pendencia_paga AS (
        -- Pendencia Paga (status 5, ADR 0001): sem gate de dia unico - sempre pela data de
        -- pagamento do pai quando existe (familia), senao a propria. Uma linha por filha (nao
        -- soma lotes diferentes entre si, ao contrario de agrupada_somada).
        SELECT
          (CASE WHEN opa."ordemPagamentoAgrupadoId" IS NOT NULL THEN op_pai."dataPagamento" ELSE opa."dataPagamento" END)::date AS "dataReferencia",
          pu."fullName" AS nomes,
          pu."cpfCnpj" AS "cpfCnpj",
          ${NOME_CONSORCIO_AGRUPADA[perfil]} AS "nomeConsorcio",
          -- Igual ao dashboard: o que foi pago no pagamento do pai (dividido entre as filhas), nao o valor da filha.
          ${guardadorValorPendenciaPaga('da."valorLancamento"')} AS valor,
          ${abatimento.status(`'${StatusPagamento.PENDENCIA_PAGA}'`)} AS status,
          'pendencia_paga:' || da.id::text AS "chaveLinha",
          NULL::text AS "codigoErro",
          ${abatimento.motivo} AS motivo
        FROM ordem_pagamento_agrupado opa
        LEFT JOIN ordem_pagamento_agrupado op_pai ON op_pai.id = opa."ordemPagamentoAgrupadoId"
        INNER JOIN ordem_pagamento_agrupado_historico oph ON oph."ordemPagamentoAgrupadoId" = opa.id
        INNER JOIN detalhe_a da ON da."ordemPagamentoAgrupadoHistoricoId" = oph.id
        ${abatimento.joinPendencia('da', 'opa."ordemPagamentoAgrupadoId"')}
        ${lateral}
        WHERE oph."statusRemessa" = 5
          AND ${AGRUPAMENTO_SEM_FILHAS('opa')}
          AND (
            (opa."ordemPagamentoAgrupadoId" IS NOT NULL AND op_pai."dataPagamento"::date BETWEEN $1::date AND $2::date)
            OR (opa."ordemPagamentoAgrupadoId" IS NULL AND opa."dataPagamento"::date BETWEEN $1::date AND $2::date)
          )
          AND (oph."motivoStatusRemessa" NOT IN ('AM', 'AE') OR oph."motivoStatusRemessa" IS NULL)
          AND da.id = (
            -- Uma filha paga guarda detalhe_a de todas as tentativas antigas - mantem uma so
            -- linha: a de mesmo valor do valorTotal da filha, senao a mais recente.
            SELECT da_filha.id
            FROM ordem_pagamento_agrupado_historico oph_filha
            INNER JOIN detalhe_a da_filha ON da_filha."ordemPagamentoAgrupadoHistoricoId" = oph_filha.id
            WHERE oph_filha."ordemPagamentoAgrupadoId" = opa.id AND oph_filha."statusRemessa" = 5
            ORDER BY (ROUND(da_filha."valorLancamento"::numeric, 2) = ROUND(opa."valorTotal"::numeric, 2)) DESC, da_filha.id DESC
            LIMIT 1
          )
          ${filtroFavorecido}
      ),
      pendencia_paga_passo0 AS (
        -- PASSO 0: filha paga nunca enviada em arquivo proprio (nenhum historico dela tem
        -- detalhe_a) - valor = valorTotal da propria opa filha, data = pagamento do pai.
        SELECT
          op_pai."dataPagamento"::date AS "dataReferencia",
          pu."fullName" AS nomes,
          pu."cpfCnpj" AS "cpfCnpj",
          ${NOME_CONSORCIO_AGRUPADA[perfil]} AS "nomeConsorcio",
          ${guardadorValorPendenciaPaga('ROUND(opa."valorTotal"::numeric, 2)')} AS valor,
          ${abatimento.status(`'${StatusPagamento.PENDENCIA_PAGA}'`)} AS status,
          'pendencia_paga_passo0:' || opa.id::text AS "chaveLinha",
          NULL::text AS "codigoErro",
          ${abatimento.motivo} AS motivo
        FROM ordem_pagamento_agrupado opa
        INNER JOIN ordem_pagamento_agrupado op_pai ON op_pai.id = opa."ordemPagamentoAgrupadoId"
        INNER JOIN ordem_pagamento_agrupado_historico oph ON oph.id = (
          SELECT MAX(oph_mais_recente.id) FROM ordem_pagamento_agrupado_historico oph_mais_recente WHERE oph_mais_recente."ordemPagamentoAgrupadoId" = opa.id
        )
        ${abatimento.joinPendencia(null, 'op_pai.id')}
        ${lateral}
        WHERE ${AGRUPAMENTO_SEM_FILHAS('opa')}
          AND oph."statusRemessa" = 5
          AND op_pai."dataPagamento"::date BETWEEN $1::date AND $2::date
          AND (oph."motivoStatusRemessa" NOT IN ('AM', 'AE') OR oph."motivoStatusRemessa" IS NULL)
          AND NOT EXISTS (
            SELECT 1
            FROM ordem_pagamento_agrupado_historico oph_qualquer
            INNER JOIN detalhe_a da_qualquer ON da_qualquer."ordemPagamentoAgrupadoHistoricoId" = oph_qualquer.id
            WHERE oph_qualquer."ordemPagamentoAgrupadoId" = opa.id
          )
          ${filtroFavorecido}
      ),
      pendencia_pagamento AS (
        ${isSingleDate ? this.buildPendenciaPagamentoDiaUnicoSql(perfil, lateral, filtroFavorecido) : this.buildPendenciaPagamentoIntervaloSql(perfil, lateral, filtroFavorecido)}
      ),
      pendentes AS (
        ${this.buildPendentesSql(perfil, lateral, filtroFavorecido)}
      ),
      agrupada_somada AS (
        -- Soma lotes distintos (agrupamentos diferentes) do mesmo favorecido/dia/status - unico
        -- nivel de agregacao desta fonte. Nao se mistura com a fonte "nunca enviada" abaixo: cada
        -- fonte agrega (ou nao) dentro de si mesma, nunca as duas juntas. nomeConsorcio entra no
        -- GROUP BY mas e deterministico por favorecido/ordem (nao fragmenta totais reais).
        SELECT "dataReferencia", nomes, "cpfCnpj", "nomeConsorcio", SUM(valor) AS valor, status,
          'agrupada:' || MIN("detalheAId")::text AS "chaveLinha",
          string_agg(DISTINCT "codigoErro", ',' ORDER BY "codigoErro") AS "codigoErro",
          motivo
        FROM agrupada
        GROUP BY "dataReferencia", nomes, "cpfCnpj", "nomeConsorcio", status, motivo
      ),
      nunca_enviada AS (
        -- Ordens nunca agrupadas/enviadas (ADR 0017): sem valorLancamento de lote a somar, cada
        -- ordem permanece sua propria linha - nao ha agregacao nesta fonte.
        SELECT
          op."${dataCapturaColumn}"::date AS "dataReferencia",
          pu."fullName" AS nomes,
          pu."cpfCnpj" AS "cpfCnpj",
          ${NOME_CONSORCIO_NUNCA_ENVIADA[perfil]} AS "nomeConsorcio",
          op."${valorColumn}" AS valor,
          '${StatusPagamento.A_PAGAR}' AS status,
          -- oph.id entra na chave: uma ordem de agrupamento sem detalhe_a sai uma vez por historico.
          'nunca_enviada:' || op.id::text || ':' || COALESCE(oph.id::text, '0') AS "chaveLinha",
          NULL::text AS "codigoErro",
          NULL::text AS motivo
        FROM ${ordemTable} op
        LEFT JOIN ordem_pagamento_agrupado opa ON op."ordemPagamentoAgrupadoId" = opa.id
        LEFT JOIN public."user" pu ON pu.id = op."userId"
        ${ASSOCIACAO_JOIN[perfil]}
        LEFT JOIN ordem_pagamento_agrupado_historico oph ON opa.id = oph."ordemPagamentoAgrupadoId"
        LEFT JOIN detalhe_a da ON da."ordemPagamentoAgrupadoHistoricoId" = oph.id
        WHERE (
            (op."ordemPagamentoAgrupadoId" IS NULL AND NOT ${resolveCondicaoPendenteOrdemSolta(perfil)})
            OR (op."ordemPagamentoAgrupadoId" IS NOT NULL AND da.id IS NULL)
          )
          AND op."${dataCapturaColumn}"::date BETWEEN $9::date AND $2::date
          ${filtroFavorecido}
      ),
      combinado AS (
        SELECT * FROM agrupada_somada
        UNION ALL
        SELECT * FROM nunca_enviada
        UNION ALL
        SELECT * FROM pendencia_paga
        UNION ALL
        SELECT * FROM pendencia_paga_passo0
        UNION ALL
        SELECT * FROM pendencia_pagamento
        UNION ALL
        SELECT * FROM pendentes
      ),
      filtrado AS (
        SELECT "dataReferencia", nomes, "cpfCnpj", "nomeConsorcio", valor, status, "chaveLinha", "codigoErro", motivo,
          ${totalDoGrupo} AS "totalDoGrupo"
        FROM combinado
        WHERE ($3::text[] IS NULL OR status = ANY($3))
          -- Um lote rejeitado elegivel vem de pendencia_pagamento e de pendentes: conta uma vez so.
          -- Com Pendentes no filtro (ou sem filtro de status), fica como Pendentes, como no legado.
          AND NOT (
            ("chaveLinha" LIKE 'pendencia_pagamento_intervalo:%'
              OR "chaveLinha" LIKE 'pendencia_pagamento_familia:%'
              OR "chaveLinha" LIKE 'pendencia_pagamento_propria:%')
            AND ($3::text[] IS NULL OR '${StatusPagamento.PENDENTES}' = ANY($3))
            -- ADR 0023 (T10): so a CTE pendentes gera 'pendentes_rejeitado:'; procurar nela, e nao em combinado, evita
            -- materializar o combinado inteiro (cerca de 195 mil linhas em 1 ano em homologacao) so para esta checagem.
            AND EXISTS (
              SELECT 1 FROM pendentes outra
              WHERE outra."chaveLinha" = 'pendentes_rejeitado:' || split_part(combinado."chaveLinha", ':', 2)
            )
          )
          AND ($7::text[] IS NULL OR UPPER(TRIM("nomeConsorcio")) = ANY($7))
          AND ($8::text[] IS NULL OR "cpfCnpj" IS NULL OR NOT ("cpfCnpj" = ANY($8)))
      )
      SELECT "dataReferencia", nomes, "cpfCnpj", "nomeConsorcio", valor, status, "chaveLinha", "codigoErro", motivo
      FROM filtrado
      WHERE ($4::numeric IS NULL OR "totalDoGrupo" >= $4)
        AND ($5::numeric IS NULL OR "totalDoGrupo" <= $5)
        ${filter.excluirSemFavorecido ? 'AND nomes IS NOT NULL' : ''}
    `;

    return {
      sql,
      params: [
        filter.dataInicio,
        filter.dataFim,
        filter.statuses?.length ? filter.statuses : null,
        filter.valorMin ?? null,
        filter.valorMax ?? null,
        filter.userIds?.length ? filter.userIds : null,
        nomeConsorcioList,
        excludeInstitutional ? [...INSTITUTIONAL_CPF_CNPJ] : null,
        perfil === 'permissionario' ? resolveInicioAPagar(filter.dataInicio) : filter.dataInicio,
        ...paramsAssociacao,
      ],
    };
  }

  // Eleição (T7, Permissionário apenas - AC-11): pagamento unico, pagador CETT. Le de
  // ordem_pagamento_unico em vez das fontes compartilhadas acima (agrupada/nunca_enviada/
  // pendencia_*) - nem o caminho de join do favorecido (permitCode/idOperadora, com fallback
  // por cpfCnpj apenas quando nao ha usuario com aquele permitCode, ADR 0019) nem o conjunto de
  // status disponivel (buildEleicaoStatusPagamentoCaseSql, restrito por ADR 0004 - sem
  // Pendencia Paga/Pendentes) coincidem com o resto de findGroupedRows. Por isso e' um metodo
  // separado, nao uma nova fonte na CTE "combinado" (decisao documentada no relatorio da task).
  async findEleicaoRows(filter: Pick<BasePagamentoFilter, 'dataInicio' | 'dataFim' | 'statuses' | 'valorMin' | 'valorMax' | 'userIds' | 'consorcioNome' | 'todosConsorcios' | 'desativados'>): Promise<BasePagamentoRow[]> {
    const eleicaoStatusCase = buildEleicaoStatusPagamentoCaseSql('oph');
    const chaveDoTotal = filter.consorcioNome?.length || filter.todosConsorcios ? '"nomeConsorcio"' : 'nomes';

    const sql = `
      WITH eleicao AS (
        SELECT
          da."dataVencimento"::date AS "dataReferencia",
          pu."fullName" AS nomes,
          pu."cpfCnpj" AS "cpfCnpj",
          ${buildConsorcioCaseSql('pu', 'consorcio_opu')} AS "nomeConsorcio",
          da."valorLancamento" AS valor,
          ${eleicaoStatusCase} AS status,
          ${buildCodigoErroSql(eleicaoStatusCase, 'oph')} AS "codigoErro"
        FROM ordem_pagamento_agrupado opa
        INNER JOIN ordem_pagamento_agrupado_historico oph ON oph."ordemPagamentoAgrupadoId" = opa.id
        INNER JOIN detalhe_a da ON da."ordemPagamentoAgrupadoHistoricoId" = oph.id
        INNER JOIN ordem_pagamento_unico opu ON opu."idOrdemPagamento" = opa.id::varchar
        -- ordem_pagamento_unico chama a coluna de "consorcio"; o alias casa com o CASE compartilhado.
        CROSS JOIN LATERAL (SELECT opu."consorcio" AS "nomeConsorcio") consorcio_opu
        -- permitCode/idOperadora e' a ligacao principal, nunca cpfCnpj diretamente: "user".
        -- "cpfCnpj" nao e' unico (achado contra stag, 19/10/2026) - ligar por ele faria
        -- fan-out, dobrando o valor da mesma ordem. Fallback por operadoraCpfCnpj (ADR 0019)
        -- so' quando NAO EXISTE nenhum usuario com esse permitCode (ordens antigas, ex.
        -- nov/2024, com idOperadora NULL) - verificado que essa populacao nao tem CPF
        -- duplicado, entao o fallback nao reintroduz o fan-out que motivou a troca para
        -- permitCode.
        INNER JOIN LATERAL (
          SELECT u.* FROM public."user" u WHERE u."permitCode" = opu."idOperadora"
          UNION ALL
          SELECT u.* FROM public."user" u
          WHERE NOT EXISTS (
            SELECT 1 FROM public."user" u2 WHERE u2."permitCode" = opu."idOperadora"
          )
          AND u."cpfCnpj" = opu."operadoraCpfCnpj"
        ) pu ON true
        WHERE da."dataVencimento"::date BETWEEN $1::date AND $2::date
          AND ($6::integer[] IS NULL OR pu.id = ANY($6))
          ${condicaoBloqueado(filter)}
      )
      , filtrado AS (
        SELECT "dataReferencia", nomes, "cpfCnpj", "nomeConsorcio", valor, status, "codigoErro",
          SUM(valor) FILTER (WHERE nomes IS NOT NULL) OVER (PARTITION BY ${chaveDoTotal}) AS "totalDoGrupo"
        FROM eleicao
        WHERE ($3::text[] IS NULL OR status = ANY($3))
          AND ($7::text[] IS NULL OR UPPER(TRIM("nomeConsorcio")) = ANY($7))
      )
      SELECT "dataReferencia", nomes, "cpfCnpj", "nomeConsorcio", valor, status, "codigoErro"
      FROM filtrado
      WHERE ($4::numeric IS NULL OR "totalDoGrupo" >= $4)
        AND ($5::numeric IS NULL OR "totalDoGrupo" <= $5)
      ORDER BY ${chaveOrdemAlfabeticaSql('nomes')}, "dataReferencia"
    `;

    return this.runReportQuery(sql, [
      filter.dataInicio,
      filter.dataFim,
      filter.statuses?.length ? filter.statuses : null,
      filter.valorMin ?? null,
      filter.valorMax ?? null,
      filter.userIds?.length ? filter.userIds : null,
      resolveConsorciosSelecionados(filter),
    ]);
  }

  // Dia unico (ADR 0008/nota do ADR 0001): a familia pai define status (historico mais recente
  // do pai) e data de referencia; o valor e' da propria filha. Sem filtro de elegibilidade (ADR
  // 0020) - esta consulta dedicada nunca teve esse filtro no legado, so o caminho de intervalo.
  // Guardador: o lancamento com abatimento do indevido fica de fora, porque ja sai em "agrupada"
  // como "Abatimento por duplicidade" (o zerado pelo abatimento saia aqui como Rejeitado de R$ 0).
  private buildPendenciaPagamentoDiaUnicoSql(perfil: Perfil, lateral: string, filtroFavorecido: string): string {
    const statusPai = buildStatusPagamentoCaseSql('oph_pai');
    const statusPropria = buildStatusPagamentoCaseSql('oph');
    const statusRejeitado = `'${StatusPagamento.ERRO_ESTORNO}', '${StatusPagamento.ERRO_REJEITADO}'`;
    return `
        SELECT
          op_pai."dataPagamento"::date AS "dataReferencia",
          pu."fullName" AS nomes,
          pu."cpfCnpj" AS "cpfCnpj",
          ${NOME_CONSORCIO_AGRUPADA[perfil]} AS "nomeConsorcio",
          da."valorLancamento" AS valor,
          ${statusPai} AS status,
          'pendencia_pagamento_familia:' || da.id::text AS "chaveLinha",
          ${buildCodigoErroSql(statusPai, 'oph_pai')} AS "codigoErro",
          NULL::text AS motivo
        FROM ordem_pagamento_agrupado opa
        INNER JOIN ordem_pagamento_agrupado op_pai ON op_pai.id = opa."ordemPagamentoAgrupadoId"
        INNER JOIN ordem_pagamento_agrupado_historico oph ON oph."ordemPagamentoAgrupadoId" = opa.id
        INNER JOIN detalhe_a da ON da."ordemPagamentoAgrupadoHistoricoId" = oph.id
        INNER JOIN ordem_pagamento_agrupado_historico oph_pai ON oph_pai.id = (
          SELECT MAX(oph_mais_recente.id) FROM ordem_pagamento_agrupado_historico oph_mais_recente WHERE oph_mais_recente."ordemPagamentoAgrupadoId" = op_pai.id
        )
        ${lateral}
        WHERE op_pai."dataPagamento"::date BETWEEN $1::date AND $2::date
          AND ${statusPai} IN (${statusRejeitado})
          AND (oph_pai."motivoStatusRemessa" NOT IN ('AM', 'AE') OR oph_pai."motivoStatusRemessa" IS NULL)
          ${filtroFavorecido}
          ${ABATIMENTO[perfil].foraDoRejeitado('da')}

        UNION ALL

        -- Sem pai (ADR 0008): nunca foi filha - usa a propria data/status do registro.
        SELECT
          opa."dataPagamento"::date AS "dataReferencia",
          pu."fullName" AS nomes,
          pu."cpfCnpj" AS "cpfCnpj",
          ${NOME_CONSORCIO_AGRUPADA[perfil]} AS "nomeConsorcio",
          da."valorLancamento" AS valor,
          ${statusPropria} AS status,
          'pendencia_pagamento_propria:' || da.id::text AS "chaveLinha",
          ${buildCodigoErroSql(statusPropria, 'oph')} AS "codigoErro",
          NULL::text AS motivo
        FROM ordem_pagamento_agrupado opa
        INNER JOIN ordem_pagamento_agrupado_historico oph ON oph."ordemPagamentoAgrupadoId" = opa.id
        INNER JOIN detalhe_a da ON da."ordemPagamentoAgrupadoHistoricoId" = oph.id
        ${lateral}
        WHERE opa."ordemPagamentoAgrupadoId" IS NULL
          AND opa."dataPagamento"::date BETWEEN $1::date AND $2::date
          AND ${statusPropria} IN (${statusRejeitado})
          AND (oph."motivoStatusRemessa" NOT IN ('AM', 'AE') OR oph."motivoStatusRemessa" IS NULL)
          ${filtroFavorecido}
          ${ABATIMENTO[perfil].foraDoRejeitado('da')}
    `;
  }

  // Intervalo maior que um dia: orientado pela propria filha (data de vencimento), com o
  // filtro de elegibilidade do ADR 0020 - so mostra o que ainda seria pago de novo, mesma regra
  // da procedure real (reusada de regras-pendencia.ts, nunca reescrita).
  private buildPendenciaPagamentoIntervaloSql(perfil: Perfil, lateral: string, filtroFavorecido: string): string {
    const statusPropria = buildStatusPagamentoCaseSql('oph');
    return `
        SELECT
          da."dataVencimento"::date AS "dataReferencia",
          pu."fullName" AS nomes,
          pu."cpfCnpj" AS "cpfCnpj",
          ${NOME_CONSORCIO_AGRUPADA[perfil]} AS "nomeConsorcio",
          da."valorLancamento" AS valor,
          ${statusPropria} AS status,
          'pendencia_pagamento_intervalo:' || da.id::text AS "chaveLinha",
          ${buildCodigoErroSql(statusPropria, 'oph')} AS "codigoErro",
          NULL::text AS motivo
        FROM ordem_pagamento_agrupado opa
        INNER JOIN ordem_pagamento_agrupado_historico oph ON oph."ordemPagamentoAgrupadoId" = opa.id
        INNER JOIN detalhe_a da ON da."ordemPagamentoAgrupadoHistoricoId" = oph.id
        ${lateral}
        WHERE da."dataVencimento"::date BETWEEN $1::date AND $2::date
          AND ${AGRUPAMENTO_SEM_FILHAS('opa')}
          AND ${resolveElegibilidadeRejeitado(perfil)}
          ${filtroFavorecido}
    `;
  }

  // T6 (ADR 0021/AC-18): "Pendentes" (OPs atrasadas) - exatamente a elegibilidade que a
  // geracao real de remessa usa pra decidir o que reprocessar (regras-pendencia.ts, nunca
  // reescrita): ordem solta capturada ha mais de 10 dias (PASSO 0), rejeicao real do banco que
  // ainda seria paga de novo (PASSO 1, mesma condicao reusada pelo bucket Rejeitado/Estorno em
  // resolveElegibilidadeRejeitado) e, so' para Guardador, agrupamento criado e nunca enviado
  // (PASSO 1, 3o ramo - nao existe funcao equivalente em regras-pendencia.ts para
  // Permissionario; achado a reportar, nao uma lacuna desta task).
  private buildPendentesSql(perfil: Perfil, lateral: string, filtroFavorecido: string): string {
    const ordemTable = ORDEM_TABLE[perfil];
    const dataCapturaColumn = DATA_CAPTURA_COLUMN[perfil];
    const valorColumn = VALOR_COLUMN[perfil];
    const nuncaEnviadoGuardador = perfil === 'guardador'
      ? `
        UNION ALL

        SELECT
          opa."dataPagamento"::date AS "dataReferencia",
          pu."fullName" AS nomes,
          pu."cpfCnpj" AS "cpfCnpj",
          ${NOME_CONSORCIO_AGRUPADA[perfil]} AS "nomeConsorcio",
          opa."valorTotal" AS valor,
          '${StatusPagamento.PENDENTES}' AS status,
          'pendentes_nunca_enviado:' || opa.id::text AS "chaveLinha",
          NULL::text AS "codigoErro",
          NULL::text AS motivo
        FROM ordem_pagamento_agrupado opa
        ${lateral}
        WHERE opa."dataPagamento"::date BETWEEN $1::date AND $2::date
          AND ${pendenciaAgrupamentoNuncaEnviadoGuardador('opa', 'pu')}
          ${filtroFavorecido}
      `
      : '';

    return `
        SELECT
          op."${dataCapturaColumn}"::date AS "dataReferencia",
          pu."fullName" AS nomes,
          pu."cpfCnpj" AS "cpfCnpj",
          ${NOME_CONSORCIO_NUNCA_ENVIADA[perfil]} AS "nomeConsorcio",
          op."${valorColumn}" AS valor,
          '${StatusPagamento.PENDENTES}' AS status,
          'pendentes_solta:' || op.id::text AS "chaveLinha",
          NULL::text AS "codigoErro",
          NULL::text AS motivo
        FROM ${ordemTable} op
        LEFT JOIN public."user" pu ON pu.id = op."userId"
        ${ASSOCIACAO_JOIN[perfil]}
        WHERE op."${dataCapturaColumn}"::date BETWEEN $1::date AND $2::date
          AND op."ordemPagamentoAgrupadoId" IS NULL
          ${resolveElegibilidadePendenteOrdemSolta(perfil)}
          ${filtroFavorecido}

        UNION ALL

        SELECT
          da."dataVencimento"::date AS "dataReferencia",
          pu."fullName" AS nomes,
          pu."cpfCnpj" AS "cpfCnpj",
          ${NOME_CONSORCIO_AGRUPADA[perfil]} AS "nomeConsorcio",
          da."valorLancamento" AS valor,
          '${StatusPagamento.PENDENTES}' AS status,
          'pendentes_rejeitado:' || da.id::text AS "chaveLinha",
          NULL::text AS "codigoErro",
          NULL::text AS motivo
        FROM ordem_pagamento_agrupado opa
        INNER JOIN ordem_pagamento_agrupado_historico oph ON oph."ordemPagamentoAgrupadoId" = opa.id
        INNER JOIN detalhe_a da ON da."ordemPagamentoAgrupadoHistoricoId" = oph.id
        ${lateral}
        WHERE da."dataVencimento"::date BETWEEN $1::date AND $2::date
          AND ${AGRUPAMENTO_SEM_FILHAS('opa')}
          AND ${resolveElegibilidadeRejeitado(perfil)}
          ${filtroFavorecido}
        ${nuncaEnviadoGuardador}
    `;
  }
}

function dateOnly(value: Date): string {
  return new Date(value).toISOString().slice(0, 10);
}
