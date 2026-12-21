import { ExecutionContext, HttpException, HttpStatus, INestApplication, ValidationPipe, VersioningType } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { PermissaoTelaService } from 'src/permissao-telas/permissao-tela.service';
import { RoleEnum } from 'src/roles/roles.enum';
import validationOptions from 'src/utils/validation-options';
import * as request from 'supertest';
import { TransferenciaAprovacaoService } from './transferencia-aprovacao.service';
import { TransferenciaArrecadacaoController } from './transferencia-arrecadacao.controller';
import { TransferenciaConsultaService } from './transferencia-consulta.service';
import { TransferenciaPreparoService } from './transferencia-preparo.service';

const URL = '/v1/pagamentos/transferencia-arrecadacao';

// Real pipe and guard: only the services and the login are replaced.
describe('TransferenciaArrecadacaoController', () => {
  let app: INestApplication;
  let perfil: RoleEnum;
  let personalizadas: Map<string, number[]>;
  const consulta = { consultar: jest.fn(), historico: jest.fn(), detalhamento: jest.fn() };
  const preparo = { preparar: jest.fn(), limpar: jest.fn() };
  const aprovacao = { aprovar: jest.fn() };

  beforeAll(async () => {
    const modulo = await Test.createTestingModule({
      controllers: [TransferenciaArrecadacaoController],
      providers: [
        { provide: TransferenciaConsultaService, useValue: consulta },
        { provide: TransferenciaPreparoService, useValue: preparo },
        { provide: TransferenciaAprovacaoService, useValue: aprovacao },
        { provide: PermissaoTelaService, useValue: { personalizadas: () => Promise.resolve(personalizadas) } },
      ],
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
  });

  const http = () => request(app.getHttpServer());

  it('GET returns the cycle values for the given date (ARR-05)', async () => {
    consulta.consultar.mockResolvedValue({ ciclo: { dataInicio: '2026-12-18' }, preparo: null });
    const { body } = await http().get(URL).query({ data: '2026-12-20' }).expect(200);
    expect(body).toEqual({ ciclo: { dataInicio: '2026-12-18' }, preparo: null });
    expect(consulta.consultar).toHaveBeenCalledWith('2026-12-20');
  });

  it('GET passes on the 400 of an invalid date (ARR-11)', async () => {
    consulta.consultar.mockRejectedValue(new HttpException({ error: 'data inválida' }, HttpStatus.BAD_REQUEST));
    await http().get(URL).query({ data: '2026-02-30' }).expect(400);
  });

  it('GET historico lists the preparos (ARR-10)', async () => {
    consulta.historico.mockResolvedValue([{ id: 3 }]);
    const { body } = await http().get(`${URL}/historico`).expect(200);
    expect(body).toEqual([{ id: 3 }]);
  });

  it('POST preparos prepares with the logged user as author (ARR-15)', async () => {
    preparo.preparar.mockResolvedValue({ id: 77 });
    const { body } = await http().post(`${URL}/preparos`).send({ data: '2026-12-20' }).expect(200);
    expect(body).toEqual({ id: 77 });
    expect(preparo.preparar).toHaveBeenCalledWith('2026-12-20', { userId: 7 });
  });

  it('POST preparos without a date answers 422, as every invalid body in the API, and prepares nothing', async () => {
    await http().post(`${URL}/preparos`).send({}).expect(422);
    expect(preparo.preparar).not.toHaveBeenCalled();
  });

  it('POST preparos passes on a 422 of the service (ARR-18)', async () => {
    preparo.preparar.mockRejectedValue(new HttpException({ error: 'Não há valor a transferir neste ciclo.' }, HttpStatus.UNPROCESSABLE_ENTITY));
    const { body } = await http().post(`${URL}/preparos`).send({ data: '2026-12-20' }).expect(422);
    expect(body.error).toMatch(/valor a transferir/);
  });

  it('GET detalhamento returns the breakdown for the given date', async () => {
    consulta.detalhamento.mockResolvedValue({ bilhetagem: { necessario: 1, grupos: [] } });
    const { body } = await http().get(`${URL}/detalhamento`).query({ data: '2026-12-20' }).expect(200);
    expect(body).toEqual({ bilhetagem: { necessario: 1, grupos: [] } });
    expect(consulta.detalhamento).toHaveBeenCalledWith('2026-12-20');
  });

  it('POST limpar clears the preparo as the logged user', async () => {
    preparo.limpar.mockResolvedValue({ id: 77, situacao: 'cancelado' });
    const { body } = await http().post(`${URL}/preparos/77/limpar`).expect(200);
    expect(body).toEqual({ id: 77, situacao: 'cancelado' });
    expect(preparo.limpar).toHaveBeenCalledWith(77, { userId: 7 });
  });

  it('POST limpar passes on the 409 of a preparo already sent', async () => {
    preparo.limpar.mockRejectedValue(new HttpException({ error: 'O preparo está enviado e não pode ser limpo.' }, HttpStatus.CONFLICT));
    await http().post(`${URL}/preparos/77/limpar`).expect(409);
  });

  it('POST aprovar sends the user and the role to the approval (ARR-23)', async () => {
    aprovacao.aprovar.mockResolvedValue({ id: 77, situacao: 'enviado' });
    await http().post(`${URL}/preparos/77/aprovar`).expect(200);
    expect(aprovacao.aprovar).toHaveBeenCalledWith(77, { userId: 7, roleId: RoleEnum.master_ti });
  });

  it('POST aprovar passes on the 409 with the differences (ARR-29)', async () => {
    aprovacao.aprovar.mockRejectedValue(new HttpException({ error: 'mudou', diferencas: [{ conta: 'bilhetagem', preparado: 1, recalculado: 2 }] }, HttpStatus.CONFLICT));
    const { body } = await http().post(`${URL}/preparos/77/aprovar`).expect(409);
    expect(body.diferencas).toEqual([{ conta: 'bilhetagem', preparado: 1, recalculado: 2 }]);
  });

  it.each([RoleEnum.master, RoleEnum.admin, RoleEnum.admin_finan, RoleEnum.aprovador_financeiro])(
    'refuses role %p with 403 while the screen is not granted to it (ARR-12, ARR-22)',
    async (role) => {
      perfil = role;
      await http().get(URL).expect(403);
      await http().post(`${URL}/preparos`).send({ data: '2026-12-20' }).expect(403);
      await http().post(`${URL}/preparos/77/aprovar`).expect(403);
      await http().get(`${URL}/detalhamento`).expect(403);
      await http().post(`${URL}/preparos/77/limpar`).expect(403);
      expect(preparo.preparar).not.toHaveBeenCalled();
      expect(preparo.limpar).not.toHaveBeenCalled();
      expect(aprovacao.aprovar).not.toHaveBeenCalled();
    },
  );

  it('lets a role in once the screen is granted to it; the approval service still decides who approves (ARR-31)', async () => {
    perfil = RoleEnum.admin;
    personalizadas = new Map([['pagamentos-transferencia-arrecadacao', [RoleEnum.admin]]]);
    consulta.consultar.mockResolvedValue({});
    aprovacao.aprovar.mockRejectedValue(new HttpException({ error: 'Só Admin Master ou Admin Master TI' }, HttpStatus.FORBIDDEN));
    await http().get(URL).expect(200);
    await http().post(`${URL}/preparos/77/aprovar`).expect(403);
    expect(aprovacao.aprovar).toHaveBeenCalledWith(77, { userId: 7, roleId: RoleEnum.admin });
  });
});
