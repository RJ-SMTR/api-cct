import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Desconto por consórcio/modal na previsão do "Próximo pagamento" (ex.: Intersul 5%).
 * Histórico só de inserção: cada edição é uma linha nova, que vale a partir do ciclo `vigente_desde`
 * até uma linha mais nova. Percentual 0 encerra o desconto. Não altera valores de remessa.
 */
export class CreateDescontoGrupoPagamento1792250000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS public.desconto_grupo_pagamento (
        id serial PRIMARY KEY,
        conta character varying NOT NULL,
        grupo character varying NOT NULL,
        percentual numeric(20,12) NOT NULL CHECK (percentual >= 0 AND percentual <= 100),
        vigente_desde date NOT NULL,
        valor_base numeric(14,2),
        valor_final numeric(14,2),
        created_by integer REFERENCES public."user"(id) ON DELETE SET NULL,
        created_at timestamp NOT NULL DEFAULT now()
      );
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_desconto_grupo_pagamento_vigencia ON public.desconto_grupo_pagamento (conta, grupo, vigente_desde DESC, id DESC);`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS public.desconto_grupo_pagamento;`);
  }
}
