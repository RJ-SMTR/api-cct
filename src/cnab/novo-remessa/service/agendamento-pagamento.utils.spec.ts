import { agoraEmBrasilia, estaNaHora, periodoDoPagamento } from './agendamento-pagamento.utils';

describe('periodoDoPagamento', () => {
  it('na terça, de sexta a segunda anteriores', () => {
    expect(periodoDoPagamento('2026-12-15')).toEqual({ dataInicio: '2026-12-11', dataFim: '2026-12-14' });
  });

  it('na sexta, de terça a quinta anteriores', () => {
    expect(periodoDoPagamento('2026-12-18')).toEqual({ dataInicio: '2026-12-15', dataFim: '2026-12-17' });
  });

  it('atravessa mês e ano', () => {
    expect(periodoDoPagamento('2027-01-05')).toEqual({ dataInicio: '2027-01-01', dataFim: '2027-01-04' });
    expect(periodoDoPagamento('2027-01-01')).toEqual({ dataInicio: '2026-12-29', dataFim: '2026-12-31' });
  });

  it('outros dias não têm período', () => {
    ['2026-12-14', '2026-12-16', '2026-12-17', '2026-12-19', '2026-12-20'].forEach((dia) => expect(periodoDoPagamento(dia)).toBeNull());
  });
});

describe('agoraEmBrasilia', () => {
  it('usa o dia de Brasília, não o de Greenwich', () => {
    expect(agoraEmBrasilia(new Date('2026-12-15T02:30:00Z'))).toEqual({ data: '2026-12-14', hora: '23:30', diaDaSemana: 1 });
    expect(agoraEmBrasilia(new Date('2026-12-15T11:00:00Z'))).toEqual({ data: '2026-12-15', hora: '08:00', diaDaSemana: 2 });
  });
});

describe('estaNaHora', () => {
  const terca = { data: '2026-12-15', diaDaSemana: 2 };
  const recorrente = { hora: '08:00', recorrente: true, dias_semana: [2, 5], data_unica: null };

  it('roda a partir do horário e pega o atraso de até duas horas', () => {
    expect(estaNaHora(recorrente, { ...terca, hora: '07:59' })).toBe(false);
    expect(estaNaHora(recorrente, { ...terca, hora: '08:00' })).toBe(true);
    expect(estaNaHora(recorrente, { ...terca, hora: '10:00' })).toBe(true);
    expect(estaNaHora(recorrente, { ...terca, hora: '10:01' })).toBe(false);
  });

  it('recorrente só nos dias escolhidos', () => {
    expect(estaNaHora({ ...recorrente, dias_semana: [5] }, { ...terca, hora: '08:00' })).toBe(false);
  });

  it('não recorrente só na data marcada', () => {
    const unica = { hora: '08:00', recorrente: false, dias_semana: null, data_unica: '2026-12-15' };
    expect(estaNaHora(unica, { ...terca, hora: '08:05' })).toBe(true);
    expect(estaNaHora({ ...unica, data_unica: '2026-12-18' }, { ...terca, hora: '08:05' })).toBe(false);
  });
});
