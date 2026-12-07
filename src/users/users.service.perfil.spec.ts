import { HttpStatus } from '@nestjs/common';
import { Role } from 'src/roles/entities/role.entity';
import { RoleEnum } from 'src/roles/roles.enum';
import { UsersService } from './users.service';

/** PATCH /users/:id: quem pode editar o cadastro de quem. */
describe('UsersService.update: edição de cadastro de terceiros', () => {
  // id do usuário -> perfil
  const perfis: Record<number, number> = {
    1: RoleEnum.master_ti,
    2: RoleEnum.master,
    3: RoleEnum.admin,
    4: RoleEnum.admin,
    5: RoleEnum.aprovador_financeiro,
    6: RoleEnum.agentes,
    20: RoleEnum.user,
    21: RoleEnum.user,
  };
  let repositorio: any;
  let service: UsersService;

  beforeEach(() => {
    repositorio = {
      findOne: jest.fn(({ where: { id } }) => Promise.resolve(id in perfis ? { id, role: { id: perfis[id] } } : null)),
      update: jest.fn().mockResolvedValue({}),
    };
    service = new UsersService(repositorio, {} as any);
  });

  const editar = (alvo: number, solicitante: any) =>
    service.update(alvo, { password: 'nova-senha', bankAccount: '123' }, 'teste', solicitante);

  it.each([
    ['um permissionário editando outro', 21, 20],
    ['um permissionário editando o Admin Master TI', 1, 20],
    ['um guardador editando um permissionário', 20, 6],
    ['o perfil financeiro editando um permissionário', 20, 5],
    ['um Admin editando o Admin Master', 2, 3],
    ['um Admin editando o Admin Master TI', 1, 3],
    ['um Admin Master editando o Admin Master TI', 1, 2],
    ['um solicitante que não existe mais', 20, 999],
  ])('bloqueia %s', async (_caso, alvo, solicitante) => {
    await expect(editar(alvo, { id: solicitante })).rejects.toMatchObject({ status: HttpStatus.FORBIDDEN });
    expect(repositorio.update).not.toHaveBeenCalled();
  });

  it('bloqueia token sem id e alvo que não é número', async () => {
    await expect(editar(20, {})).rejects.toMatchObject({ status: HttpStatus.FORBIDDEN });
    await expect(editar(Number('abc'), { id: 1 })).rejects.toMatchObject({ status: HttpStatus.FORBIDDEN });
    expect(repositorio.update).not.toHaveBeenCalled();
  });

  it.each([
    ['o permissionário no próprio cadastro', 20, 20],
    ['o guardador no próprio cadastro', 6, 6],
    ['um Admin editando um permissionário', 20, 3],
    ['um Admin editando um guardador', 6, 3],
    ['um Admin editando outro Admin', 4, 3],
    ['um Admin Master editando um Admin', 3, 2],
    ['o Admin Master TI editando o Admin Master', 2, 1],
  ])('deixa %s', async (_caso, alvo, solicitante) => {
    await editar(alvo, { id: solicitante });
    expect(repositorio.update).toHaveBeenCalled();
  });

  it.each([
    ['um Admin', 3],
    ['um Admin Master', 2],
  ])('deixa %s fora da lista de exceção alterar os dados bancários do guardador', async (_caso, solicitante) => {
    const bancarios = { bankCode: 104, bankAgency: '1234', bankAccount: '55555', bankAccountDigit: '1' };
    await service.update(6, { ...bancarios, phone: '21999999999' }, 'teste', { id: solicitante });
    const gravado = repositorio.update.mock.calls[0][1];
    expect(gravado).toMatchObject(bancarios);
    // telefone e código de permissão do guardador continuam só com a lista de exceção
    expect(gravado).not.toHaveProperty('phone');
  });

  it('não interfere nas chamadas internas, sem usuário solicitante', async () => {
    await editar(1, undefined);
    expect(repositorio.update).toHaveBeenCalled();
  });
});

/** PATCH /users/:id: quem pode trocar o perfil (role). */
describe('UsersService.update: troca de perfil', () => {
  const perfis: Record<number, number> = { 1: RoleEnum.master_ti, 2: RoleEnum.master, 20: RoleEnum.user };
  let repositorio: any;
  let service: UsersService;

  beforeEach(() => {
    repositorio = {
      findOne: jest.fn(({ where: { id } }) => Promise.resolve(id in perfis ? { id, role: { id: perfis[id] } } : null)),
      update: jest.fn().mockResolvedValue({}),
    };
    service = new UsersService(repositorio, {} as any);
  });

  const trocar = (alvo: number, role: Role | null, solicitante?: number) =>
    service.update(alvo, { role }, 'teste', solicitante === undefined ? undefined : { id: solicitante });

  it.each([
    ['um permissionário promovendo a si mesmo', 20, 20],
    ['um Admin Master (role 0)', 20, 2],
    ['o próprio Admin Master TI', 1, 1],
  ])('bloqueia %s', async (_caso, alvo, solicitante) => {
    await expect(trocar(alvo, new Role(RoleEnum.admin), solicitante)).rejects.toMatchObject({ status: HttpStatus.FORBIDDEN });
    expect(repositorio.update).not.toHaveBeenCalled();
  });

  it('bloqueia remover o perfil sem ser Admin Master TI', async () => {
    await expect(trocar(20, null, 20)).rejects.toMatchObject({ status: HttpStatus.FORBIDDEN });
  });

  it('deixa o Admin Master TI trocar o perfil de outro usuário', async () => {
    await trocar(20, new Role(RoleEnum.admin), 1);
    expect(repositorio.update).toHaveBeenCalled();
  });

  it('não bloqueia quando o perfil enviado é o mesmo', async () => {
    await trocar(20, new Role(RoleEnum.user), 20);
    expect(repositorio.update).toHaveBeenCalled();
  });

  it('não interfere nas chamadas internas, sem usuário solicitante', async () => {
    await trocar(20, new Role(RoleEnum.admin));
    expect(repositorio.update).toHaveBeenCalled();
  });
});
