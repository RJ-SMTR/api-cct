import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Perfis com acesso a cada tela, quando alterados em Permissão de Usuários.
 * Histórico só de inserção: vale a linha mais nova de cada tela; `perfis` nulo volta ao padrão do sistema.
 * Começa vazia, então nada muda até alguém salvar.
 */
export class CreatePermissaoTela1792400000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS public.permissao_tela (
        id serial PRIMARY KEY,
        tela character varying NOT NULL,
        perfis integer[],
        alterado_por integer REFERENCES public."user"(id) ON DELETE SET NULL,
        alterado_em timestamp NOT NULL DEFAULT now()
      );
    `);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS idx_permissao_tela_tela ON public.permissao_tela (tela, id DESC);`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS public.permissao_tela;`);
  }
}
