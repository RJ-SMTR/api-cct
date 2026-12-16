import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Descontos por consórcio (Pagamentos > Descontos) e quanto cada um retirou de cada pagamento.
 * `desconto_consorcio` só recebe inserções: cada alteração ou encerramento é uma versão nova do mesmo `desconto_id`,
 * que vale a partir de `ciclo_inicio`. Começa vazia: os descontos de `desconto_grupo_pagamento` não são migrados.
 */
export class CreateDescontoConsorcio1792700000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS public.desconto_consorcio (
        id serial PRIMARY KEY,
        desconto_id integer NOT NULL,
        consorcio character varying NOT NULL,
        efeito character varying NOT NULL CHECK (efeito IN ('retido', 'debito_a_parte')),
        forma character varying NOT NULL CHECK (forma IN ('percentual', 'valor')),
        quantia numeric(14,2) NOT NULL CHECK (quantia > 0 AND (forma <> 'percentual' OR quantia < 100)),
        descritivo character varying(200) NOT NULL,
        ciclo_inicio date NOT NULL,
        ciclo_fim date CHECK (ciclo_fim >= ciclo_inicio),
        encerrado boolean NOT NULL DEFAULT false,
        criado_por integer REFERENCES public."user"(id) ON DELETE SET NULL,
        criado_em timestamp NOT NULL DEFAULT now()
      );
    `);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS idx_desconto_consorcio_versao ON public.desconto_consorcio (desconto_id, id DESC);`);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS public.desconto_consorcio_aplicado (
        id serial PRIMARY KEY,
        desconto_consorcio_id integer NOT NULL REFERENCES public.desconto_consorcio(id),
        ordem_pagamento_agrupado_id integer NOT NULL REFERENCES public.ordem_pagamento_agrupado(id) ON DELETE CASCADE,
        ciclo_inicio date NOT NULL,
        valor numeric(14,2) NOT NULL CHECK (valor > 0),
        CONSTRAINT uq_desconto_consorcio_aplicado UNIQUE (ordem_pagamento_agrupado_id, desconto_consorcio_id, ciclo_inicio)
      );
    `);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS idx_desconto_consorcio_aplicado_ciclo ON public.desconto_consorcio_aplicado (ciclo_inicio, desconto_consorcio_id);`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS public.desconto_consorcio_aplicado;`);
    await queryRunner.query(`DROP TABLE IF EXISTS public.desconto_consorcio;`);
  }
}
