import { Controller, Get, INestApplication, Module, UseGuards, ValidationPipe } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CreatePermissaoTela1792400000000 } from 'src/database/migrations/3-cnab-refactor/1792400000000-CreatePermissaoTela';
import { Roles } from 'src/roles/roles.decorator';
import { RolesGuard } from 'src/roles/roles.guard';
import { Telas } from 'src/roles/telas.decorator';
import * as request from 'supertest';
import { DataSource } from 'typeorm';
import { PermissaoTelaModule } from './permissao-tela.module';

// Só roda contra um Postgres descartável, informado explicitamente (nunca usa o .env). Cria e apaga tabelas.
const URL = process.env.PERMISSAO_TELA_DB_URL;
const suite = URL ? describe : describe.skip;

@Roles(0)
@Telas('upload')
@Controller('exemplo')
class ExemploController {
  @Get()
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  get() {
    return 'ok';
  }
}

// Módulo separado, como nos módulos reais: o RolesGuard precisa enxergar o serviço global.
@Module({ controllers: [ExemploController] })
class ExemploModule {}

suite('Acessos por tela (Postgres)', () => {
  let app: INestApplication;
  let db: DataSource;
  // usuário 1 = Admin Master TI, usuário 2 = Admin
  const como = (id: number, roleId: number) => ({ 'x-user': JSON.stringify({ id, role: { id: roleId } }) });
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    global.__localTzOffset = 0;
    const modulo = await Test.createTestingModule({
      imports: [TypeOrmModule.forRoot({ type: 'postgres', url: URL }), PermissaoTelaModule, ExemploModule],
    })
      .overrideGuard(AuthGuard('jwt'))
      .useValue({
        canActivate: (ctx: any) => {
          const req = ctx.switchToHttp().getRequest();
          req.user = JSON.parse(req.headers['x-user']);
          return true;
        },
      })
      .compile();
    app = modulo.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true }));
    await app.init();
    db = app.get(DataSource);
    await db.query(`DROP TABLE IF EXISTS public.permissao_tela, public."user", public.role`);
    await db.query(`CREATE TABLE public.role (id int PRIMARY KEY, name varchar)`);
    await db.query(`CREATE TABLE public."user" (id int PRIMARY KEY, "roleId" int, "deletedAt" timestamp)`);
    await db.query(`INSERT INTO public.role VALUES (0,'Admin Master'),(1,'Admin'),(7,'Admin Master TI')`);
    await db.query(`INSERT INTO public."user" VALUES (1,7,NULL),(2,1,NULL)`);
    await new CreatePermissaoTela1792400000000().up(db.createQueryRunner());
  });

  afterAll(async () => {
    await app?.close();
  });

  it('inclui o perfil, passa a bloquear o excluído e volta ao padrão', async () => {
    await http().get('/exemplo').set(como(2, 1)).expect(403);
    await http().get('/exemplo').set(como(9, 0)).expect(200);

    const salvo = await http().put('/permissao-telas/upload').set(como(1, 7)).send({ perfis: [1] }).expect(200);
    expect(salvo.body.personalizadas).toEqual({ upload: [1] });
    expect(salvo.body.perfis).toHaveLength(3);
    await http().get('/exemplo').set(como(2, 1)).expect(200);
    await http().get('/exemplo').set(como(9, 0)).expect(403);

    const restaurado = await http().delete('/permissao-telas/upload').set(como(1, 7)).expect(200);
    expect(restaurado.body.personalizadas).toEqual({});
    await http().get('/exemplo').set(como(2, 1)).expect(403);

    const historico = await db.query(`SELECT perfis, alterado_por FROM public.permissao_tela ORDER BY id`);
    expect(historico).toEqual([
      { perfis: [1], alterado_por: 1 },
      { perfis: null, alterado_por: 1 },
    ]);
  });

  it('lista vazia é aceita; quem não é da TI não altera; corpo inválido é recusado', async () => {
    await http().put('/permissao-telas/upload').set(como(2, 1)).send({ perfis: [1] }).expect(403);
    // token ainda diz TI, mas o perfil gravado é outro
    await http().put('/permissao-telas/upload').set(como(2, 7)).send({ perfis: [1] }).expect(403);
    await http().put('/permissao-telas/upload').set(como(1, 7)).send({ perfis: ['1'] }).expect(400);
    await http().put('/permissao-telas/auditoria').set(como(1, 7)).send({ perfis: [1] }).expect(404);
    const salvo = await http().put('/permissao-telas/upload').set(como(1, 7)).send({ perfis: [] }).expect(200);
    expect(salvo.body.personalizadas).toEqual({ upload: [] });
  });
});
