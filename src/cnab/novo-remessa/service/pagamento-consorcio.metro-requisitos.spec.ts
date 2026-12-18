import * as bcrypt from 'bcryptjs';
import { HttpException } from '@nestjs/common';
import { CreateAgendamentoMetro1792700000000 } from 'src/database/migrations/3-cnab-refactor/1792700000000-CreateAgendamentoMetro';
import { OrdemPagamentoAgrupadoRepository } from '../repository/ordem-pagamento-agrupado.repository';
import { AgendamentoPagamentoService } from './agendamento-pagamento.service';
import { OrdemPagamentoService } from './ordem-pagamento.service';
import { PagamentoConsorcioService } from './pagamento-consorcio.service';

const agendamento = { id: 1, tipo: 'metro', hora: '11:00', recorrente: true, dias_semana: [1, 2, 3, 4, 5], data_unica: null };

function consorcioService(senhaDoUsuario = 'certa') {
  const remessa = {
    prepararRemessa: jest.fn().mockResolvedValue(new Map()),
    gerarCnabText: jest.fn().mockResolvedValue([{ name: 'metro.rem' }]),
    enviarRemessa: jest.fn(),
  };
  const repo = { sincronizarTipoContaHistorico: jest.fn().mockResolvedValue(0), listarPreparados: jest.fn().mockResolvedValue([]) };
  const agrupado = { prepararPagamentoAgrupados: jest.fn(), getOrdens: jest.fn().mockResolvedValue([]) };
  const descontos = { vigentes: jest.fn().mockResolvedValue([]), parcelasPorCiclo: jest.fn().mockResolvedValue([]), aplicadosNoCiclo: jest.fn(), gravarAplicados: jest.fn() };
  const users = { findOne: jest.fn().mockResolvedValue({ password: bcrypt.hashSync(senhaDoUsuario, 4) }) };
  const servico = new PagamentoConsorcioService(remessa as any, {} as any, repo as any, users as any, agrupado as any, descontos as any);
  return { servico, remessa, agrupado };
}

function sincronismo(usuarios: Record<string, number>) {
  const servico = Object.create(OrdemPagamentoService.prototype);
  const nada = () => Promise.reject(new HttpException('não encontrado', 404));
  servico.usersService = {
    getOne: jest.fn(({ permitCode }) => (usuarios[permitCode] ? Promise.resolve({ id: usuarios[permitCode] }) : nada())),
    findByAnyPermitCode: jest.fn().mockResolvedValue(undefined),
  };
  return (idConsorcio: string) => servico.resolverUsuarioDaOrdem({ consorcio: 'Metrô', idConsorcio });
}

describe('Requisitos do Metrorio', () => {
  beforeAll(() => {
    global.__localTzOffset = 0;
  });

  it('METRO-01 o dono da ordem é o usuário com permitCode igual ao id do consórcio', async () => {
    expect(await sincronismo({ '99': 7 })('99')).toBe(7);
  });

  it('METRO-02 sem usuário cadastrado a ordem fica sem dono, fora do pagamento', async () => {
    expect(await sincronismo({})('99')).toBeUndefined();
  });

  it('METRO-04 o agendamento nasce às 11:00 de segunda a sexta e aceita edição, ativação e exclusão', async () => {
    const migration = { query: jest.fn() };
    await new CreateAgendamentoMetro1792700000000().up(migration as any);
    expect(migration.query.mock.calls[0][0]).toContain("'metro', '11:00', true, ARRAY[1,2,3,4,5]");

    const query = jest.fn().mockResolvedValue([{ ...agendamento, dias_semana: agendamento.dias_semana }]);
    const servico = new AgendamentoPagamentoService({ query } as any, {} as any, {} as any, {} as any);
    await servico.atualizar(1, { tipo: 'metro', hora: '12:30', recorrente: true });
    await servico.ativar(1, false);
    await servico.excluir(1);
    const gravacoes = query.mock.calls.filter(([sql]) => /^\s*UPDATE/.test(sql));
    expect(gravacoes).toHaveLength(3);
    expect(gravacoes[0][1]).toEqual(expect.arrayContaining(['metro', '12:30']));
  });

  it('METRO-07 sem ordem a pagar a execução fica "preparado" com a mensagem', async () => {
    const query = jest.fn().mockResolvedValue([]);
    const consorcios = { prepararPagamentos: jest.fn().mockResolvedValue([]), gerarRemessa: jest.fn().mockResolvedValue([]) };
    const servico = new AgendamentoPagamentoService({ query } as any, consorcios as any, {} as any, {} as any);
    await servico.executar(9, agendamento as any, { dataInicio: '2026-12-17', dataFim: '2026-12-17' });
    expect(query.mock.calls[0][1]).toEqual([9, 'preparado', 'Nenhum pagamento para gerar arquivo.']);
  });

  it('METRO-08 a execução do dia seguinte não volta à data de captura já coberta', async () => {
    const consultas: any[][] = [];
    const query = jest.fn((sql: string, params?: any[]) => {
      if (sql.includes('FROM public.agendamento_pagamento WHERE ativo')) return Promise.resolve([agendamento]);
      if (sql.includes('ON CONFLICT')) consultas.push(params as any[]);
      return Promise.resolve([]);
    });
    const servico = new AgendamentoPagamentoService({ query } as any, {} as any, {} as any, {} as any);
    await servico.executarDevidos(new Date('2026-12-18T14:00:00Z'));
    expect([consultas[0][3], consultas[0][4]]).toEqual(['2026-12-18', '2026-12-18']);
  });

  it('METRO-13 só entra em arquivo a ordem que ainda não foi remetida', async () => {
    const executada = jest.fn().mockResolvedValue([]);
    const dataSource = { createQueryRunner: () => ({ connect: jest.fn(), query: executada, release: jest.fn() }) };
    const repo = new OrdemPagamentoAgrupadoRepository({} as any, dataSource as any);
    await repo.findAllCustom(new Date('2026-12-17T03:00:00Z'), new Date('2026-12-17T03:00:00Z'), ['Metrô']);
    expect(executada.mock.calls[0][0]).toContain('oph."statusRemessa"= 0');
    expect(executada.mock.calls[0][0]).toContain('op."nomeConsorcio" in (\'Metrô\')');
  });

  it('METRO-15 gerar não envia, e o envio exige a senha certa', async () => {
    const m = consorcioService();
    await m.servico.gerarRemessa('Metrô');
    await expect(m.servico.enviarParaBanco('errada', 1, 'Metrô')).rejects.toMatchObject({ status: 422 });
    expect(m.remessa.enviarRemessa).not.toHaveBeenCalled();
    await m.servico.enviarParaBanco('certa', 1, 'Metrô');
    expect(m.remessa.enviarRemessa).toHaveBeenCalledWith([{ name: 'metro.rem' }], 'METRO');
  });

  it('METRO-16 é agrupado para pagamento pela conta Bilhetagem', async () => {
    const m = consorcioService();
    await m.servico.prepararPagamentos(new Date('2026-12-17T03:00:00Z'), new Date('2026-12-17T03:00:00Z'), 'Metrô');
    expect(m.agrupado.prepararPagamentoAgrupados.mock.calls[0][3]).toBe('contaBilhetagem');
  });
});
