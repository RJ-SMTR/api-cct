import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Agendamento do preparo dos pagamentos (Pagamentos > Configurações) e o histórico das execuções.
 * O agendador só prepara; gerar remessa e enviar ao banco continuam manuais.
 * Começa vazia, então nada roda até alguém agendar.
 */
export class CreateAgendamentoPagamento1792500000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS public.agendamento_pagamento (
        id serial PRIMARY KEY,
        tipo character varying NOT NULL,
        hora character varying(5) NOT NULL,
        recorrente boolean NOT NULL,
        dias_semana integer[],
        data_unica date,
        ativo boolean NOT NULL DEFAULT true,
        criado_por integer REFERENCES public."user"(id) ON DELETE SET NULL,
        criado_em timestamp NOT NULL DEFAULT now(),
        excluido_em timestamp
      );
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS public.execucao_agendamento_pagamento (
        id serial PRIMARY KEY,
        agendamento_id integer REFERENCES public.agendamento_pagamento(id) ON DELETE SET NULL,
        tipo character varying NOT NULL,
        data_execucao date NOT NULL,
        data_pagamento date NOT NULL,
        periodo_inicio date,
        periodo_fim date,
        status character varying NOT NULL,
        mensagem text,
        iniciado_em timestamp NOT NULL DEFAULT now(),
        finalizado_em timestamp,
        CONSTRAINT uq_execucao_agendamento_dia UNIQUE (agendamento_id, data_execucao)
      );
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_execucao_agendamento_pagamento_iniciado ON public.execucao_agendamento_pagamento (iniciado_em DESC);`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS public.execucao_agendamento_pagamento;`);
    await queryRunner.query(`DROP TABLE IF EXISTS public.agendamento_pagamento;`);
  }
}
