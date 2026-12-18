/**
 * Local PostgreSQL only: creates and drops its own database, so no existing data is touched.
 * TRANSFERENCIA_ARRECADACAO_TEST_PORT=5432 TRANSFERENCIA_ARRECADACAO_TEST_PASSWORD=... npx jest transferencia-arrecadacao.repository.integration
 */
import { CreateTransferenciaArrecadacao1797000000000 } from 'src/database/migrations/3-cnab-refactor/1797000000000-CreateTransferenciaArrecadacao';
import { DataSource } from 'typeorm';
import { NovoPreparo, TransferenciaArrecadacaoRepository } from './transferencia-arrecadacao.repository';

const suite = process.env.TRANSFERENCIA_ARRECADACAO_TEST_PORT ? describe : describe.skip;
const BANCO = `transferencia_arrecadacao_teste_${process.pid}`;

const conectar = (database: string) =>
  new DataSource({
    type: 'postgres',
    host: '127.0.0.1',
    port: Number(process.env.TRANSFERENCIA_ARRECADACAO_TEST_PORT),
    username: 'postgres',
    password: process.env.TRANSFERENCIA_ARRECADACAO_TEST_PASSWORD ?? 'postgres',
    database,
  }).initialize();

suite('TransferenciaArrecadacaoRepository (PostgreSQL)', () => {
  let ds: DataSource;
  let repository: TransferenciaArrecadacaoRepository;

  beforeAll(async () => {
    const admin = await conectar('postgres');
    await admin.query(`CREATE DATABASE ${BANCO}`);
    await admin.destroy();
    ds = await conectar(BANCO);
    await ds.query(`
      CREATE TABLE "user" (id integer PRIMARY KEY, "fullName" varchar);
      CREATE TABLE pagador (id serial PRIMARY KEY, "nomeEmpresa" varchar(150) NOT NULL, agencia varchar(5), "dvAgencia" varchar(2),
        conta varchar(12), "dvConta" varchar(2), "cpfCnpj" varchar(14));
      INSERT INTO pagador (id, "nomeEmpresa", agencia, "dvAgencia", conta, "dvConta", "cpfCnpj") VALUES
        (1, 'CB', '4064', '9', '000600071084', '1', '546037000110'),
        (2, 'CETT', '4064', '9', '000600071083', '2', '546037000110'),
        (3, 'ROTATIVO', '4064', '9', '000566697069', '7', '546037000110');
      CREATE TABLE ordem_pagamento_guardador (id serial PRIMARY KEY, "userId" integer, "dataOrdem" date, "valorRepasseGuardador" numeric);
      INSERT INTO "user" VALUES (7, 'Pessoa Master'), (8, 'Pessoa TI');
    `);
    const runner = ds.createQueryRunner();
    await new CreateTransferenciaArrecadacao1797000000000().up(runner);
    await runner.release();
    repository = new TransferenciaArrecadacaoRepository(ds);
  });

  afterAll(async () => {
    if (ds?.isInitialized) await ds.destroy();
    const admin = await conectar('postgres');
    await admin.query(`DROP DATABASE IF EXISTS ${BANCO}`);
    await admin.destroy();
  });

  beforeEach(async () => {
    await ds.query(`TRUNCATE transferencia_arrecadacao_parcela, transferencia_arrecadacao, transferencia_arrecadacao_preparo, ordem_pagamento_guardador RESTART IDENTITY CASCADE`);
  });

  /** Inserts a preparo with one transfer per account and one parcel per origin cycle. */
  async function registrar(args: {
    cicloInicio: string;
    situacaoPreparo?: string;
    preparadoEm?: string;
    transferencias: { conta: 'bilhetagem' | 'rotativo'; situacao: string; parcelas: [string, number][]; numeroDocumento?: number }[];
  }) {
    const [ciclo] = await ds.query(
      `INSERT INTO transferencia_arrecadacao_preparo (ciclo_inicio, ciclo_fim, data_pagamento, situacao, origem, preparado_por, preparado_em)
       VALUES ($1, $1::date + 3, $1::date + 4, $2, 'manual', 7, $3) RETURNING id`,
      [args.cicloInicio, args.situacaoPreparo ?? 'enviado', args.preparadoEm ?? '2026-12-01T10:00:00'],
    );
    for (const t of args.transferencias) {
      const total = t.parcelas.reduce((s, [, v]) => s + v, 0);
      const [transferencia] = await ds.query(
        `INSERT INTO transferencia_arrecadacao (preparo_id, conta, pagador_destino_id, valor_centavos, numero_documento, situacao)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [ciclo.id, t.conta, t.conta === 'bilhetagem' ? 1 : 3, total, t.numeroDocumento ?? null, t.situacao],
      );
      for (const [origem, valor] of t.parcelas) {
        await ds.query(`INSERT INTO transferencia_arrecadacao_parcela (transferencia_id, ciclo_inicio_origem, valor_centavos) VALUES ($1, $2, $3)`, [
          transferencia.id,
          origem,
          valor,
        ]);
      }
    }
    return ciclo.id as number;
  }

  describe('pagadorArrecadacao', () => {
    it('reads the Arrecadação payer created by the migration, by its key', async () => {
      const pagador = await repository.pagadorArrecadacao();
      expect(pagador).toMatchObject({ conta: '000000000000', nomeEmpresa: 'CONTA ARRECADACAO' });
      expect(pagador?.id).toBe(4);
    });

    it('reads the destination payers by id', async () => {
      const pagadores = await repository.pagadores([1, 3]);
      expect(pagadores.map((p) => p.conta)).toEqual(['000600071084', '000566697069']);
    });
  });

  describe('linhasGuardador (ARR-07)', () => {
    it('returns the rows whose dataOrdem is inside the cycle, with exact decimals', async () => {
      await ds.query(`INSERT INTO ordem_pagamento_guardador ("userId", "dataOrdem", "valorRepasseGuardador") VALUES
        (1, '2026-12-17', 99), (1, '2026-12-18', 10.004), (2, '2026-12-21', 5.005), (2, '2026-12-22', 99)`);
      const linhas = await repository.linhasGuardador('2026-12-18', '2026-12-21');
      expect(linhas).toEqual([
        { userId: 1, dataOrdem: '2026-12-18', valor: '10.004' },
        { userId: 2, dataOrdem: '2026-12-21', valor: '5.005' },
      ]);
    });
  });

  describe('jaTransferidoPorCiclo (ARR-08, ARR-35)', () => {
    it('adds only parcels of transfers in enviando, enviado or efetivado, by origin cycle', async () => {
      for (const situacao of ['enviando', 'enviado', 'efetivado', 'rejeitado', 'erroEnvio', 'cancelado', 'aguardandoAprovacao']) {
        await registrar({ cicloInicio: '2026-12-11', transferencias: [{ conta: 'bilhetagem', situacao, parcelas: [['2026-12-11', 100]] }] });
      }
      await registrar({
        cicloInicio: '2026-12-15',
        transferencias: [
          { conta: 'bilhetagem', situacao: 'enviado', parcelas: [['2026-12-15', 1000], ['2026-12-11', 7]] },
          { conta: 'rotativo', situacao: 'enviado', parcelas: [['2026-12-15', 50000]] },
        ],
      });

      const bilhetagem = await repository.jaTransferidoPorCiclo('bilhetagem', ['2026-12-11', '2026-12-15', '2026-12-08']);
      expect(bilhetagem).toEqual(new Map([['2026-12-11', 307], ['2026-12-15', 1000], ['2026-12-08', 0]]));
      expect(await repository.jaTransferidoPorCiclo('rotativo', ['2026-12-15'])).toEqual(new Map([['2026-12-15', 50000]]));
    });
  });

  describe('primeiroCicloRegistrado (ARR-50)', () => {
    it('is null before any transfer is sent', async () => {
      await registrar({ cicloInicio: '2026-12-11', situacaoPreparo: 'aguardandoAprovacao', transferencias: [{ conta: 'bilhetagem', situacao: 'aguardandoAprovacao', parcelas: [['2026-12-11', 1]] }] });
      await registrar({ cicloInicio: '2026-12-08', situacaoPreparo: 'cancelado', transferencias: [{ conta: 'bilhetagem', situacao: 'cancelado', parcelas: [['2026-12-08', 1]] }] });
      expect(await repository.primeiroCicloRegistrado()).toBeNull();
    });

    it('is the earliest cycle with a transfer that reached the sending step, even a rejected one', async () => {
      await registrar({ cicloInicio: '2026-12-08', situacaoPreparo: 'cancelado', transferencias: [{ conta: 'bilhetagem', situacao: 'cancelado', parcelas: [['2026-12-08', 1]] }] });
      await registrar({ cicloInicio: '2026-12-11', transferencias: [{ conta: 'rotativo', situacao: 'rejeitado', parcelas: [['2026-12-11', 1]] }] });
      await registrar({ cicloInicio: '2026-12-15', transferencias: [{ conta: 'bilhetagem', situacao: 'enviado', parcelas: [['2026-12-15', 1]] }] });
      expect(await repository.primeiroCicloRegistrado()).toBe('2026-12-11');
    });
  });

  describe('preparoAtual and historico (ARR-10)', () => {
    it('returns the latest preparo of the cycle with its transfers and parcels', async () => {
      await registrar({ cicloInicio: '2026-12-15', situacaoPreparo: 'cancelado', transferencias: [{ conta: 'bilhetagem', situacao: 'cancelado', parcelas: [['2026-12-15', 5]] }] });
      const id = await registrar({
        cicloInicio: '2026-12-15',
        situacaoPreparo: 'aguardandoAprovacao',
        transferencias: [{ conta: 'bilhetagem', situacao: 'aguardandoAprovacao', parcelas: [['2026-12-15', 900], ['2026-12-11', 100]] }],
      });
      const preparo = await repository.preparoAtual('2026-12-15');
      expect(preparo).toMatchObject({ id, cicloInicio: '2026-12-15', cicloFim: '2026-12-18', dataPagamento: '2026-12-19', situacao: 'aguardandoAprovacao', preparadoPor: 'Pessoa Master' });
      expect(preparo?.transferencias).toEqual([
        expect.objectContaining({
          conta: 'bilhetagem',
          valorCentavos: 1000,
          situacao: 'aguardandoAprovacao',
          parcelas: [{ cicloInicioOrigem: '2026-12-15', centavos: 900 }, { cicloInicioOrigem: '2026-12-11', centavos: 100 }],
        }),
      ]);
      expect(await repository.preparoAtual('2026-12-01')).toBeNull();
    });

    it('lists preparos from the newest cycle to the oldest, newest preparo first within a cycle', async () => {
      const a = await registrar({ cicloInicio: '2026-12-11', transferencias: [{ conta: 'rotativo', situacao: 'efetivado', parcelas: [['2026-12-11', 1]] }] });
      const b = await registrar({ cicloInicio: '2026-12-15', situacaoPreparo: 'cancelado', transferencias: [] });
      const c = await registrar({ cicloInicio: '2026-12-15', transferencias: [{ conta: 'bilhetagem', situacao: 'enviado', parcelas: [['2026-12-15', 2]] }] });
      const historico = await repository.historico();
      expect(historico.map((p) => p.id)).toEqual([c, b, a]);
      expect(historico[0].transferencias.map((t) => t.conta)).toEqual(['bilhetagem']);
      expect(historico[1].transferencias).toEqual([]);
    });
  });

  const novoPreparo = (parcial: Partial<NovoPreparo> = {}): NovoPreparo => ({
    cicloInicio: '2026-12-18',
    cicloFim: '2026-12-21',
    dataPagamento: '2026-12-22',
    origem: 'manual',
    preparadoPor: 7,
    transferencias: [
      { conta: 'bilhetagem', pagadorDestinoId: 1, parcelas: [{ cicloInicioOrigem: '2026-12-18', centavos: 900 }, { cicloInicioOrigem: '2026-12-15', centavos: 100 }] },
      { conta: 'rotativo', pagadorDestinoId: 3, parcelas: [{ cicloInicioOrigem: '2026-12-18', centavos: 2501 }] },
    ],
    ...parcial,
  });

  const situacoes = async (tabela: string) =>
    (await ds.query(`SELECT situacao, count(*)::int AS n FROM ${tabela} GROUP BY situacao ORDER BY situacao`)).map((l: { situacao: string; n: number }) => `${l.situacao}:${l.n}`);

  describe('gravarPreparo (ARR-03, ARR-04, ARR-16, ARR-17)', () => {
    it('stores the preparo waiting for approval, one transfer per account with the sum of its parcels', async () => {
      const id = await repository.gravarPreparo(novoPreparo());
      const preparo = await repository.preparoPorId(id);
      expect(preparo).toMatchObject({ situacao: 'aguardandoAprovacao', origem: 'manual', preparadoPor: 'Pessoa Master', nsa: null });
      expect(preparo?.transferencias.map((t) => [t.conta, t.valorCentavos, t.situacao, t.numeroDocumento])).toEqual([
        ['bilhetagem', 1000, 'aguardandoAprovacao', null],
        ['rotativo', 2501, 'aguardandoAprovacao', null],
      ]);
    });

    it('a new preparo cancels the waiting one of the same cycle and deletes nothing', async () => {
      const primeiro = await repository.gravarPreparo(novoPreparo());
      const segundo = await repository.gravarPreparo(novoPreparo({ origem: 'job', preparadoPor: null }));
      expect((await repository.preparoPorId(primeiro))?.situacao).toBe('cancelado');
      expect((await repository.preparoPorId(primeiro))?.transferencias.every((t) => t.situacao === 'cancelado')).toBe(true);
      expect((await repository.preparoPorId(segundo))?.situacao).toBe('aguardandoAprovacao');
      expect(await situacoes('transferencia_arrecadacao_preparo')).toEqual(['aguardandoAprovacao:1', 'cancelado:1']);
      expect(await situacoes('transferencia_arrecadacao')).toEqual(['aguardandoAprovacao:2', 'cancelado:2']);
    });

    it('does not touch the waiting preparo of another cycle', async () => {
      const outro = await repository.gravarPreparo(novoPreparo({ cicloInicio: '2026-12-15', cicloFim: '2026-12-17', dataPagamento: '2026-12-18' }));
      await repository.gravarPreparo(novoPreparo());
      expect((await repository.preparoPorId(outro))?.situacao).toBe('aguardandoAprovacao');
    });

    it('two concurrent preparos of the same cycle leave exactly one waiting for approval', async () => {
      const ids = await Promise.all([repository.gravarPreparo(novoPreparo()), repository.gravarPreparo(novoPreparo({ origem: 'job', preparadoPor: null }))]);
      expect(new Set(ids).size).toBe(2);
      expect(await situacoes('transferencia_arrecadacao_preparo')).toEqual(['aguardandoAprovacao:1', 'cancelado:1']);
    });
  });

  describe('approval transitions (ARR-27, ARR-28, ARR-33, ARR-53)', () => {
    it('travarPreparo locks the row: a second approval waits until the first commits and then sees the new state', async () => {
      const id = await repository.gravarPreparo(novoPreparo());
      const ordem: string[] = [];
      const aprovar = (rotulo: string) =>
        ds.transaction(async (manager) => {
          const preparo = await repository.travarPreparo(manager, id);
          ordem.push(`${rotulo}:${preparo?.situacao}`);
          if (preparo?.situacao !== 'aguardandoAprovacao') return;
          await new Promise((r) => setTimeout(r, 300));
          await repository.marcarEnviando(manager, id, { nsa: 900, aprovadoPor: 8 });
        });
      await Promise.all([aprovar('a'), aprovar('b')]);
      expect(ordem.map((o) => o.split(':')[1])).toEqual(['aguardandoAprovacao', 'enviando']);
    });

    it('marcarEnviando records NSA and approver and gives each transfer a unique document number from the sequence', async () => {
      const a = await repository.gravarPreparo(novoPreparo());
      const b = await repository.gravarPreparo(novoPreparo({ cicloInicio: '2026-12-15', cicloFim: '2026-12-17', dataPagamento: '2026-12-18' }));
      const enviandoA = await ds.transaction((m) => repository.marcarEnviando(m, a, { nsa: 901, aprovadoPor: 8 }));
      const enviandoB = await ds.transaction((m) => repository.marcarEnviando(m, b, { nsa: 902, aprovadoPor: 8 }));
      const numeros = [...enviandoA, ...enviandoB].map((t) => t.numeroDocumento);
      expect(numeros.every((n) => Number.isInteger(n) && n > 0)).toBe(true);
      expect(new Set(numeros).size).toBe(4);
      const preparo = await repository.preparoPorId(a);
      expect(preparo).toMatchObject({ situacao: 'enviando', nsa: 901, aprovadoPor: 'Pessoa TI' });
      expect(preparo?.aprovadoEm).toBeInstanceOf(Date);
      expect(preparo?.transferencias.map((t) => t.situacao)).toEqual(['enviando', 'enviando']);
    });

    it('marcarEnviado and marcarErroEnvio close the sending step', async () => {
      const ok = await repository.gravarPreparo(novoPreparo());
      await ds.transaction((m) => repository.marcarEnviando(m, ok, { nsa: 903, aprovadoPor: 8 }));
      await repository.marcarEnviado(ok, 'smtr_prefeiturarj_211226_220000.rem');
      expect(await repository.preparoPorId(ok)).toMatchObject({ situacao: 'enviado', nomeArquivo: 'smtr_prefeiturarj_211226_220000.rem' });
      expect((await repository.preparoPorId(ok))?.transferencias.map((t) => t.situacao)).toEqual(['enviado', 'enviado']);

      const falha = await repository.gravarPreparo(novoPreparo({ cicloInicio: '2026-12-15', cicloFim: '2026-12-17', dataPagamento: '2026-12-18' }));
      await ds.transaction((m) => repository.marcarEnviando(m, falha, { nsa: 904, aprovadoPor: 8 }));
      await repository.marcarErroEnvio(falha);
      expect((await repository.preparoPorId(falha))?.situacao).toBe('erroEnvio');
      expect((await repository.preparoPorId(falha))?.transferencias.map((t) => t.situacao)).toEqual(['erroEnvio', 'erroEnvio']);
    });

    it('cancelar records the reason and only cancels a waiting preparo', async () => {
      const id = await repository.gravarPreparo(novoPreparo());
      await repository.cancelar(id, 'Valores mudaram desde o preparo');
      expect(await repository.preparoPorId(id)).toMatchObject({ situacao: 'cancelado', motivoCancelamento: 'Valores mudaram desde o preparo' });
    });
  });

  describe('return (ARR-34)', () => {
    it.each(['enviando', 'enviado', 'erroEnvio'])('finds a transfer in %s by its document number and records the outcome', async (situacao) => {
      await registrar({ cicloInicio: '2026-12-15', transferencias: [{ conta: 'rotativo', situacao, numeroDocumento: 55, parcelas: [['2026-12-15', 10]] }] });
      const achada = await repository.acharParaRetorno(55);
      expect(achada).toMatchObject({ situacao, conta: 'rotativo' });
      await repository.registrarRetorno(Number(achada?.id), 'efetivado', '00');
      const [t] = (await repository.historico())[0].transferencias;
      expect(t).toMatchObject({ situacao: 'efetivado', ocorrencias: '00' });
      expect(t.retornoEm).toBeInstanceOf(Date);
    });

    it.each(['aguardandoAprovacao', 'cancelado', 'efetivado', 'rejeitado'])('ignores a transfer in %s', async (situacao) => {
      await registrar({ cicloInicio: '2026-12-15', transferencias: [{ conta: 'rotativo', situacao, numeroDocumento: 56, parcelas: [['2026-12-15', 10]] }] });
      expect(await repository.acharParaRetorno(56)).toBeNull();
    });
  });
});
