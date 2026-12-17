import { AgendamentoPagamentoService } from './agendamento-pagamento.service';

const TERCA_8H = new Date('2026-12-15T11:00:00Z'); // terça 08:00 em Brasília

function montar(candidatos: any[], reservas: (any[] | undefined)[] = []) {
  const consultas: { sql: string; params?: any[] }[] = [];
  const dataSource = {
    query: jest.fn((sql: string, params?: any[]) => {
      consultas.push({ sql, params });
      if (sql.includes('FROM public.agendamento_pagamento WHERE ativo')) return Promise.resolve(candidatos);
      if (sql.includes('ON CONFLICT')) return Promise.resolve(reservas.shift() ?? [{ id: 100 }]);
      return Promise.resolve([]);
    }),
  };
  const consorcios = { prepararPagamentos: jest.fn().mockResolvedValue([]), gerarRemessa: jest.fn().mockResolvedValue([]) };
  const guardadores = { prepararPagamentos: jest.fn().mockResolvedValue([]), gerarRemessa: jest.fn().mockResolvedValue([]) };
  const modais = { gerarRemessa: jest.fn().mockResolvedValue([]), prepararPagamentos: jest.fn().mockResolvedValue(undefined), getStatusPreparacao: jest.fn().mockReturnValue({ preparando: false, erro: null }) };
  const servico = new AgendamentoPagamentoService(dataSource as any, consorcios as any, modais as any, guardadores as any);
  const concluir = () => (servico as any).emFila as Promise<void>;
  return { servico, dataSource, consultas, consorcios, guardadores, modais, concluir };
}

const agendamento = (tipo: string, extra = {}) => ({ id: 1, tipo, hora: '08:00', recorrente: true, dias_semana: [2, 5], data_unica: null, ...extra });
const status = (consultas: { sql: string; params?: any[] }[]) => consultas.filter((c) => c.sql.includes('SET status = $2')).map((c) => c.params);

