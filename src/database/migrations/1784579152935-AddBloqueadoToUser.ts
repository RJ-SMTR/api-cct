import { MigrationInterface, QueryRunner } from 'typeorm';

/** Was applied to the deployed databases but never committed; 1784579152936 alters this column. */
export class AddBloqueadoToUser1784579152935 implements MigrationInterface {
  name = 'AddBloqueadoToUser1784579152935';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "bloqueado" boolean DEFAULT false`);
  }

  /** Intentionally empty: the column may predate this migration, and reverting must not unblock users. */
  public async down(): Promise<void> {
    return Promise.resolve();
  }
}
