import { format } from 'date-fns';
import { diaUtilAPartirDe, ehFeriado } from './feriados';

const dia = (iso: string) => new Date(`${iso}T12:00:00`);
const proximo = (iso: string) => format(diaUtilAPartirDe(dia(iso)), 'yyyy-MM-dd');

describe('feriados', () => {
  it('keeps a business day', () => {
    expect(proximo('2026-12-18')).toBe('2026-12-18');
  });

  it('moves a payment on Christmas 2026 (Friday) to Monday the 28th', () => {
    expect(proximo('2026-12-25')).toBe('2026-12-28');
  });

  it('crosses the year: 2027-01-01 (Friday) goes to 2027-01-04', () => {
    expect(proximo('2027-01-01')).toBe('2027-01-04');
  });

  it('skips Good Friday and Tiradentes', () => {
    expect(proximo('2026-04-03')).toBe('2026-04-06');
    expect(proximo('2026-04-21')).toBe('2026-04-22');
  });

  it('knows carnival and Corpus Christi of 2026', () => {
    for (const iso of ['2026-02-16', '2026-02-17', '2026-06-04']) expect(ehFeriado(dia(iso))).toBe(true);
    expect(ehFeriado(dia('2026-02-18'))).toBe(false);
  });
});
