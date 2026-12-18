/**
 * Local PostgreSQL only: creates and drops its own database, so no existing data is touched.
 * DESCONTO_CONSORCIO_TEST_PORT=5462 DESCONTO_CONSORCIO_TEST_PASSWORD=... npx jest desconto-consorcio.repository.integration
 */
import { HeaderArquivoStatus } from 'src/cnab/enums/pagamento/header-arquivo-status.enum';
import { CreateDescontoConsorcio1792700000000 } from 'src/database/migrations/3-cnab-refactor/1792700000000-CreateDescontoConsorcio';
import { DataSource } from 'typeorm';
import { cicloDoDia, somarDias } from '../service/proximo-pagamento.utils';
import { DescontoConsorcioRepository, NovaVersaoDesconto } from './desconto-consorcio.repository';

const suite = process.env.DESCONTO_CONSORCIO_TEST_PORT ? describe : describe.skip;
const BANCO = `desconto_consorcio_teste_${process.pid}`;

const conectar = (database: string) =>
  new DataSource({
    type: 'postgres',
    host: '127.0.0.1',
    port: Number(process.env.DESCONTO_CONSORCIO_TEST_PORT),
    username: 'postgres',
    password: process.env.DESCONTO_CONSORCIO_TEST_PASSWORD ?? 'postgres',
    database,
  }).initialize();

