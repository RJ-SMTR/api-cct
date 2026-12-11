import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CreateAgendamentoPagamento1792500000000 } from 'src/database/migrations/3-cnab-refactor/1792500000000-CreateAgendamentoPagamento';
import { AddDescontoIndevidoAgendamento1792600000000 } from 'src/database/migrations/3-cnab-refactor/1792600000000-AddDescontoIndevidoAgendamento';
import { DataSource } from 'typeorm';
import { AgendamentoPagamentoService } from './agendamento-pagamento.service';

// Só roda contra um Postgres descartável, informado explicitamente (nunca usa o .env). Cria e apaga tabelas.
const URL = process.env.AGENDAMENTO_DB_URL;
const suite = URL ? describe : describe.skip;

const TERCA_8H = new Date('2026-12-15T11:00:00Z');

suite('Agendamento de pagamentos (Postgres)', () => {
  let db: DataSource;
  let servico: AgendamentoPagamentoService;
  const consorcios = { prepararPagamentos: jest.fn().mockResolvedValue([]) };
  const guardadores = { prepararPagamentos: jest.fn().mockResolvedValue([]) };
  const modais = { prepararPagamentos: jest.fn().mockResolvedValue(undefined), getStatusPreparacao: () => ({ preparando: false, erro: null }) };

  beforeAll(async () => {
    global.__localTzOffset = 0;
    const modulo = await Test.createTestingModule({
      imports: [TypeOrmModule.forRoot({ type: 'postgres', url: URL })],
      providers: [
        AgendamentoPagamentoService,
        { provide: 'PagamentoConsorcioService', useValue: consorcios },
      ],
    })
      .useMocker(() => ({}))
      .compile();
    db = modulo.get(DataSource);
    servico = new AgendamentoPagamentoService(db, consorcios as any, modais as any, guardadores as any);
    await db.query(`DROP TABLE IF EXISTS public.execucao_agendamento_pagamento, public.agendamento_pagamento, public."user"`);
    await db.query(`CREATE TABLE public."user" (id int PRIMARY KEY)`);
    await db.query(`INSERT INTO public."user" VALUES (1)`);
    await new CreateAgendamentoPagamento1792500000000().up(db.createQueryRunner());
    await new AddDescontoIndevidoAgendamento1792600000000().up(db.createQueryRunner());
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it('agenda, roda uma vez por dia, registra o resultado e esconde o excluído', async () => {
    await servico.criar({ tipo: 'consorcios', hora: '08:00', recorrente: true, diasSemana: [2, 5] }, 1);
    const criados = await servico.criar({ tipo: 'guardadores', hora: '08:30', recorrente: false, data: '2099-12-15' }, 1);
    const unico = criados.find((a) => a.tipo === 'guardadores');
    expect(unico).toMatchObject({ tipo: 'guardadores', recorrente: false, data: '2099-12-15', diasSemana: null, descontarIndevido: false, valorDescontoIndevido: null });
    const comDesconto = await servico.criar({ tipo: 'guardadores', hora: '23:00', recorrente: false, data: '2099-12-18', descontarIndevido: true, valorDescontoIndevido: 40.5 }, 1);
    expect(comDesconto.find((a) => a.data === '2099-12-18')).toMatchObject({ descontarIndevido: true, valorDescontoIndevido: 40.5 });

    expect(await servico.executarDevidos(TERCA_8H)).toBe(1);
    await (servico as any).emFila;
    // segunda checagem no mesmo dia (outra instância ou outro minuto): não repete
    expect(await servico.executarDevidos(new Date('2026-12-15T11:01:00Z'))).toBe(0);

    expect(consorcios.prepararPagamentos).toHaveBeenCalledTimes(1);
    const [execucao] = await servico.execucoes();
    expect(execucao).toMatchObject({ tipo: 'consorcios', dataPagamento: '2026-12-15', status: 'preparado', periodoInicio: '2026-12-11', periodoFim: '2026-12-14', mensagem: null });

    // na sexta roda de novo, com o outro período
    expect(await servico.executarDevidos(new Date('2026-12-18T11:00:00Z'))).toBe(1);
    await (servico as any).emFila;
    expect((await servico.execucoes())[0]).toMatchObject({ dataPagamento: '2026-12-18', periodoInicio: '2026-12-15', periodoFim: '2026-12-17' });

    const lista = await servico.listar();
    const consorcio = lista.find((a) => a.tipo === 'consorcios');
    if (!consorcio) throw new Error('agendamento de consórcios não encontrado');
    expect((await servico.ativar(consorcio.id, false)).find((a) => a.id === consorcio.id)?.ativo).toBe(false);
    expect(await servico.executarDevidos(new Date('2026-12-22T11:00:00Z'))).toBe(0);
    expect((await servico.excluir(consorcio.id)).some((a) => a.id === consorcio.id)).toBe(false);
    await expect(servico.excluir(consorcio.id)).rejects.toMatchObject({ response: { error: 'Agendamento não encontrado.' } });
    expect(await servico.execucoes()).toHaveLength(2);
  });

  it('agendamento único roda na data e é desativado', async () => {
    await db.query(`DELETE FROM public.execucao_agendamento_pagamento`);
    await db.query(`DELETE FROM public.agendamento_pagamento`);
    await db.query(`INSERT INTO public.agendamento_pagamento (tipo, hora, recorrente, data_unica) VALUES ('modais', '08:00', false, '2026-12-15')`);
    expect(await servico.executarDevidos(TERCA_8H)).toBe(1);
    await (servico as any).emFila;
    expect(modais.prepararPagamentos).toHaveBeenCalled();
    expect((await servico.listar())[0].ativo).toBe(false);
  });
});