describe('AgendamentoPagamentoService', () => {
  beforeAll(() => {
    global.__localTzOffset = 0;
  });

  it('na terça prepara consórcios de sexta a segunda e marca como preparado', async () => {
    const { servico, consorcios, consultas, concluir } = montar([agendamento('consorcios')]);
    expect(await servico.executarDevidos(TERCA_8H)).toBe(1);
    await concluir();

    const [inicio, fim] = consorcios.prepararPagamentos.mock.calls[0];
    expect([inicio.toISOString(), fim.toISOString()]).toEqual(['2026-12-11T00:00:00.000Z', '2026-12-14T23:59:59.999Z']);
    expect(status(consultas)).toEqual([[100, 'preparado', 'Nenhum pagamento para gerar arquivo.']]);
  });

  it('escolhe o serviço de cada tipo e a gratuidade dos modais', async () => {
    const todos = montar([agendamento('modais', { id: 1 }), agendamento('gratuidade', { id: 2 }), agendamento('guardadores', { id: 3 })]);
    await todos.servico.executarDevidos(TERCA_8H);
    await todos.concluir();

    expect(todos.modais.prepararPagamentos.mock.calls.map((c) => c[2])).toEqual([false, true]);
    expect(todos.guardadores.prepararPagamentos).toHaveBeenCalledTimes(1);
    expect(todos.consorcios.prepararPagamentos).not.toHaveBeenCalled();
  });

  it('guardadores: repassa o desconto de indevidos escolhido no agendamento', async () => {
    const com = montar([agendamento('guardadores', { descontar_indevido: true, valor_desconto_indevido: '50.00' })]);
    await com.servico.executarDevidos(TERCA_8H);
    await com.concluir();
    expect(com.guardadores.prepararPagamentos.mock.calls[0][2]).toEqual({ descontar: true, valorMaximo: 50 });

    const sem = montar([agendamento('guardadores', { descontar_indevido: false, valor_desconto_indevido: null })]);
    await sem.servico.executarDevidos(TERCA_8H);
    await sem.concluir();
    expect(sem.guardadores.prepararPagamentos.mock.calls[0][2]).toMatchObject({ descontar: false });
  });

  it('grava o desconto só para guardadores, com R$ 100 quando o valor não é informado', async () => {
    const gravado = async (tipo: any, extra = {}) => {
      const { servico, consultas } = montar([]);
      await servico.criar({ tipo, hora: '08:00', recorrente: true, diasSemana: [2], ...extra }, 1);
      return consultas.find((c) => c.sql.includes('INSERT INTO public.agendamento_pagamento'))?.params?.slice(6);
    };
    expect(await gravado('guardadores', { descontarIndevido: true })).toEqual([true, 100]);
    expect(await gravado('guardadores', { descontarIndevido: true, valorDescontoIndevido: 35.5 })).toEqual([true, 35.5]);
    expect(await gravado('guardadores')).toEqual([false, null]);
    expect(await gravado('consorcios', { descontarIndevido: true })).toEqual([false, null]);
  });

  it('só reserva uma vez por dia: outra instância que perdeu a reserva não prepara', async () => {
    const { servico, consorcios, concluir } = montar([agendamento('consorcios')], [[]]);
    expect(await servico.executarDevidos(TERCA_8H)).toBe(0);
    await concluir();
    expect(consorcios.prepararPagamentos).not.toHaveBeenCalled();
  });

  it('antes do horário ou em outro dia não faz nada', async () => {
    const { servico, dataSource } = montar([agendamento('consorcios', { hora: '09:00' }), agendamento('guardadores', { dias_semana: [5] })]);
    expect(await servico.executarDevidos(TERCA_8H)).toBe(0);
    expect(dataSource.query.mock.calls.some(([sql]) => sql.includes('ON CONFLICT'))).toBe(false);
  });

  it('registra o erro do preparo e segue com a fila', async () => {
    const { servico, consorcios, guardadores, consultas, concluir } = montar([agendamento('consorcios', { id: 1 }), agendamento('guardadores', { id: 2 })], [[{ id: 10 }], [{ id: 11 }]]);
    consorcios.prepararPagamentos.mockRejectedValue(new Error('procedure falhou'));
    await servico.executarDevidos(TERCA_8H);
    await concluir();

    expect(status(consultas)).toEqual([
      [10, 'erro', 'procedure falhou'],
      [11, 'preparado', 'Nenhum pagamento para gerar arquivo.'],
    ]);
    expect(guardadores.prepararPagamentos).toHaveBeenCalled();
  });

  it('não prepara modais por cima de um preparo manual em andamento', async () => {
    const { servico, modais, consultas, concluir } = montar([agendamento('modais')]);
    modais.getStatusPreparacao.mockReturnValue({ preparando: true, erro: null });
    await servico.executarDevidos(TERCA_8H);
    await concluir();
    expect(modais.prepararPagamentos).not.toHaveBeenCalled();
    expect(status(consultas)[0]).toEqual([100, 'erro', 'Já existe uma preparação de modais em andamento.']);
  });

  it('agendamento único é desativado depois de rodar', async () => {
    const { servico, consultas, concluir } = montar([agendamento('consorcios', { recorrente: false, dias_semana: null, data_unica: '2026-12-15' })]);
    await servico.executarDevidos(TERCA_8H);
    await concluir();
    expect(consultas.some((c) => c.sql.includes('SET ativo = false WHERE id = $1'))).toBe(true);
  });

  describe('criar', () => {
    const criar = (dto: any) => montar([]).servico.criar({ tipo: 'consorcios', hora: '08:00', recorrente: true, ...dto }, 1);

    it.each([
      ['recorrente sem dia', { diasSemana: [] }],
      ['recorrente em dia sem período', { diasSemana: [3] }],
      ['data que não é terça nem sexta', { recorrente: false, data: '2026-12-16' }],
      ['data sem valor', { recorrente: false }],
      ['data que já passou', { recorrente: false, data: '2020-12-15' }],
    ])('recusa %s', async (_caso, dto) => {
      await expect(criar(dto)).rejects.toThrow();
    });

    it('aceita terça e sexta, e uma data futura de terça', async () => {
      await expect(criar({ diasSemana: [5, 2] })).resolves.toEqual([]);
      await expect(criar({ recorrente: false, data: '2099-12-15' })).resolves.toEqual([]);
    });
  });
});
