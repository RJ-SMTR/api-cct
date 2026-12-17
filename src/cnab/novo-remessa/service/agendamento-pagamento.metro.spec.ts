import { periodoDoMetro } from './agendamento-pagamento.utils';
import { AgendamentoPagamentoService } from './agendamento-pagamento.service';

describe('Agendamento do Metrô', () => {
  beforeAll(() => {
    global.__localTzOffset = 0;
  });

  it('na segunda paga de sábado a segunda; nos outros dias úteis, o próprio dia', () => {
    expect(periodoDoMetro('2026-12-21')).toEqual({ dataInicio: '2026-12-19', dataFim: '2026-12-21' });
    expect(periodoDoMetro('2026-12-18')).toEqual({ dataInicio: '2026-12-18', dataFim: '2026-12-18' });
    expect(periodoDoMetro('2026-12-19')).toBeNull();
    expect(periodoDoMetro('2026-12-20')).toBeNull();
  });

  it('às 11:00 prepara e gera o arquivo do Metrô', async () => {
    const consultas: any[] = [];
    const query = jest.fn((sql: string, params?: any[]) => {
      consultas.push({ sql, params });
      if (sql.includes('FROM public.agendamento_pagamento WHERE ativo')) {
        return Promise.resolve([{ id: 1, tipo: 'metro', hora: '11:00', recorrente: true, dias_semana: [1, 2, 3, 4, 5], data_unica: null }]);
      }
      if (sql.includes('ON CONFLICT')) return Promise.resolve([{ id: 9 }]);
      return Promise.resolve([]);
    });
    const consorcios = { prepararPagamentos: jest.fn().mockResolvedValue([]), gerarRemessa: jest.fn().mockResolvedValue([{ headerArquivo: { nsa: 5 } }]) };
    const servico = new AgendamentoPagamentoService({ query } as any, consorcios as any, {} as any, {} as any);

    expect(await servico.executarDevidos(new Date('2026-12-21T14:00:00Z'))).toBe(1);
    await (servico as any).emFila;

    expect(consorcios.prepararPagamentos.mock.calls[0][2]).toBe('Metrô');
    expect(consorcios.gerarRemessa).toHaveBeenCalledWith('Metrô');
    const reserva = consultas.find((c) => c.sql.includes('ON CONFLICT')).params;
    expect([reserva[3], reserva[4]]).toEqual(['2026-12-19', '2026-12-21']);
  });

  it('é sempre diário nos dias úteis, no horário escolhido', async () => {
    const query = jest.fn().mockResolvedValue([]);
    const servico = new AgendamentoPagamentoService({ query } as any, {} as any, {} as any, {} as any);
    await servico.criar({ tipo: 'metro', hora: '08:00', recorrente: false, data: '2026-01-01' }, 1);
    expect(query.mock.calls[0][1].slice(0, 5)).toEqual(['metro', '08:00', true, [1, 2, 3, 4, 5], null]);
  });
});
