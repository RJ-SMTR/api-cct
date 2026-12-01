import { HttpStatus } from '@nestjs/common';
import { RoleEnum } from 'src/roles/roles.enum';
import { PermissaoUsuariosService, paraUsuarioPermissao, pareceDocumento } from './permissao-usuarios.service';

const ADMIN_TI = 1;
const ALVO = 20;
const PERFIS = [
  { id: RoleEnum.admin, name: 'Admin' },
  { id: RoleEnum.user, name: 'User' },
  { id: RoleEnum.master_ti, name: 'Admin Master TI' },
];

describe('PermissaoUsuariosService', () => {
  let perfilDoSolicitante: number;
  let usuarios: any;
  let perfis: any;
  let consulta: any;
  let service: PermissaoUsuariosService;

  beforeEach(() => {
    perfilDoSolicitante = RoleEnum.master_ti;
    consulta = {};
    for (const metodo of ['leftJoin', 'select', 'andWhere', 'setParameters', 'orderBy', 'addOrderBy', 'skip', 'take']) {
      consulta[metodo] = jest.fn(() => consulta);
    }
    consulta.getManyAndCount = jest.fn().mockResolvedValue([[{ id: ALVO, fullName: 'Maria', role: PERFIS[1] }], 1]);
    usuarios = {
      findOne: jest.fn(async ({ where: { id } }) => {
        if (id === ADMIN_TI) return { id, role: { id: perfilDoSolicitante } };
        if (id === ALVO) return { id, fullName: 'Maria', cpfCnpj: '12345678900', permitCode: '999', role: PERFIS[1] };
        return null;
      }),
      update: jest.fn(),
      createQueryBuilder: jest.fn(() => consulta),
    };
    perfis = {
      find: jest.fn().mockResolvedValue(PERFIS),
      findOne: jest.fn(async ({ where: { id } }) => PERFIS.find((p) => p.id === id) ?? null),
    };
    service = new PermissaoUsuariosService(usuarios, perfis);
  });

  it('grava só o perfil novo e devolve o usuário atualizado', async () => {
    const resultado = await service.alterarPerfil(ALVO, RoleEnum.admin, ADMIN_TI);

    expect(usuarios.update).toHaveBeenCalledWith({ id: ALVO }, { role: { id: RoleEnum.admin } });
    expect(resultado).toMatchObject({ id: ALVO, nome: 'Maria', permitCode: '999', role: { id: RoleEnum.admin, name: 'Admin' } });
  });

  it('não grava quando o perfil já é o pedido', async () => {
    await service.alterarPerfil(ALVO, RoleEnum.user, ADMIN_TI);
    expect(usuarios.update).not.toHaveBeenCalled();
  });

  it('recusa quem não é mais Admin Master TI no banco, mesmo com o token antigo', async () => {
    perfilDoSolicitante = RoleEnum.admin;

    await expect(service.alterarPerfil(ALVO, RoleEnum.admin, ADMIN_TI)).rejects.toMatchObject({ status: HttpStatus.FORBIDDEN });
    await expect(service.listar({}, ADMIN_TI)).rejects.toMatchObject({ status: HttpStatus.FORBIDDEN });
    await expect(service.listarPerfis(ADMIN_TI)).rejects.toMatchObject({ status: HttpStatus.FORBIDDEN });
    expect(usuarios.update).not.toHaveBeenCalled();
  });

  it.each([
    ['o próprio usuário', ADMIN_TI, RoleEnum.admin, HttpStatus.UNPROCESSABLE_ENTITY],
    ['um perfil inexistente', ALVO, 99, HttpStatus.UNPROCESSABLE_ENTITY],
    ['um usuário inexistente', 777, RoleEnum.admin, HttpStatus.NOT_FOUND],
  ])('recusa alterar %s', async (_caso, usuarioId, roleId, status) => {
    await expect(service.alterarPerfil(usuarioId, roleId, ADMIN_TI)).rejects.toMatchObject({ status });
    expect(usuarios.update).not.toHaveBeenCalled();
  });

  it('pagina, limita o tamanho da página e filtra por perfil, inclusive o 0', async () => {
    const resultado = await service.listar({ roleId: RoleEnum.master, page: 3, pageSize: 5000 }, ADMIN_TI);

    expect(consulta.andWhere).toHaveBeenCalledWith('r.id = :roleId', { roleId: 0 });
    expect(consulta.skip).toHaveBeenCalledWith(400);
    expect(consulta.take).toHaveBeenCalledWith(200);
    expect(resultado).toMatchObject({ total: 1, page: 3, pageSize: 200 });
  });

  it('não devolve senha nem dados bancários', () => {
    const linha = paraUsuarioPermissao({ id: 1, fullName: '', firstName: 'Ana', lastName: 'Lima', password: 'x', bankAccount: '123' } as any);
    expect(linha).toEqual({ id: 1, nome: 'Ana Lima', cpfCnpj: null, permitCode: null, email: null, role: null });
  });

  it('só trata como documento o texto numérico', () => {
    expect(pareceDocumento('123.456.789-00')).toBe(true);
    expect(pareceDocumento('maria 2')).toBe(false);
    expect(pareceDocumento('  ')).toBe(false);
  });
});
