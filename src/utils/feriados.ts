import { addDays, format, isWeekend } from 'date-fns';

/** Feriados de data fixa: nacionais e do município do Rio de Janeiro (MM-dd). */
const FERIADOS_FIXOS = new Set(['01-01', '01-20', '04-21', '04-23', '05-01', '09-07', '10-12', '11-02', '11-15', '11-20', '12-25']);

/** Dias sem expediente bancário contados a partir do domingo de Páscoa: Carnaval (2), Sexta-feira Santa e Corpus Christi. */
const DESLOCAMENTOS_DA_PASCOA = [-48, -47, -2, 60];

/** Domingo de Páscoa pelo algoritmo gregoriano (Meeus/Jones/Butcher). */
function domingoDePascoa(ano: number): Date {
  const a = ano % 19;
  const b = Math.floor(ano / 100);
  const c = ano % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mes = Math.floor((h + l - 7 * m + 114) / 31);
  const dia = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(ano, mes - 1, dia);
}

export function ehFeriado(data: Date): boolean {
  if (FERIADOS_FIXOS.has(format(data, 'MM-dd'))) return true;
  const pascoa = domingoDePascoa(data.getFullYear());
  const dia = format(data, 'yyyy-MM-dd');
  return DESLOCAMENTOS_DA_PASCOA.some((n) => format(addDays(pascoa, n), 'yyyy-MM-dd') === dia);
}

/** A própria data quando é dia útil; senão o primeiro dia útil seguinte. */
export function diaUtilAPartirDe(data: Date): Date {
  let dia = data;
  while (isWeekend(dia) || ehFeriado(dia)) dia = addDays(dia, 1);
  return dia;
}
