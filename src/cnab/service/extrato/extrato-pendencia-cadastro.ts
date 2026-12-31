import { periodoDoPagamento } from 'src/cnab/novo-remessa/service/agendamento-pagamento.utils';
import { ContaExtrato } from './extrato-dashboard.utils';

/**
 * "Não enviado por pendência de cadastro": ordens dos ciclos de pagamento do período, ainda não enviadas ao banco, cujo favorecido
 * não pode entrar no arquivo (sem usuário, bloqueado ou com dados bancários incompletos). Cada conta paga um valor da
 * ordem: Bilhetagem o valor líquido, CETT a gratuidade. A conta Rotativo (guardadores) não usa estas ordens.
 */
export const CONTAS_COM_ORDENS: Partial<Record<ContaExtrato, { valor: string; grupo: string; filtro: string }>> = {
  bilhetagem: { valor: 'op.valor', grupo: 'op."ordemPagamentoAgrupadoId"', filtro: 'op.valor <> 0' },
  cett: { valor: 'op."valorGratuidade"', grupo: 'op."ordemPagamentoAgrupadoGratuidadeId"', filtro: 'op."valorGratuidade" > 0' },
};

/**
 * Capturas que os pagamentos do período cobrem: cada terça paga de sexta a segunda e cada sexta paga de terça a quinta.
 * Sem terça nem sexta no período não há ciclo.
 */
export function cicloDoPeriodo(dataInicio: string, dataFim: string): { dataInicio: string; dataFim: string } | null {
  const ciclos: { dataInicio: string; dataFim: string }[] = [];
  for (let ms = Date.parse(dataInicio); ms <= Date.parse(dataFim); ms += 86400000) {
    const ciclo = periodoDoPagamento(new Date(ms).toISOString().slice(0, 10));
    if (ciclo) ciclos.push(ciclo);
  }
  return ciclos.length ? { dataInicio: ciclos[0].dataInicio, dataFim: ciclos[ciclos.length - 1].dataFim } : null;
}

export interface TotaisPendenciaCadastro {
  qtd: number;
  valor: number;
}

export interface LinhaPendenciaCadastro {
  id: number;
  dataOrdem: string;
  dataCaptura: string;
  consorcio: string | null;
  operadora: string | null;
  cpfCnpj: string | null;
  nomeCadastro: string | null;
  motivo: string;
  faltando: string;
  valor: number;
}

const vazio = (coluna: string) => `COALESCE(${coluna}, '') = ''`;
const SEM_BANCO = 'u."bankCode" IS NULL';
const DADOS_INCOMPLETOS = [vazio('u."fullName"'), SEM_BANCO, vazio('u."bankAgency"'), vazio('u."bankAccount"'), vazio('u."bankAccountDigit"')];

/** CTE `pendentes` com os parâmetros $1 (data inicial) e $2 (data final). */
export function sqlPendenciaCadastro(conta: ContaExtrato): string {
  const regra = CONTAS_COM_ORDENS[conta];
  if (!regra) throw new Error(`Conta sem ordens de pagamento: ${conta}`);
  return `WITH pendentes AS (
    SELECT op.id, to_char(op."dataOrdem", 'YYYY-MM-DD') AS "dataOrdem", to_char(op."dataCaptura", 'YYYY-MM-DD') AS "dataCaptura",
           op."nomeConsorcio" AS consorcio, op."nomeOperadora" AS operadora, op."operadoraCpfCnpj" AS "cpfCnpj",
           u."fullName" AS "nomeCadastro", ${regra.valor} AS valor,
           CASE
             WHEN u.id IS NULL THEN 'Ordem sem cadastro'
             WHEN u.bloqueado IS TRUE THEN 'Cadastro bloqueado'
             WHEN ${DADOS_INCOMPLETOS.join(' OR ')} THEN 'Dados bancários incompletos'
           END AS motivo,
           CASE WHEN u.id IS NULL THEN '' ELSE concat_ws(', ',
             CASE WHEN ${DADOS_INCOMPLETOS[0]} THEN 'nome' END,
             CASE WHEN ${DADOS_INCOMPLETOS[1]} THEN 'banco' END,
             CASE WHEN ${DADOS_INCOMPLETOS[2]} THEN 'agência' END,
             CASE WHEN ${DADOS_INCOMPLETOS[3]} THEN 'conta' END,
             CASE WHEN ${DADOS_INCOMPLETOS[4]} THEN 'dígito da conta' END) END AS faltando
      FROM ordem_pagamento op
      LEFT JOIN "user" u ON u.id = op."userId"
     WHERE op."dataCaptura" >= $1::date AND op."dataCaptura" < ($2::date + 1) AND ${regra.filtro}
       -- Fora as já enviadas ao banco: aguardando retorno (2), paga (3), rejeitada (4) ou pendência paga (5).
       AND NOT EXISTS (
         SELECT 1 FROM ordem_pagamento_agrupado f
           JOIN ordem_pagamento_agrupado_historico h ON h."ordemPagamentoAgrupadoId" IN (f.id, f."ordemPagamentoAgrupadoId")
          WHERE f.id = ${regra.grupo} AND h."statusRemessa" IN (2, 3, 4, 5))
  )`;
}