suite('DescontoConsorcioRepository (PostgreSQL)', () => {
  let ds: DataSource;
  let repository: DescontoConsorcioRepository;

  beforeAll(async () => {
    const admin = await conectar('postgres');
    await admin.query(`CREATE DATABASE ${BANCO}`);
    await admin.destroy();
    ds = await conectar(BANCO);
    await ds.query(`
      CREATE TABLE "user" (id integer PRIMARY KEY, "fullName" varchar);
      CREATE TABLE ordem_pagamento_agrupado (id integer PRIMARY KEY, "valorTotal" numeric(13,5));
      CREATE TABLE ordem_pagamento (id integer PRIMARY KEY, "nomeConsorcio" varchar, "dataCaptura" timestamp, "dataOrdem" date, "ordemPagamentoAgrupadoId" integer, valor numeric(13,5));
      CREATE TABLE ordem_pagamento_agrupado_historico (id integer PRIMARY KEY, "ordemPagamentoAgrupadoId" integer);
      CREATE TABLE header_arquivo (id integer PRIMARY KEY, status varchar);
      CREATE TABLE header_lote (id integer PRIMARY KEY, "headerArquivoId" integer);
      CREATE TABLE detalhe_a (id integer PRIMARY KEY, "ordemPagamentoAgrupadoHistoricoId" integer, "headerLoteId" integer);
      INSERT INTO "user" VALUES (7, 'Pessoa Teste');
    `);
    const runner = ds.createQueryRunner();
    await new CreateDescontoConsorcio1792700000000().up(runner);
    await runner.release();
    repository = new DescontoConsorcioRepository(ds);
  });

  afterAll(async () => {
    if (ds?.isInitialized) await ds.destroy();
    const admin = await conectar('postgres');
    await admin.query(`DROP DATABASE IF EXISTS ${BANCO}`);
    await admin.destroy();
  });

  beforeEach(async () => {
    await ds.query(`TRUNCATE desconto_consorcio, desconto_consorcio_aplicado, ordem_pagamento, ordem_pagamento_agrupado, ordem_pagamento_agrupado_historico, header_arquivo, header_lote, detalhe_a`);
  });

  const inserir = (parcial: Partial<NovaVersaoDesconto> = {}) =>
    repository.inserir({
      descontoId: null,
      consorcio: 'Intersul',
      efeito: 'retido',
      forma: 'percentual',
      quantia: 5,
      descritivo: 'Desconto judicial',
      cicloInicio: '2026-12-15',
      cicloFim: null,
      encerrado: false,
      usuarioId: 7,
      ...parcial,
    });

  const quantias = async (ciclo: string) => (await repository.vigentes(ciclo)).map((v) => v.quantia);

  describe('versions', () => {
    it('stores a new discount with author and date', async () => {
      const criado = await inserir();

      expect(criado).toEqual({
        id: expect.any(Number),
        descontoId: criado.id,
        consorcio: 'Intersul',
        efeito: 'retido',
        forma: 'percentual',
        quantia: '5.00',
        descritivo: 'Desconto judicial',
        cicloInicio: '2026-12-15',
        cicloFim: null,
        encerrado: false,
        criadoEm: expect.any(Date),
        criadoPor: 'Pessoa Teste',
      });
      expect(await repository.ultimasVersoes()).toEqual([criado]);
    });

    it('applies a change only from its cycle on and keeps the previous version', async () => {
      const { descontoId } = await inserir();
      await inserir({ descontoId, quantia: 6, cicloInicio: '2026-12-18' });

      expect(await quantias('2026-12-11')).toEqual([]);
      expect(await quantias('2026-12-15')).toEqual(['5.00']);
      expect(await quantias('2026-12-18')).toEqual(['6.00']);
      expect((await repository.versoes(descontoId)).map((v) => v.quantia)).toEqual(['6.00', '5.00']);
      expect((await repository.ultimasVersoes()).map((v) => v.quantia)).toEqual(['6.00']);
    });

    it('stops after the last cycle or when ended', async () => {
      await inserir({ cicloFim: '2026-12-18' });
      const { descontoId } = await inserir({ consorcio: 'VLT', quantia: 8 });
      await inserir({ descontoId, consorcio: 'VLT', quantia: 8, cicloInicio: '2026-12-18', encerrado: true });

      expect(await quantias('2026-12-15')).toEqual(['5.00', '8.00']);
      expect(await quantias('2026-12-18')).toEqual(['5.00']);
      expect(await quantias('2026-12-22')).toEqual([]);
    });
  });

  describe('temPagamentoEnviado', () => {
    const ordem = async (status: string | null, nome = 'Intersul') => {
      await ds.query(`INSERT INTO ordem_pagamento VALUES (1, $1, '2026-12-16 10:00', '2026-12-15', 10)`, [nome]);
      if (!status) return;
      await ds.query(`INSERT INTO ordem_pagamento_agrupado_historico VALUES (20, 10)`);
      await ds.query(`INSERT INTO header_arquivo VALUES (30, $1)`, [status]);
      await ds.query(`INSERT INTO header_lote VALUES (40, 30)`);
      await ds.query(`INSERT INTO detalhe_a VALUES (50, 20, 40)`);
    };

    it('is true only for the consortium and cycles of a payment already sent', async () => {
      await ordem(HeaderArquivoStatus._3_remessaEnviado);

      expect(await repository.temPagamentoEnviado('Intersul', '2026-12-15', null)).toBe(true);
      expect(await repository.temPagamentoEnviado('Intersul', '2026-12-11', '2026-12-17')).toBe(true);
      expect(await repository.temPagamentoEnviado('Intersul', '2026-12-18', null)).toBe(false);
      expect(await repository.temPagamentoEnviado('Intersul', '2026-12-11', '2026-12-14')).toBe(false);
      expect(await repository.temPagamentoEnviado('VLT', '2026-12-15', null)).toBe(false);
    });

    it('ignores a late order: the cycle comes from dataOrdem, not from dataCaptura', async () => {
      await ordem(HeaderArquivoStatus._3_remessaEnviado);
      await ds.query(`UPDATE ordem_pagamento SET "dataOrdem" = '2026-12-14'`);

      expect(await repository.temPagamentoEnviado('Intersul', '2026-12-15', null)).toBe(false);
      expect(await repository.temPagamentoEnviado('Intersul', '2026-12-11', null)).toBe(true);
    });

    it('counts MOBI-Rio BUM as MobiRio', async () => {
      await ordem(HeaderArquivoStatus._3_remessaEnviado, 'MOBI-Rio BUM');

      expect(await repository.temPagamentoEnviado('MobiRio', '2026-12-15', null)).toBe(true);
    });

    it.each([
      ['grouped but not prepared', null],
      ['with the file generated but not sent', HeaderArquivoStatus._2_remessaGerado],
    ])('is false for a payment %s', async (_caso, status) => {
      await ordem(status);

      expect(await repository.temPagamentoEnviado('Intersul', '2026-12-15', null)).toBe(false);
    });
  });

  describe('parcelasPorCiclo', () => {
    it('adds up the orders by payment, consortium and the same cycle used by the dashboard', async () => {
      const dias = Array.from({ length: 14 }, (_, i) => somarDias('2026-12-11', i));
      await ds.query(`INSERT INTO ordem_pagamento_agrupado VALUES (10, 14.00007), (11, 5)`);
      for (const [i, dia] of dias.entries()) await ds.query(`INSERT INTO ordem_pagamento VALUES ($1, 'Intersul', $2::text::date, $2::text::date, 10, 1.00001)`, [i + 1, dia]);
      await ds.query(`INSERT INTO ordem_pagamento VALUES (90, 'MOBI-Rio BUM', '2026-12-16', NULL, 11, 5), (91, 'VLT', '2026-12-16', '2026-12-16', NULL, 9)`);

      const parcelas = await repository.parcelasPorCiclo([10, 11]);

      const esperado = [...new Set(dias.map((d) => cicloDoDia(d).dataInicio))];
      expect(parcelas.filter((p) => p.agrupadoId === 10).map((p) => p.cicloInicio)).toEqual(esperado);
      expect(parcelas.slice(0, 2)).toEqual([
        { agrupadoId: 10, consorcio: 'Intersul', cicloInicio: '2026-12-11', valor: '4.00004', valorTotal: '14.00007' },
        { agrupadoId: 10, consorcio: 'Intersul', cicloInicio: '2026-12-15', valor: '3.00003', valorTotal: '14.00007' },
      ]);
      expect(parcelas.filter((p) => p.agrupadoId === 11)).toEqual([{ agrupadoId: 11, consorcio: 'MobiRio', cicloInicio: '2026-12-15', valor: '5.00000', valorTotal: '5.00000' }]);
    });
  });

  it('parcelasPorCiclo puts an order captured in the next cycle in the cycle of its dataOrdem', async () => {
    await ds.query(`INSERT INTO ordem_pagamento_agrupado VALUES (10, 7)`);
    await ds.query(`INSERT INTO ordem_pagamento VALUES (1, 'Intersul', '2026-12-18 10:00', '2026-12-17', 10, 7)`);

    expect((await repository.parcelasPorCiclo([10])).map((p) => p.cicloInicio)).toEqual(['2026-12-15']);
  });

  describe('applied discounts', () => {
    const linhas = () => ds.query(`SELECT desconto_consorcio_id AS id, ordem_pagamento_agrupado_id AS opa, valor FROM desconto_consorcio_aplicado ORDER BY 1, 2`);

    it('records the same preparation twice without duplicating, and drops what no longer applies', async () => {
      await ds.query(`INSERT INTO ordem_pagamento_agrupado VALUES (1), (2)`);
      const a = await inserir();
      const b = await inserir({ forma: 'valor', quantia: 10 });
      const aplicados = [
        { id: a.id, agrupadoId: 1, cicloInicio: '2026-12-15', valor: 5.25 },
        { id: b.id, agrupadoId: 1, cicloInicio: '2026-12-15', valor: 10 },
      ];
      await repository.gravarAplicados([1], aplicados);
      await repository.gravarAplicados([1], aplicados);

      expect(await linhas()).toEqual([
        { id: a.id, opa: 1, valor: '5.25' },
        { id: b.id, opa: 1, valor: '10.00' },
      ]);

      await repository.gravarAplicados([1], []);
      expect(await linhas()).toEqual([]);
    });

    it('adds up, in cents, what every version of a discount took in the cycle', async () => {
      await ds.query(`INSERT INTO ordem_pagamento_agrupado VALUES (1), (2), (3)`);
      const a = await inserir({ forma: 'valor', quantia: 100 });
      const b = await inserir({ descontoId: a.descontoId, forma: 'valor', quantia: 150 });
      await repository.gravarAplicados([1, 2], [
        { id: a.id, agrupadoId: 1, cicloInicio: '2026-12-15', valor: 49.99 },
        { id: b.id, agrupadoId: 2, cicloInicio: '2026-12-15', valor: 25.01 },
      ]);

      expect(await repository.aplicadosNoCiclo('2026-12-15', [3])).toEqual(new Map([[a.descontoId, 7500]]));
    });

    it('tells the discounts already taken by other payments of the cycle, until the payment is deleted', async () => {
      await ds.query(`INSERT INTO ordem_pagamento_agrupado VALUES (1), (2)`);
      const a = await inserir();
      await repository.gravarAplicados([1], [{ id: a.id, agrupadoId: 1, cicloInicio: '2026-12-15', valor: 5 }]);

      expect(await repository.aplicadosNoCiclo('2026-12-15', [2])).toEqual(new Map([[a.descontoId, 500]]));
      expect(await repository.aplicadosNoCiclo('2026-12-15', [1])).toEqual(new Map());
      expect(await repository.aplicadosNoCiclo('2026-12-18', [2])).toEqual(new Map());

      await ds.query(`DELETE FROM ordem_pagamento_agrupado WHERE id = 1`);
      expect(await repository.aplicadosNoCiclo('2026-12-15', [2])).toEqual(new Map());
    });
  });
});
