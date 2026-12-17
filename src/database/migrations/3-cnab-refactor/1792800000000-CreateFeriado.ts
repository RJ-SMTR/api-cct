import { MigrationInterface, QueryRunner } from 'typeorm';

/** Feriados em que o agendamento do Metrô não roda (cadastrados em Pagamentos > Configurações). */
export class CreateFeriado1792800000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS public.feriado (
        data date PRIMARY KEY,
        descricao varchar(100),
        criado_por int,
        criado_em timestamp NOT NULL DEFAULT now()
      );
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS public.feriado;`);
  }
}
