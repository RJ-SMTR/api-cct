import { getDateWithTimezone } from 'src/utils/date-utils';

export const TIPOS_AGENDAMENTO = ['consorcios', 'modais', 'gratuidade', 'guardadores', 'metro'] as const;
export type TipoAgendamento = (typeof TIPOS_AGENDAMENTO)[number];

export const TERCA = 2;
export const SEXTA = 5;
export const DIAS_PERMITIDOS = [TERCA, SEXTA];
/** O Metrô é pago todo dia útil. */
export const DIAS_METRO = [1, 2, 3, 4, 5];

/** Depois deste prazo sem execução a tarefa do dia é perdida (ex.: API fora do ar no horário). */
export const TOLERANCIA_MINUTOS = 120;

export const HORA_VALIDA = /^([01]\d|2[0-3]):[0-5]\d$/;
export const DATA_VALIDA = /^\d{4}-\d{2}-\d{2}$/;

const DIA_MS = 24 * 60 * 60 * 1000;

const paraIso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const deIso = (iso: string) => Date.parse(`${iso}T00:00:00.000Z`);

export const diaDaSemana = (iso: string) => new Date(deIso(iso)).getUTCDay();

/** Data e hora de Brasília (GMT-3) de um instante. */
export function agoraEmBrasilia(agora: Date = new Date()): { data: string; hora: string; diaDaSemana: number } {
  const brasilia = getDateWithTimezone(agora, -3).toISOString();
  const data = brasilia.slice(0, 10);
  return { data, hora: brasilia.slice(11, 16), diaDaSemana: diaDaSemana(data) };
}

/** Dias desde o último `alvo` anterior a `iso` (nunca zero: se hoje for o alvo, volta uma semana). */
const diasDesde = (iso: string, alvo: number) => ((diaDaSemana(iso) - alvo + 7) % 7) || 7;

/**
 * Período que o pagamento do dia cobre, igual aos botões "Terça-feira" e "Sexta-feira" das telas:
 * na terça, de sexta a segunda anteriores; na sexta, de terça a quinta anteriores.
 * Outros dias não têm período definido.
 */
export function periodoDoPagamento(dataExecucao: string): { dataInicio: string; dataFim: string } | null {
  const dia = diaDaSemana(dataExecucao);
  if (dia === TERCA) {
    const segunda = deIso(dataExecucao) - diasDesde(dataExecucao, 1) * DIA_MS;
    return { dataInicio: paraIso(segunda - 3 * DIA_MS), dataFim: paraIso(segunda) };
  }
  if (dia === SEXTA) {
    const terca = deIso(dataExecucao) - diasDesde(dataExecucao, TERCA) * DIA_MS;
    return { dataInicio: paraIso(terca), dataFim: paraIso(terca + 2 * DIA_MS) };
  }
  return null;
}

/** Dia útil do Metrô: segunda a sexta que não seja feriado cadastrado. */
const diaUtil = (iso: string, feriados: ReadonlySet<string>) => DIAS_METRO.includes(diaDaSemana(iso)) && !feriados.has(iso);

/**
 * Metrô: paga o próprio dia e tudo desde o último dia útil. Na segunda, sábado, domingo e segunda; depois de um
 * feriado, também o feriado. Fim de semana e feriado não têm execução.
 */
export function periodoDoMetro(dataExecucao: string, feriados: ReadonlySet<string> = new Set()): { dataInicio: string; dataFim: string } | null {
  if (!diaUtil(dataExecucao, feriados)) return null;
  let inicio = dataExecucao;
  for (let anterior = paraIso(deIso(inicio) - DIA_MS); !diaUtil(anterior, feriados); anterior = paraIso(deIso(inicio) - DIA_MS)) inicio = anterior;
  return { dataInicio: inicio, dataFim: dataExecucao };
}

/**
 * Dias que a execução de hoje atende: hoje e os feriados/fins de semana desde o último dia útil. Vazio quando hoje
 * não é dia útil. É o que faz um agendamento marcado num feriado rodar no dia útil seguinte.
 */
export function diasAtendidos(hoje: string, feriados: ReadonlySet<string>): string[] {
  const periodo = periodoDoMetro(hoje, feriados);
  if (!periodo) return [];
  const dias: string[] = [];
  for (let ms = deIso(periodo.dataInicio); ms <= deIso(hoje); ms += DIA_MS) dias.push(paraIso(ms));
  return dias;
}

export interface AgendamentoParaExecutar {
  hora: string;
  recorrente: boolean;
  dias_semana: number[] | null;
  data_unica: string | null;
}

const minutos = (hora: string) => Number(hora.slice(0, 2)) * 60 + Number(hora.slice(3, 5));

/** O agendamento deve rodar neste instante? (ainda não executado hoje é checado pelo banco) */
export function estaNaHora(agendamento: AgendamentoParaExecutar, agora: { data: string; hora: string; diaDaSemana: number }): boolean {
  const atraso = minutos(agora.hora) - minutos(agendamento.hora);
  if (atraso < 0 || atraso > TOLERANCIA_MINUTOS) return false;
  return agendamento.recorrente ? Boolean(agendamento.dias_semana?.includes(agora.diaDaSemana)) : agendamento.data_unica === agora.data;
}
