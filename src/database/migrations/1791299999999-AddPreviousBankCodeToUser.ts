import { MigrationInterface, QueryRunner } from 'typeorm';

/** Was applied to the deployed databases but never committed; 1791300000000 reads this column. */
export class AddPreviousBankCodeToUser1791299999999 implements MigrationInterface {
  name = 'AddPreviousBankCodeToUser1791299999999';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "previousBankCode" integer`);
  }

  /** Intentionally empty: the column may predate this migration and hold data. */
  public async down(): Promise<void> {
    return Promise.resolve();
  }
}
