/**
 * Disposable local PostgreSQL with temporary tables; no application bootstrap or production credentials.
 * PROXIMO_PAGAMENTO_TEST_PORT=5432 PROXIMO_PAGAMENTO_TEST_PASSWORD=... npx jest proximo-pagamento.repository.integration --runInBand
 */
import { DataSource } from 'typeorm';
import { ProximoPagamentoRepository } from './proximo-pagamento.repository';

const suite = process.env.PROXIMO_PAGAMENTO_TEST_PORT ? describe : describe.skip;

suite('ProximoPagamentoRepository (PostgreSQL)', () => {
  let ds: DataSource;
  let runner: ReturnType<DataSource['createQueryRunner']>;
  let repository: ProximoPagamentoRepository;

  // Ciclo de sexta 13/11 a segunda 16/11/2026, pago na terça 17/11.
  const ciclo = { dataInicio: '2026-11-13', dataFim: '2026-11-16' };

  beforeAll(async () => {
    ds = await new DataSource({
      type: 'postgres',
      host: '127.0.0.1',
      port: Number(process.env.PROXIMO_PAGAMENTO_TEST_PORT),
      username: 'postgres',
      password: process.env.PROXIMO_PAGAMENTO_TEST_PASSWORD ?? 'postgres',
      database: 'postgres',
      entities: [],
      synchronize: false,
    }).initialize();
    // Temporary tables live in one connection: every query of the test, the repository's included, uses this runner.
    runner = ds.createQueryRunner();
    await runner.connect();
    await runner.query(`
      CREATE TEMP TABLE ordem_pagamento (
        id integer PRIMARY KEY, "nomeConsorcio" varchar, "dataCaptura" timestamp, "dataOrdem" date,
        valor numeric(13,5), "valorGratuidade" numeric(13,5),
        "ordemPagamentoAgrupadoId" integer, "ordemPagamentoAgrupadoGratuidadeId" integer
      );
      CREATE TEMP TABLE ordem_pagamento_agrupado (id integer PRIMARY KEY, "dataPagamento" timestamp, "pagadorId" integer);
      CREATE TEMP TABLE ordem_pagamento_agrupado_historico (id integer PRIMARY KEY, "ordemPagamentoAgrupadoId" integer, "statusRemessa" integer);
      CREATE TEMP TABLE pagador (
        id integer PRIMARY KEY, "nomeEmpresa" varchar, agencia varchar, "dvAgencia" varchar, conta varchar, "dvConta" varchar
      );
    `);
    repository = new ProximoPagamentoRepository({ query: (sql: string, params?: unknown[]) => runner.query(sql, params) } as unknown as DataSource);
  });

  afterAll(async () => {
    if (runner) await runner.release();
    if (ds?.isInitialized) await ds.destroy();
  });

  beforeEach(async () => {
    await runner.query(`TRUNCATE ordem_pagamento, ordem_pagamento_agrupado, ordem_pagamento_agrupado_historico, pagador`);
  });

  const porGrupo = (linhas: Awaited<ReturnType<ProximoPagamentoRepository['valoresDoCiclo']>>) => Object.fromEntries(linhas.map((l) => [`${l.conta}:${l.grupo}`, { total: Number(l.total), agrupado: Number(l.agrupado ?? 0), ordens: Number(l.ordens) }]));

  describe('valoresDoCiclo', () => {
    it('sums Bilhetagem orders of the cycle by group, with the already grouped part', async () => {
      await runner.query(`
        INSERT INTO ordem_pagamento (id, "nomeConsorcio", "dataCaptura", "dataOrdem", valor, "ordemPagamentoAgrupadoId") VALUES
          (1, 'VLT', '2026-11-13 10:00', '2026-11-13', 100.00, NULL),
          (2, 'VLT', '2026-11-17 08:00', '2026-11-16', 50.50, NULL),
          (3, 'STPC', '2026-11-14 10:00', '2026-11-14', 30.00, 900),
          (4, 'STPC', '2026-11-15 10:00', '2026-11-15', 20.00, NULL);
      `);

      expect(porGrupo(await repository.valoresDoCiclo(ciclo))).toEqual({
        'bilhetagem:VLT': { total: 150.5, agrupado: 0, ordens: 2 },
        'bilhetagem:STPC': { total: 50, agrupado: 30, ordens: 2 },
      });
    });

    it('leaves out orders of other cycles and names outside Bilhetagem', async () => {
      await runner.query(`
        INSERT INTO ordem_pagamento (id, "nomeConsorcio", "dataCaptura", "dataOrdem", valor) VALUES
          (1, 'VLT', '2026-11-12 10:00', '2026-11-12', 100.00),
          (2, 'VLT', '2026-11-17 10:00', '2026-11-17', 100.00),
          (3, 'Guardador', '2026-11-14 10:00', '2026-11-14', 100.00),
          (4, 'VLT', '2026-11-14 10:00', '2026-11-14', 7.00);
      `);

      expect(porGrupo(await repository.valoresDoCiclo(ciclo))).toEqual({
        'bilhetagem:VLT': { total: 7, agrupado: 0, ordens: 1 },
      });
    });

    it('counts MOBI-Rio BUM and names with other spacing or case in their group', async () => {
      await runner.query(`
        INSERT INTO ordem_pagamento (id, "nomeConsorcio", "dataCaptura", "dataOrdem", valor) VALUES
          (1, 'MOBI-Rio BUM', '2026-11-13 10:00', '2026-11-13', 10.00),
          (2, 'MobiRio', '2026-11-13 10:00', '2026-11-13', 5.00),
          (3, ' santa cruz ', '2026-11-13 10:00', '2026-11-13', 2.00);
      `);

      expect(porGrupo(await repository.valoresDoCiclo(ciclo))).toEqual({
        'bilhetagem:MobiRio': { total: 15, agrupado: 0, ordens: 2 },
        'bilhetagem:Santa Cruz': { total: 2, agrupado: 0, ordens: 1 },
      });
    });

    it('sums CETT gratuidade of the modais only, grouped by the gratuidade OPA', async () => {
      await runner.query(`
        INSERT INTO ordem_pagamento (id, "nomeConsorcio", "dataCaptura", "dataOrdem", valor, "valorGratuidade", "ordemPagamentoAgrupadoGratuidadeId") VALUES
          (1, 'STPL', '2026-11-13 10:00', '2026-11-13', 0, 40.00, 700),
          (2, 'STPL', '2026-11-14 10:00', '2026-11-14', 0, 2.25, NULL),
          (3, 'VLT', '2026-11-14 10:00', '2026-11-14', 0, 99.00, NULL),
          (4, 'TEC', '2026-11-14 10:00', '2026-11-14', 0, NULL, NULL);
      `);

      const linhas = porGrupo(await repository.valoresDoCiclo(ciclo));
      expect(linhas['cett:STPL']).toEqual({ total: 42.25, agrupado: 40, ordens: 2 });
      expect(Object.keys(linhas).filter((k) => k.startsWith('cett:'))).toEqual(['cett:STPL']);
    });
  });

  describe('situacaoDoCiclo', () => {
    const inserirOrdensComOpas = async () => {
      await runner.query(`
        INSERT INTO ordem_pagamento_agrupado (id, "dataPagamento", "pagadorId") VALUES
          (10, '2026-11-17 03:00', 1), (11, '2026-11-17 03:00', 1), (12, '2026-11-20 03:00', 1), (20, '2026-11-25 03:00', 2);
        INSERT INTO ordem_pagamento (id, "nomeConsorcio", "dataCaptura", "dataOrdem", valor, "ordemPagamentoAgrupadoId") VALUES
          (1, 'STPC', '2026-11-13 10:00', '2026-11-13', 1, 10),
          (2, 'STPC', '2026-11-13 11:00', '2026-11-13', 1, 10),
          (3, 'STPL', '2026-11-14 10:00', '2026-11-14', 1, 11),
          (4, 'TEC', '2026-11-15 10:00', '2026-11-15', 1, 12),
          (5, 'STPC', '2026-11-15 10:00', '2026-11-15', 1, 20);
      `);
    };

    it('takes the most frequent Bilhetagem OPA payment date, ignoring a resent OPA', async () => {
      await inserirOrdensComOpas();

      expect(await repository.situacaoDoCiclo(ciclo)).toEqual({ dataPagamento: '2026-11-17', remetido: false });
    });

    it('is sent once an OPA of the cycle has a history in a sent status', async () => {
      await inserirOrdensComOpas();
      await runner.query(`INSERT INTO ordem_pagamento_agrupado_historico (id, "ordemPagamentoAgrupadoId", "statusRemessa") VALUES (1, 11, 0), (2, 11, 1)`);

      expect(await repository.situacaoDoCiclo(ciclo)).toEqual({ dataPagamento: '2026-11-17', remetido: true });
    });

    it('is not sent when the OPA history is only "Criado"', async () => {
      await inserirOrdensComOpas();
      await runner.query(`INSERT INTO ordem_pagamento_agrupado_historico (id, "ordemPagamentoAgrupadoId", "statusRemessa") VALUES (1, 10, 0)`);

      expect((await repository.situacaoDoCiclo(ciclo)).remetido).toBe(false);
    });

    it('has no payment date when no order of the cycle has an OPA', async () => {
      await runner.query(`INSERT INTO ordem_pagamento (id, "nomeConsorcio", "dataCaptura", "dataOrdem", valor) VALUES (1, 'VLT', '2026-11-13 10:00', '2026-11-13', 1)`);

      expect(await repository.situacaoDoCiclo(ciclo)).toEqual({ dataPagamento: null, remetido: false });
    });
  });

  describe('pagadores', () => {
    it('returns the requested paying accounts', async () => {
      await runner.query(`
        INSERT INTO pagador VALUES
          (1, 'CONTA BILHETAGEM – CB', '4064', '9', '000600071084', '8'),
          (2, 'CETT', '4064', '9', '000600071083', '0'),
          (3, 'CONTA ROTATIVO', '4064', '9', '000566697069', '7');
      `);

      expect((await repository.pagadores([1, 2])).map((p) => p.id)).toEqual([1, 2]);
    });
  });
});
