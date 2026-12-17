import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Transferência da conta Arrecadação para as contas Bilhetagem e Rotativo (app-cct#716, ADR 0026).
 * - `pagador.chave` identifica a Arrecadação sem depender do número da conta, que começa como placeholder
 *   (`000000000000`) e recebe os dados reais depois, por update.
 * - Um preparo por ciclo; uma transferência por conta de destino; parcelas pelo ciclo de origem do valor
 *   (o próprio ciclo ou a pendência de ciclos anteriores), para a mesma diferença nunca entrar em dois ciclos.
 * - Nada é apagado: mudanças são transições de `situacao`.
 */
export class CreateTransferenciaArrecadacao1797000000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE public.pagador ADD COLUMN IF NOT EXISTS chave character varying(30);`);
    await queryRunner.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_pagador_chave ON public.pagador (chave) WHERE chave IS NOT NULL;`);
    // In production the Rotativo row (id 3) was inserted with an explicit id and the sequence stayed at 2.
    await queryRunner.query(`SELECT setval(pg_get_serial_sequence('public.pagador', 'id'), GREATEST((SELECT max(id) FROM public.pagador), 1));`);
    await queryRunner.query(`
      INSERT INTO public.pagador ("nomeEmpresa", agencia, "dvAgencia", conta, "dvConta", chave)
      SELECT 'CONTA ARRECADACAO', '0000', '0', '000000000000', '0', 'arrecadacao'
      WHERE NOT EXISTS (SELECT 1 FROM public.pagador WHERE chave = 'arrecadacao');
    `);
    await queryRunner.query(`
      CREATE SEQUENCE IF NOT EXISTS public.transferencia_arrecadacao_numero_documento_seq
        MINVALUE 1 MAXVALUE 999999 CYCLE;
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS public.transferencia_arrecadacao_preparo (
        id serial PRIMARY KEY,
        ciclo_inicio date NOT NULL,
        ciclo_fim date NOT NULL CHECK (ciclo_fim >= ciclo_inicio),
        data_pagamento date NOT NULL,
        situacao character varying(20) NOT NULL
          CHECK (situacao IN ('aguardandoAprovacao', 'cancelado', 'enviando', 'enviado', 'erroEnvio')),
        origem character varying(10) NOT NULL CHECK (origem IN ('job', 'manual')),
        preparado_por integer REFERENCES public."user"(id) ON DELETE SET NULL,
        preparado_em timestamp NOT NULL DEFAULT now(),
        aprovado_por integer REFERENCES public."user"(id) ON DELETE SET NULL,
        aprovado_em timestamp,
        nsa integer,
        nome_arquivo character varying(100),
        enviado_em timestamp,
        motivo_cancelamento character varying(200)
      );
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_transf_arrec_aguardando
        ON public.transferencia_arrecadacao_preparo (ciclo_inicio) WHERE situacao = 'aguardandoAprovacao';
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS public.transferencia_arrecadacao (
        id serial PRIMARY KEY,
        preparo_id integer NOT NULL REFERENCES public.transferencia_arrecadacao_preparo(id),
        conta character varying(12) NOT NULL CHECK (conta IN ('bilhetagem', 'rotativo')),
        pagador_destino_id integer NOT NULL REFERENCES public.pagador(id),
        valor_centavos bigint NOT NULL CHECK (valor_centavos > 0),
        numero_documento integer UNIQUE,
        situacao character varying(20) NOT NULL
          CHECK (situacao IN ('aguardandoAprovacao', 'cancelado', 'enviando', 'enviado', 'erroEnvio', 'efetivado', 'rejeitado')),
        ocorrencias character varying(30),
        retorno_em timestamp,
        CONSTRAINT uq_transf_arrec_preparo_conta UNIQUE (preparo_id, conta)
      );
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS public.transferencia_arrecadacao_parcela (
        id serial PRIMARY KEY,
        transferencia_id integer NOT NULL REFERENCES public.transferencia_arrecadacao(id),
        ciclo_inicio_origem date NOT NULL,
        valor_centavos bigint NOT NULL CHECK (valor_centavos > 0)
      );
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_transf_arrec_parcela_origem
        ON public.transferencia_arrecadacao_parcela (ciclo_inicio_origem, transferencia_id);
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS public.transferencia_arrecadacao_parcela;`);
    await queryRunner.query(`DROP TABLE IF EXISTS public.transferencia_arrecadacao;`);
    await queryRunner.query(`DROP TABLE IF EXISTS public.transferencia_arrecadacao_preparo;`);
    await queryRunner.query(`DROP SEQUENCE IF EXISTS public.transferencia_arrecadacao_numero_documento_seq;`);
    await queryRunner.query(`DELETE FROM public.pagador WHERE chave = 'arrecadacao';`);
    await queryRunner.query(`DROP INDEX IF EXISTS public.uq_pagador_chave;`);
    await queryRunner.query(`ALTER TABLE public.pagador DROP COLUMN IF EXISTS chave;`);
  }
}
