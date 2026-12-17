/**
 * Consortium payments with discounts, from grouping to the bank return, on the real module. SFTP and BigQuery are mocked.
 * Run with RUN_RETORNO_DB_TESTS=1 against a disposable LOCAL database with the project structure, whose name contains "test".
 */
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { getDataSourceToken, TypeOrmModule } from '@nestjs/typeorm';
import { BigqueryService } from 'src/bigquery/bigquery.service';
import { BigqueryOrdemPagamentoGuardadorRepository } from 'src/bigquery/repositories/bigquery-ordem-pagamento-guardador.repository';
import { BigqueryOrdemPagamentoRepository } from 'src/bigquery/repositories/bigquery-ordem-pagamento.repository';
import { BigqueryTransacaoRepository } from 'src/bigquery/repositories/bigquery-transacao.repository';
import { BigqueryOrdemPagamentoService } from 'src/bigquery/services/bigquery-ordem-pagamento.service';
import { BigqueryTransacaoService } from 'src/bigquery/services/bigquery-transacao.service';
import { CnabModule } from 'src/cnab/cnab.module';
import { FavorecidoEmpresaCpfCnpjEnum } from 'src/cnab/enums/favorecido-empresa.enum';
import { parseCnab240Pagamento } from 'src/cnab/utils/cnab/cnab-104-utils';
import appConfig from 'src/config/app.config';
import appleConfig from 'src/config/apple.config';
import authConfig from 'src/config/auth.config';
import databaseConfig from 'src/config/database.config';
import facebookConfig from 'src/config/facebook.config';
import fileConfig from 'src/config/file.config';
import gcsConfig from 'src/config/gcs.config';
import googleConfig from 'src/config/google.config';
import mailConfig from 'src/config/mail.config';
import sftpConfig from 'src/config/sftp.config';
import twitterConfig from 'src/config/twitter.config';
import { TypeOrmConfigService } from 'src/database/typeorm-config.service';
import { SftpClientService } from 'src/sftp/sftp-client/sftp-client.service';
import { SftpService } from 'src/sftp/sftp.service';
import { CustomLogger } from 'src/utils/custom-logger';
import { getInicioDoDiaBrasilia } from 'src/utils/date-utils';
import { DataSource, DataSourceOptions } from 'typeorm';
import { DescontoConsorcioRepository } from '../repository/desconto-consorcio.repository';
import { PagamentoConsorcioRepository } from '../repository/pagamento-consorcio.repository';
import { remessaParaRetorno } from '../test/remessa-to-retorno';
import { DescontoConsorcioService } from './desconto-consorcio.service';
import { PagamentoConsorcioService } from './pagamento-consorcio.service';
import { ProximoPagamentoService } from './proximo-pagamento.service';
import { RetornoService } from './retorno.service';

const suite = process.env.RUN_RETORNO_DB_TESTS ? describe : describe.skip;

const B = 993000000;
const INTERSUL = B + 1;
const VLT = B + 2;
// Ciclo de terça 06/01/2099 a quinta 08/01/2099, e o de sexta 09 a segunda 12.
const INICIO = new Date('2099-01-06T00:00:00.000Z');
const FIM = new Date('2099-01-08T23:59:59.999Z');
const FIM_DOIS_CICLOS = new Date('2099-01-12T23:59:59.999Z');

