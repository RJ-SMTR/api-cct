import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Índice parcial no vínculo pai/filha de ordem_pagamento_agrupado. A gratuidade pendente (e a remessa de gratuidade)
 * procura "as filhas deste agrupado" para cada pagamento; sem o índice, cada busca varre a tabela inteira.
 */
export class AddIndexPaiOrdemPagamentoAgrupado1792200000000 implements MigrationInterface {
  name = 'AddIndexPaiOrdemPagamentoAgrupado1792200000000';
  // CREATE INDEX CONCURRENTLY não pode rodar dentro de transação; evita travar escritas na tabela.
  transaction = false;

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_opa_agrupado_pai"
      ON "ordem_pagamento_agrupado" ("ordemPagamentoAgrupadoId")
      WHERE "ordemPagamentoAgrupadoId" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_opa_agrupado_pai"`);
  }
}
