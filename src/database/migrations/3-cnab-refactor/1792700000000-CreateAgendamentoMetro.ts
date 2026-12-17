import { MigrationInterface, QueryRunner } from 'typeorm';

/** Agendamento do Metrô: todo dia útil às 11:00. Prepara e gera o arquivo; o envio ao banco é manual. */
export class CreateAgendamentoMetro1792700000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      INSERT INTO public.agendamento_pagamento (tipo, hora, recorrente, dias_semana)
      SELECT 'metro', '11:00', true, ARRAY[1,2,3,4,5]
      WHERE NOT EXISTS (SELECT 1 FROM public.agendamento_pagamento WHERE tipo = 'metro');
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`UPDATE public.agendamento_pagamento SET ativo = false, excluido_em = now() WHERE tipo = 'metro' AND criado_por IS NULL;`);
  }
}
