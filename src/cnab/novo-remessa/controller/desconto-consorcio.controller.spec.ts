import { ExecutionContext, INestApplication, ValidationPipe, VersioningType } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { PermissaoTelaService } from 'src/permissao-telas/permissao-tela.service';
import { RoleEnum } from 'src/roles/roles.enum';
import validationOptions from 'src/utils/validation-options';
import * as request from 'supertest';
import { DescontoConsorcioRepository } from '../repository/desconto-consorcio.repository';
import { DescontoConsorcioService } from '../service/desconto-consorcio.service';
import { DescontoConsorcioController } from './desconto-consorcio.controller';

const URL = '/v1/pagamentos/descontos';
const VERSAO = {
  id: 1,
  descontoId: 1,
  consorcio: 'Intersul',
  efeito: 'retido',
  forma: 'percentual',
  quantia: '5.00',
  descritivo: 'Desconto judicial',
  cicloInicio: '2026-12-15',
  cicloFim: null,
  encerrado: false,
  criadoEm: '2026-12-10T12:00:00.000Z',
  criadoPor: 'Pessoa Teste',
};
const CORPO = { consorcio: 'Intersul', efeito: 'retido', forma: 'percentual', quantia: 5, descritivo: 'Desconto judicial', cicloInicio: '2026-12-15' };

// Real pipe, guard and service: only the database and the login are replaced.
describe('DescontoConsorcioController', () => {
  let app: INestApplication;
  let perfil: RoleEnum;
  let personalizadas: Map<string, number[]>;
  const repository = {
    vigentes: jest.fn(),
    ultimasVersoes: jest.fn(),
    versoes: jest.fn(),
    inserir: jest.fn(),
    temPagamentoEnviado: jest.fn(),
  };

  beforeAll(async () => {
    const modulo = await Test.createTestingModule({
      controllers: [DescontoConsorcioController],
      providers: [DescontoConsorcioService, { provide: DescontoConsorcioRepository, useValue: repository }, { provide: PermissaoTelaService, useValue: { personalizadas: () => Promise.resolve(personalizadas) } }],
    })
      .overrideGuard(AuthGuard('jwt'))
      .useValue({
        canActivate: (contexto: ExecutionContext) => {
          contexto.switchToHttp().getRequest().user = { id: 7, role: { id: perfil } };
          return true;
        },
      })
      .compile();
    app = modulo.createNestApplication();
    app.enableVersioning({ type: VersioningType.URI });
    app.useGlobalPipes(new ValidationPipe(validationOptions));
    await app.init();
  });

  afterAll(() => app.close());

  beforeEach(() => {
    jest.resetAllMocks();
    perfil = RoleEnum.master_ti;
    personalizadas = new Map();
    repository.vigentes.mockResolvedValue([VERSAO]);
    repository.ultimasVersoes.mockResolvedValue([VERSAO]);
    repository.versoes.mockResolvedValue([VERSAO]);
    repository.inserir.mockResolvedValue(VERSAO);
    repository.temPagamentoEnviado.mockResolvedValue(false);
  });

  const http = () => request(app.getHttpServer());

  it('GET lists the discounts', async () => {
    const { body } = await http().get(URL).expect(200);

    expect(body).toEqual([{ ...VERSAO, quantia: 5, situacao: 'vigente', vigente: { ...VERSAO, quantia: 5 } }]);
  });

  it('POST creates with the logged user as author', async () => {
    const { body } = await http().post(URL).send(CORPO).expect(200);

    expect(body).toEqual({ ...VERSAO, quantia: 5 });
    expect(repository.inserir).toHaveBeenCalledWith({ ...CORPO, descontoId: null, cicloFim: null, encerrado: false, usuarioId: 7 });
  });

  it('PUT adds a version', async () => {
    await http()
      .put(`${URL}/1`)
      .send({ ...CORPO, quantia: 6 })
      .expect(200);

    expect(repository.inserir).toHaveBeenCalledWith(expect.objectContaining({ descontoId: 1, quantia: 6, encerrado: false, usuarioId: 7 }));
  });

  it('POST encerrar ends the discount', async () => {
    await http().post(`${URL}/1/encerrar`).send({ aPartirDe: '2026-12-18' }).expect(200);

    expect(repository.inserir).toHaveBeenCalledWith(expect.objectContaining({ descontoId: 1, cicloInicio: '2026-12-18', encerrado: true, usuarioId: 7 }));
  });

  it('GET historico lists the versions', async () => {
    const { body } = await http().get(`${URL}/1/historico`).expect(200);

    expect(body).toEqual([{ ...VERSAO, quantia: 5 }]);
  });

  it('answers 400 to invalid data, with the message, and does not store', async () => {
    const { body } = await http()
      .post(URL)
      .send({ ...CORPO, quantia: 100 })
      .expect(400);

    expect(body).toEqual({ error: 'O percentual deve ser maior que 0 e menor que 100.' });
    await http().post(URL).send({}).expect(400);
    await http().put(`${URL}/abc`).send(CORPO).expect(400);
    expect(repository.inserir).not.toHaveBeenCalled();
  });

  it('answers 409 when the cycle was already sent and 404 to an unknown discount', async () => {
    repository.temPagamentoEnviado.mockResolvedValue(true);
    await http().put(`${URL}/1`).send(CORPO).expect(409);

    repository.versoes.mockResolvedValue([]);
    await http().get(`${URL}/99/historico`).expect(404);
    expect(repository.inserir).not.toHaveBeenCalled();
  });

  it('answers 403 on every route to a profile without access to the screen', async () => {
    perfil = RoleEnum.admin_finan;

    await http().get(URL).expect(403);
    await http().post(URL).send(CORPO).expect(403);
    await http().put(`${URL}/1`).send(CORPO).expect(403);
    await http().post(`${URL}/1/encerrar`).send({ aPartirDe: '2026-12-18' }).expect(403);
    await http().get(`${URL}/1/historico`).expect(403);
    expect(repository.inserir).not.toHaveBeenCalled();
  });

  it('accepts a profile that received the screen in Permissão de Usuários', async () => {
    perfil = RoleEnum.admin_finan;
    personalizadas = new Map([['pagamentos-descontos', [RoleEnum.admin_finan]]]);

    await http().get(URL).expect(200);
  });
});