suite('Pagamento de consórcios com descontos (integração, SFTP/BQ mockados)', () => {
  let app: any;
  let ds: DataSource;
  let pagamentos: PagamentoConsorcioService;
  let descontos: DescontoConsorcioService;
  let descontoRepository: DescontoConsorcioRepository;
  let retorno: RetornoService;
  let nsaAntes: string;

  const silenciarLog = () => (['debug', 'log', 'warn', 'error'] as const).forEach((m) => jest.spyOn(CustomLogger.prototype, m).mockImplementation(() => undefined));

  beforeAll(async () => {
    (global as any).__localTzOffset = 0;
    silenciarLog();
    const vazio = {};
    const modulo = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [databaseConfig, authConfig, appConfig, mailConfig, fileConfig, facebookConfig, googleConfig, twitterConfig, appleConfig, sftpConfig, gcsConfig], envFilePath: ['.env'] }),
        TypeOrmModule.forRootAsync({
          useClass: TypeOrmConfigService,
          dataSourceFactory: (options: DataSourceOptions) => {
            const { host, database } = options as any;
            if (!['localhost', '127.0.0.1'].includes(host) || !/test/i.test(database)) throw new Error('Use um banco local descartável, com "test" no nome.');
            return new DataSource({ ...options, logging: false }).initialize();
          },
        }),
        CnabModule,
      ],
    })
      .overrideProvider(SftpService)
      .useValue({ getFirstRetornoPagamento: () => Promise.resolve(null), moveToBackup: () => Promise.resolve(undefined), submitCnabRemessa: () => Promise.reject(new Error('envio não é permitido no teste')) })
      .overrideProvider(SftpClientService)
      .useValue(vazio)
      .overrideProvider(BigqueryService)
      .useValue(vazio)
      .overrideProvider(BigqueryOrdemPagamentoService)
      .useValue(vazio)
      .overrideProvider(BigqueryOrdemPagamentoRepository)
      .useValue(vazio)
      .overrideProvider(BigqueryOrdemPagamentoGuardadorRepository)
      .useValue(vazio)
      .overrideProvider(BigqueryTransacaoService)
      .useValue(vazio)
      .overrideProvider(BigqueryTransacaoRepository)
      .useValue(vazio)
      .compile();
    app = modulo.createNestApplication();
    await app.init();
    ds = app.get(getDataSourceToken());
    pagamentos = app.get(PagamentoConsorcioService);
    descontos = app.get(DescontoConsorcioService);
    descontoRepository = app.get(DescontoConsorcioRepository);
    retorno = app.get(RetornoService);
    nsaAntes = (await ds.query(`SELECT value FROM setting WHERE name = 'cnab_current_nsa'`))[0].value;
  }, 120000);

  afterAll(async () => {
    if (ds?.isInitialized) {
      await limpar();
      await ds.query(`UPDATE setting SET value = $1 WHERE name = 'cnab_current_nsa'`, [nsaAntes]);
    }
    if (app) await app.close();
  });

  beforeEach(async () => {
    silenciarLog();
    await limpar();
    await ds.query(
      `INSERT INTO public."user"(id, provider, "fullName", "cpfCnpj", "bankCode", "bankAccount", "bankAgency", "bankAccountDigit", "bloqueado", "createdAt", "updatedAt") VALUES
         ($1, 'email', 'TESTE INTERSUL', $3, 104, '99990001', '0001', '1', false, now(), now()),
         ($2, 'email', 'TESTE VLT', '99999999000191', 104, '99990002', '0001', '2', false, now(), now())`,
      [INTERSUL, VLT, FavorecidoEmpresaCpfCnpjEnum.Intersul],
    );
  });

  afterEach(() => jest.restoreAllMocks());

  async function limpar() {
    const opas = (await ds.query(`SELECT DISTINCT "ordemPagamentoAgrupadoId" AS id FROM ordem_pagamento WHERE id >= $1 AND id < $1 + 1000 AND "ordemPagamentoAgrupadoId" IS NOT NULL`, [B])).map((r: any) => r.id);
    const detalhes = await ds.query(
      `SELECT da.id, da."headerLoteId" AS lote, hl."headerArquivoId" AS arquivo FROM detalhe_a da JOIN ordem_pagamento_agrupado_historico h ON h.id = da."ordemPagamentoAgrupadoHistoricoId"
         JOIN header_lote hl ON hl.id = da."headerLoteId" WHERE h."ordemPagamentoAgrupadoId" = ANY($1)`,
      [opas],
    );
    const ids = (campo: string) => detalhes.map((d: any) => d[campo]);
    await ds.query(`DELETE FROM detalhe_a_valor_lancamento_auditoria WHERE "detalheAId" = ANY($1)`, [ids('id')]);
    await ds.query(`DELETE FROM detalhe_b WHERE "detalheAId" = ANY($1)`, [ids('id')]);
    await ds.query(`DELETE FROM detalhe_a WHERE id = ANY($1)`, [ids('id')]);
    await ds.query(`DELETE FROM header_lote WHERE id = ANY($1)`, [ids('lote')]);
    await ds.query(`DELETE FROM header_arquivo WHERE id = ANY($1)`, [ids('arquivo')]);
    await ds.query(`DELETE FROM ordem_pagamento_agrupado_historico WHERE "ordemPagamentoAgrupadoId" = ANY($1)`, [opas]);
    await ds.query(`DELETE FROM ordem_pagamento WHERE id >= $1 AND id < $1 + 1000`, [B]);
    await ds.query(`DELETE FROM ordem_pagamento_agrupado WHERE id = ANY($1)`, [opas]);
    await ds.query(`TRUNCATE desconto_consorcio, desconto_consorcio_aplicado`);
    await ds.query(`DELETE FROM public."user" WHERE id IN ($1, $2)`, [INTERSUL, VLT]);
  }

  let proximaOrdem = 0;
  const ordem = (userId: number, valor: number | string, dia = '2099-01-07') =>
    ds.query(
      `INSERT INTO ordem_pagamento(id, "userId", valor, "dataOrdem", "dataCaptura", "nomeConsorcio", "nomeOperadora", "createdAt", "updatedAt", "bqUpdatedAt")
       VALUES ($1, $2, $3, $4::text::date, $4::text::timestamp, $5, 'TESTE', now(), now(), now())`,
      [B + 100 + (proximaOrdem++ % 800), userId, valor, dia, userId === INTERSUL ? 'Intersul' : 'VLT'],
    );

  const desconto = (parcial: Record<string, unknown> = {}) => descontos.criar({ consorcio: 'Intersul', efeito: 'retido', forma: 'percentual', quantia: 5, descritivo: 'Desconto judicial', cicloInicio: '2099-01-06', ...parcial } as any, null as any);

  const preparar = (fim = FIM) => pagamentos.prepararPagamentos(INICIO, fim);
  const valores = async () =>
    Object.fromEntries(
      (
        await ds.query(
          `SELECT DISTINCT op."nomeConsorcio" AS nome, opa."valorTotal"::float AS bruto, da."valorLancamento"::float AS lancado, da."valorRealEfetivado"::float AS efetivado, h."statusRemessa" AS status
             FROM ordem_pagamento op JOIN ordem_pagamento_agrupado opa ON opa.id = op."ordemPagamentoAgrupadoId"
             JOIN ordem_pagamento_agrupado_historico h ON h."ordemPagamentoAgrupadoId" = opa.id LEFT JOIN detalhe_a da ON da."ordemPagamentoAgrupadoHistoricoId" = h.id
            WHERE op.id >= $1 AND op.id < $1 + 1000`,
          [B],
        )
      ).map(({ nome, ...resto }: any) => [nome, resto]),
    );
  const aplicados = async () => (await ds.query(`SELECT valor::float AS valor FROM desconto_consorcio_aplicado ORDER BY desconto_consorcio_id, id`)).map((a: any) => a.valor);

  it('prepara o líquido, preserva o bruto e registra quanto cada desconto retirou; sem desconto nada muda', async () => {
    await ordem(INTERSUL, 60000);
    await ordem(INTERSUL, 40000, '2099-01-08');
    await ordem(VLT, '1234.56780');
    await desconto();
    await desconto({ forma: 'valor', quantia: 1000 });

    await preparar();

    expect(await valores()).toEqual({
      Intersul: { bruto: 100000, lancado: 94000, efetivado: 94000, status: 1 },
      VLT: { bruto: 1234.5678, lancado: 1234.57, efetivado: 1234.57, status: 1 },
    });
    expect(await aplicados()).toEqual([5000, 1000]);
  });

  it('o arquivo leva o líquido e o retorno efetiva a Intersul pelo bruto menos o retido', async () => {
    await ordem(INTERSUL, 100000);
    await desconto({ efeito: 'debito_a_parte', descritivo: 'Débito autorizado' });
    await desconto({ forma: 'valor', quantia: 1000 });
    await preparar();

    const [cnab] = await pagamentos.gerarRemessa();
    const detalhe: any = (parseCnab240Pagamento(cnab.content) as any).lotes[0].registros[0].detalheA;
    expect(detalhe.valorLancamento.convertedValue).toBe(94000);

    const volta = remessaParaRetorno(cnab.content, { ocorrenciaDetalheA: '00', ocorrenciaHeaderLote: '00' });
    await retorno.salvarRetorno({ name: 'r1.ret', content: volta });
    expect((await valores()).Intersul).toEqual({ bruto: 100000, lancado: 94000, efetivado: 99000, status: 2 });
    await retorno.salvarRetorno({ name: 'r2.ret', content: volta });
    expect((await valores()).Intersul).toEqual({ bruto: 100000, lancado: 99000, efetivado: 99000, status: 3 });
  });

  it('limpar e preparar de novo chega ao mesmo líquido', async () => {
    await ordem(INTERSUL, 100000);
    await desconto({ forma: 'valor', quantia: 1000 });
    await preparar();
    const antes = await valores();

    await pagamentos.limparPreparoAtual();
    expect(await aplicados()).toEqual([]);
    await preparar();

    expect(antes.Intersul.lancado).toBe(99000);
    expect(await valores()).toEqual(antes);
    expect(await aplicados()).toEqual([1000]);
  });

  it('preparo interrompido antes de mudar o status é refeito com o desconto atual, sem descontar de novo', async () => {
    await ordem(INTERSUL, 100000);
    const { descontoId } = await desconto({ forma: 'valor', quantia: 1000 });
    await preparar();
    await ds.query(`UPDATE ordem_pagamento_agrupado_historico SET "statusRemessa" = 0 WHERE "ordemPagamentoAgrupadoId" IN (SELECT "ordemPagamentoAgrupadoId" FROM ordem_pagamento WHERE "userId" = $1)`, [INTERSUL]);
    await descontos.alterar(descontoId, { efeito: 'retido', forma: 'valor', quantia: 1500, descritivo: 'Desconto judicial', cicloInicio: '2099-01-06' }, null as any);

    await preparar();

    expect((await valores()).Intersul).toEqual({ bruto: 100000, lancado: 98500, efetivado: 98500, status: 1 });
    expect(await aplicados()).toEqual([1500]);
  });

  it('segundo preparo do ciclo não desconta o valor em R$ outra vez, e o que já estava preparado não muda', async () => {
    await ordem(INTERSUL, 100000, '2099-01-06');
    await desconto({ forma: 'valor', quantia: 1000 });
    await pagamentos.prepararPagamentos(INICIO, new Date('2099-01-06T23:59:59.999Z'));
    await ordem(INTERSUL, 500, '2099-01-07');

    await pagamentos.prepararPagamentos(new Date('2099-01-07T00:00:00.000Z'), FIM);

    const lancados = await ds.query(
      `SELECT DISTINCT da.id, da."valorLancamento"::float AS v FROM detalhe_a da JOIN ordem_pagamento_agrupado_historico h ON h.id = da."ordemPagamentoAgrupadoHistoricoId"
         JOIN ordem_pagamento op ON op."ordemPagamentoAgrupadoId" = h."ordemPagamentoAgrupadoId" WHERE op."userId" = $1 ORDER BY da.id`,
      [INTERSUL],
    );
    expect(lancados.map((l: any) => l.v)).toEqual([99000, 500]);
    expect(await aplicados()).toEqual([1000]);
  });

  it('alterar o desconto não muda o preparado; o pagamento com dois ciclos usa o desconto de cada um', async () => {
    const { descontoId } = await desconto();
    await ordem(INTERSUL, 100);
    await preparar();
    await descontos.alterar(descontoId, { efeito: 'retido', forma: 'percentual', quantia: 10, descritivo: 'Novo percentual', cicloInicio: '2099-01-09' }, null as any);
    expect((await valores()).Intersul.lancado).toBe(95);

    await pagamentos.limparPreparoAtual();
    await ordem(INTERSUL, 200, '2099-01-09');
    await preparar(FIM_DOIS_CICLOS);

    expect((await valores()).Intersul).toMatchObject({ bruto: 300, lancado: 275 });
    expect(await aplicados()).toEqual([5, 20]);
  });

  it('"Próximo pagamento" de um ciclo preparado segue o que foi aplicado; limpo o preparo, volta ao cadastro atual', async () => {
    const intersul = async () => {
      const { contas } = await app.get(ProximoPagamentoService).proximoPagamento({ data: '2099-01-07' });
      const { retido, debitoAParte, totalComDesconto, descontos: lista } = contas[0].grupos.find((g: any) => g.grupo === 'Intersul');
      return { retido, debitoAParte, totalComDesconto, lista: lista.map((d: any) => [d.quantia, d.valor]) };
    };
    const fixo = { efeito: 'retido', forma: 'valor', descritivo: 'Desconto judicial', cicloInicio: '2099-01-06' };
    await ordem(INTERSUL, 100000);
    const debito = await desconto({ efeito: 'debito_a_parte', descritivo: 'Débito autorizado' });
    const { descontoId } = await desconto({ forma: 'valor', quantia: 1000 });
    const previsto = await intersul();
    await preparar();
    await descontos.alterar(descontoId, { ...fixo, quantia: 2000 } as any, null as any);
    await descontos.encerrar(debito.descontoId, { aPartirDe: '2099-01-06' }, null as any);

    expect(previsto).toEqual({ retido: 1000, debitoAParte: 5000, totalComDesconto: 99000, lista: [[5, 5000], [1000, 1000]] });
    expect(await intersul()).toEqual(previsto);
    expect((await valores()).Intersul).toMatchObject({ lancado: 94000, efetivado: 99000 });

    await ordem(INTERSUL, 500);
    expect(await intersul()).toMatchObject({ retido: 1000, totalComDesconto: 99500 });

    await pagamentos.limparPreparoAtual();
    expect(await intersul()).toEqual({ retido: 2000, debitoAParte: 0, totalComDesconto: 98500, lista: [[2000, 2000]] });
  });

  it('agrupado sem preparo concluído ainda usa o cadastro atual', async () => {
    await ordem(INTERSUL, 100);
    await desconto({ forma: 'valor', quantia: 10 });
    await ds.query(`UPDATE public."user" SET "fullName" = '' WHERE id = $1`, [INTERSUL]);
    await preparar();

    const { contas } = await app.get(ProximoPagamentoService).proximoPagamento({ data: '2099-01-07' });

    expect(contas[0].grupos.find((g: any) => g.grupo === 'Intersul')).toMatchObject({ agrupado: 100, retido: 10, totalComDesconto: 90 });
  });

  it('preparo interrompido depois de registrar o desconto: a previsão conta o percentual uma vez só', async () => {
    await ordem(INTERSUL, 100);
    await desconto();
    await preparar();
    await ds.query(`UPDATE ordem_pagamento_agrupado_historico SET "statusRemessa" = 0 WHERE "ordemPagamentoAgrupadoId" IN (SELECT "ordemPagamentoAgrupadoId" FROM ordem_pagamento WHERE "userId" = $1)`, [INTERSUL]);
    expect(await aplicados()).toEqual([5]);

    const { contas } = await app.get(ProximoPagamentoService).proximoPagamento({ data: '2099-01-07' });

    expect(contas[0].grupos.find((g: any) => g.grupo === 'Intersul')).toMatchObject({ retido: 5, totalComDesconto: 95 });
  });

  it('ordem atrasada de um ciclo com desconto maior que ela: o desconto se limita a ela, o resto é pago e o pagamento traz o aviso', async () => {
    await ordem(INTERSUL, 100000);
    await ordem(INTERSUL, 10);
    await ds.query(`UPDATE ordem_pagamento SET "dataOrdem" = '2099-01-05' WHERE "userId" = $1 AND valor = 10`, [INTERSUL]);
    await desconto({ forma: 'valor', quantia: 1000, cicloInicio: '2099-01-02', cicloFim: '2099-01-02' });

    const lista = await preparar();

    expect((await valores()).Intersul).toEqual({ bruto: 100010, lancado: 100000, efetivado: 100000, status: 1 });
    expect(await aplicados()).toEqual([10]);
    expect(lista.find((p) => p.nomeConsorcio === 'Intersul')?.avisos).toEqual(['Os descontos do ciclo de 2099-01-02 (R$ 1000.00) foram limitados ao valor das ordens desse ciclo (R$ 10.00)']);
  });

  it('desconto maior ou igual ao valor: o consórcio fica fora com o motivo, as ordens ficam livres e os demais seguem', async () => {
    await ordem(INTERSUL, 100);
    await ordem(VLT, 50);
    await desconto({ forma: 'valor', quantia: 100 });
    const aviso = jest.spyOn(CustomLogger.prototype, 'warn').mockImplementation(() => undefined);

    const preparados = await preparar();

    expect(preparados.map((p) => [p.nomeConsorcio, p.valorBi])).toEqual([['VLT', 50]]);
    expect(await ds.query(`SELECT "ordemPagamentoAgrupadoId" AS opa FROM ordem_pagamento WHERE "userId" = $1`, [INTERSUL])).toEqual([{ opa: null }]);
    expect(await aplicados()).toEqual([]);
    expect(aviso.mock.calls.map(([m]) => m)).toContain('Fora da remessa: Intersul: os descontos do ciclo de 2099-01-06 (R$ 100.00) são maiores ou iguais ao valor (R$ 100.00)');
  });

  it('se os descontos não puderem ser lidos, o preparo para sem agrupar nada', async () => {
    await ordem(INTERSUL, 100);
    jest.spyOn(descontoRepository, 'vigentes').mockRejectedValue(new Error('banco fora'));

    await expect(preparar()).rejects.toThrow('banco fora');

    expect(await valores()).toEqual({});
  });

  it('pagamento descartado por falta de dados não consome o desconto em R$', async () => {
    await ordem(INTERSUL, 100);
    await desconto({ forma: 'valor', quantia: 10 });
    await ds.query(`UPDATE public."user" SET "fullName" = '' WHERE id = $1`, [INTERSUL]);

    await preparar();

    expect((await valores()).Intersul).toMatchObject({ lancado: null, status: 0 });
    expect(await aplicados()).toEqual([]);
  });

  it('a lista de preparados traz bruto, desconto, líquido e descritivos; a lista dos modais não muda', async () => {
    await ordem(INTERSUL, 100000);
    await ordem(VLT, 50);
    await desconto({ efeito: 'debito_a_parte', descritivo: 'Débito autorizado' });
    await desconto({ forma: 'valor', quantia: 1000.5 });

    const lista = await preparar();

    expect(lista).toEqual([
      {
        detalheAId: expect.any(Number),
        agrupadoId: expect.any(Number),
        nomeConsorcio: 'Intersul',
        nomeUsuario: 'TESTE INTERSUL',
        valorAgrupado: 100000,
        valorBi: 93999.5,
        valorDesconto: 6000.5,
        descontos: [
          { descritivo: 'Débito autorizado', efeito: 'debito_a_parte', valor: 5000 },
          { descritivo: 'Desconto judicial', efeito: 'retido', valor: 1000.5 },
        ],
      },
      { detalheAId: expect.any(Number), agrupadoId: expect.any(Number), nomeConsorcio: 'VLT', nomeUsuario: 'TESTE VLT', valorAgrupado: 50, valorBi: 50, valorDesconto: 0, descontos: [] },
    ]);

    const semPedirDescontos = (await app.get(PagamentoConsorcioRepository).listarPreparados(getInicioDoDiaBrasilia(), ['VLT'])) as any[];
    expect(Object.keys(semPedirDescontos[0])).toEqual(['detalheAId', 'nomeConsorcio', 'nomeUsuario', 'valorAgrupado', 'valorBi']);
  });
});
