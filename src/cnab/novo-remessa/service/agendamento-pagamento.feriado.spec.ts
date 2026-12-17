import { AgendamentoPagamentoService } from './agendamento-pagamento.service';
import { periodoDoMetro } from './agendamento-pagamento.utils';

beforeAll(() => {
  global.__localTzOffset = 0;
});

/** 11:00 em Brasília. */
const as11 = (dia: string) => new Date(`${dia}T14:00:00Z`);

function montar(feriados: string[] = []) {
  const reservas: any[][] = [];
  const query = jest.fn((sql: string, params?: any[]) => {
    if (sql.includes('FROM public.agendamento_pagamento WHERE ativo')) {
      return Promise.resolve([{ id: 1, tipo: 'metro', hora: '11:00', recorrente: true, dias_semana: [1, 2, 3, 4, 5], data_unica: null }]);
    }
    if (sql.includes('FROM public.feriado')) return Promise.resolve(feriados.map((data) => ({ data })));
    if (sql.includes('ON CONFLICT')) {
      reservas.push(params as any[]);
      return Promise.resolve([{ id: 9 }]);
    }
    return Promise.resolve([]);
  });
  const consorcios = { prepararPagamentos: jest.fn().mockResolvedValue([]), gerarRemessa: jest.fn().mockResolvedValue([]) };
  const servico = new AgendamentoPagamentoService({ query } as any, consorcios as any, {} as any, {} as any);
  const rodar = async (dia: string) => {
    await servico.executarDevidos(as11(dia));
    await (servico as any).emFila;
  };
  const periodos = () => reservas.map((r) => [r[3], r[4]]);
  return { servico, consorcios, query, rodar, periodos };
}

/** Guarda os feriados como a tabela faria (data única, ordenada). */
function comTabela() {
  const tabela = new Map<string, string | null>();
  const query = jest.fn((sql: string, params: any[] = []) => {
    if (sql.startsWith('INSERT INTO public.feriado')) {
      if (tabela.has(params[0])) return Promise.resolve([]);
      tabela.set(params[0], params[1]);
      return Promise.resolve([{ data: params[0] }]);
    }
    if (sql.startsWith('DELETE FROM public.feriado')) tabela.delete(params[0]);
    return Promise.resolve([...tabela].sort().map(([data, descricao]) => ({ data, descricao })));
  });
  return new AgendamentoPagamentoService({ query } as any, {} as any, {} as any, {} as any);
}

describe('Cadastro de feriados', () => {
  it('METRO-11 a data incluída aparece na lista', async () => {
    const servico = comTabela();
    await servico.incluirFeriado('2026-12-25', ' Natal ', 1);
    expect(await servico.listarFeriados()).toEqual([{ data: '2026-12-25', descricao: 'Natal' }]);
  });

  it('METRO-11 recusa data repetida ou que não existe', async () => {
    const servico = comTabela();
    await servico.incluirFeriado('2026-12-25', undefined, 1);
    await expect(servico.incluirFeriado('2026-12-25', 'outra', 1)).rejects.toMatchObject({ status: 409 });
    await expect(servico.incluirFeriado('2026-02-31', undefined, 1)).rejects.toMatchObject({ status: 422 });
  });

  it('METRO-12 a data excluída sai da lista e volta a ser dia útil', async () => {
    const servico = comTabela();
    await servico.incluirFeriado('2026-12-18', undefined, 1);
    expect(await servico.excluirFeriado('2026-12-18')).toEqual([]);

    const depois = montar([]);
    await depois.rodar('2026-12-18');
    expect(depois.periodos()).toEqual([['2026-12-18', '2026-12-18']]);
  });
});

describe('Metrô e feriados', () => {
  it('METRO-05 de terça a sexta, sem feriado na véspera, cobre só o próprio dia', async () => {
    const m = montar();
    for (const dia of ['2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18']) await m.rodar(dia);
    expect(m.periodos()).toEqual([
      ['2026-12-15', '2026-12-15'],
      ['2026-12-16', '2026-12-16'],
      ['2026-12-17', '2026-12-17'],
      ['2026-12-18', '2026-12-18'],
    ]);
  });

  it('METRO-06 na segunda cobre sábado, domingo e segunda, e gera o arquivo', async () => {
    const m = montar();
    await m.rodar('2026-12-21');
    expect(m.periodos()).toEqual([['2026-12-19', '2026-12-21']]);
    expect(m.consorcios.gerarRemessa).toHaveBeenCalledWith('Metrô');
  });

  it('METRO-09 no feriado não prepara, não gera arquivo e não registra execução', async () => {
    const m = montar(['2026-12-25']);
    await m.rodar('2026-12-25');
    expect(m.periodos()).toEqual([]);
    expect(m.consorcios.prepararPagamentos).not.toHaveBeenCalled();
    expect(m.consorcios.gerarRemessa).not.toHaveBeenCalled();
  });

  it('METRO-10 o dia útil seguinte cobre desde o fim do último dia útil', async () => {
    const m = montar(['2026-12-25']);
    await m.rodar('2026-12-28');
    expect(m.periodos()).toEqual([['2026-12-25', '2026-12-28']]);
  });

  it('METRO-10 feriado na segunda, no meio da semana e feriados seguidos', () => {
    expect(periodoDoMetro('2026-11-03', new Set(['2026-11-02']))).toEqual({ dataInicio: '2026-10-31', dataFim: '2026-11-03' });
    expect(periodoDoMetro('2026-12-17', new Set(['2026-12-16']))).toEqual({ dataInicio: '2026-12-16', dataFim: '2026-12-17' });
    expect(periodoDoMetro('2026-02-18', new Set(['2026-02-16', '2026-02-17']))).toEqual({ dataInicio: '2026-02-14', dataFim: '2026-02-18' });
  });
});
