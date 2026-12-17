import { AgendamentoPagamentoService } from './agendamento-pagamento.service';

const TERCA_8H = new Date('2026-12-15T11:00:00Z'); // terça 08:00 em Brasília

function montar(candidatos: any[]) {
  const consultas: { sql: string; params?: any[] }[] = [];
  const dataSource = {
    query: jest.fn((sql: string, params?: any[]) => {
      consultas.push({ sql, params });
      if (sql.includes('FROM public.agendamento_pagamento WHERE ativo')) return Promise.resolve(candidatos);
      if (sql.includes('ON CONFLICT')) return Promise.resolve([{ id: 100 }]);
      return Promise.resolve([]);
    }),
  };
  const arquivo = (nsa: number) => [{ name: '', content: 'x', headerArquivo: { nsa } }];
  const consorcios = { prepararPagamentos: jest.fn().mockResolvedValue([]), gerarRemessa: jest.fn().mockResolvedValue(arquivo(10)) };
  const guardadores = { prepararPagamentos: jest.fn().mockResolvedValue([]), gerarRemessa: jest.fn().mockResolvedValue([]) };
  const modais = {
    prepararPagamentos: jest.fn().mockResolvedValue(undefined),
    getStatusPreparacao: () => ({ preparando: false, erro: null }),
    gerarRemessa: jest.fn().mockResolvedValue(arquivo(11)),
  };
  const servico = new AgendamentoPagamentoService(dataSource as any, consorcios as any, modais as any, guardadores as any);
  const concluir = () => (servico as any).emFila as Promise<void>;
  const resultados = () => consultas.filter((c) => c.sql.includes('SET status = $2')).map((c) => [c.params?.[1], c.params?.[2]]);
  return { servico, consultas, consorcios, guardadores, modais, concluir, resultados };
}

const agendamento = (tipo: string, id = 1) => ({ id, tipo, hora: '08:00', recorrente: true, dias_semana: [2, 5], data_unica: null });

describe('AgendamentoPagamentoService: geração do arquivo e edição', () => {
  beforeAll(() => {
    global.__localTzOffset = 0;
  });

  it('gera o arquivo de cada tipo depois de preparar, com a gratuidade no modo certo', async () => {
    const m = montar([agendamento('consorcios', 1), agendamento('modais', 2), agendamento('gratuidade', 3), agendamento('guardadores', 4)]);
    await m.servico.executarDevidos(TERCA_8H);
    await m.concluir();

    expect(m.modais.gerarRemessa.mock.calls).toEqual([[false], [true]]);
    expect(m.resultados()).toEqual([
      ['gerado', 'Arquivo gerado (NSA 10). Confira e envie ao banco.'],
      ['gerado', 'Arquivo gerado (NSA 11). Confira e envie ao banco.'],
      ['gerado', 'Arquivo gerado (NSA 11). Confira e envie ao banco.'],
      ['preparado', 'Nenhum pagamento para gerar arquivo.'],
    ]);
  });

  it('falha na geração não desfaz o preparo: fica preparado com o motivo', async () => {
    const m = montar([agendamento('consorcios')]);
    m.consorcios.gerarRemessa.mockRejectedValue(new Error('sem header'));
    await m.servico.executarDevidos(TERCA_8H);
    await m.concluir();
    expect(m.resultados()).toEqual([['preparado', 'Preparado, mas a geração do arquivo falhou: sem header']]);
  });

  it('se o preparo falha, não tenta gerar o arquivo', async () => {
    const m = montar([agendamento('consorcios')]);
    m.consorcios.prepararPagamentos.mockRejectedValue(new Error('banco caiu'));
    await m.servico.executarDevidos(TERCA_8H);
    await m.concluir();
    expect(m.consorcios.gerarRemessa).not.toHaveBeenCalled();
    expect(m.resultados()).toEqual([['erro', 'banco caiu']]);
  });

  it('editar valida como na criação e avisa quando o agendamento não existe', async () => {
    const { servico, consultas } = montar([]);
    await expect(servico.atualizar(1, { tipo: 'modais', hora: '08:00', recorrente: true, diasSemana: [1] })).rejects.toMatchObject({ status: 422 });
    await expect(servico.atualizar(1, { tipo: 'modais', hora: '08:00', recorrente: true, diasSemana: [2] })).rejects.toMatchObject({ status: 404 });
    expect(consultas.filter((c) => c.sql.includes('SET tipo = $2'))).toHaveLength(1);
  });
});
