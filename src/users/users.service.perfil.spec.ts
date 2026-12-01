import { HttpStatus } from '@nestjs/common';
import { Role } from 'src/roles/entities/role.entity';
import { RoleEnum } from 'src/roles/roles.enum';
import { UsersService } from './users.service';

/** PATCH /users/:id: quem pode trocar o perfil (role). */
describe('UsersService.update: troca de perfil', () => {
  const perfis: Record<number, number> = { 1: RoleEnum.master_ti, 2: RoleEnum.master, 20: RoleEnum.user };
  let repositorio: any;
  let service: UsersService;

  beforeEach(() => {
    repositorio = {
      findOne: jest.fn(async ({ where: { id } }) => (id in perfis ? { id, role: { id: perfis[id] } } : null)),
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
