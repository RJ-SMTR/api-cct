import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Was applied to the deployed databases but never committed, so 1784579152936 failed on an empty database.
 * Does nothing when the table exists: later migrations already changed its columns and constraints.
 */
export class CreateOrdemPagamentoGuardador1783515431599 implements MigrationInterface {
  name = 'CreateOrdemPagamentoGuardador1783515431599';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (await queryRunner.hasTable('ordem_pagamento_guardador')) {
      return;
    }
    await queryRunner.query(`
      CREATE TABLE "ordem_pagamento_guardador" (
        "id" integer NOT NULL,
        "data_ordem" date NOT NULL,
        "id_status_ordem" integer NOT NULL,
        "id_ordem_pagamento_estacionamento" integer NOT NULL,
        "id_cliente" integer NOT NULL,
        "qtd_verificado" integer NOT NULL,
        "valor_unitario_verificado" numeric(13,5) NOT NULL,
        "valor_total_verificado" numeric(13,5) NOT NULL,
        "data_pagamento" date NOT NULL,
        "data_inclusao" date NOT NULL,
        "userId" integer NOT NULL,
        CONSTRAINT "PK_OrdemPagamentoGuardadorId" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(`
      ALTER TABLE "ordem_pagamento_guardador"
      ADD CONSTRAINT "FK_OrdemPagamentoGuardador_user_ManyToOne"
      FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
    `);
  }

  /** Intentionally empty: up() may have found a table already holding payment data, and reverting must not drop it. */
  public async down(): Promise<void> {
    return Promise.resolve();
  }
}
