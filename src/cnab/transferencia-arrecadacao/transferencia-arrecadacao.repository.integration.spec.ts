/**
 * Local PostgreSQL only: creates and drops its own database, so no existing data is touched.
 * TRANSFERENCIA_ARRECADACAO_TEST_PORT=5432 TRANSFERENCIA_ARRECADACAO_TEST_PASSWORD=... npx jest transferencia-arrecadacao.repository.integration
 */
import { CreateTransferenciaArrecadacao1797000000000 } from 'src/database/migrations/3-cnab-refactor/1797000000000-CreateTransferenciaArrecadacao';
import { DataSource } from 'typeorm';
import { TransferenciaArrecadacaoRepository } from './transferencia-arrecadacao.repository';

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
});
