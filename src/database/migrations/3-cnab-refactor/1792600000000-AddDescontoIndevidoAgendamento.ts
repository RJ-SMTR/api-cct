import { MigrationInterface, QueryRunner } from 'typeorm';

/** Opção de descontar pagamentos indevidos no agendamento de guardadores. Os agendamentos já criados continuam sem desconto. */
export class AddDescontoIndevidoAgendamento1792600000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE public.agendamento_pagamento ADD COLUMN IF NOT EXISTS descontar_indevido boolean NOT NULL DEFAULT false;`);
    await queryRunner.query(`ALTER TABLE public.agendamento_pagamento ADD COLUMN IF NOT EXISTS valor_desconto_indevido numeric(12,2);`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE public.agendamento_pagamento DROP COLUMN IF EXISTS valor_desconto_indevido;`);
    await queryRunner.query(`ALTER TABLE public.agendamento_pagamento DROP COLUMN IF EXISTS descontar_indevido;`);
  }
}
