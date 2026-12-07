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
  let convites: any;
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
        await Promise.resolve();
        if (id === ADMIN_TI) return { id, role: { id: perfilDoSolicitante } };
        if (id === ALVO) return { id, fullName: 'Maria', cpfCnpj: '12345678900', permitCode: '999', role: PERFIS[1] };
        return null;
      }),
      update: jest.fn(),
      createQueryBuilder: jest.fn(() => consulta),
    };
    perfis = {
      find: jest.fn().mockResolvedValue(PERFIS),
      findOne: jest.fn(({ where: { id } }) => Promise.resolve(PERFIS.find((p) => p.id === id) ?? null)),
    };
    convites = {
      findRecentByUser: jest.fn().mockResolvedValue({ id: 700 }),
      update: jest.fn(),
    };
    service = new PermissaoUsuariosService(usuarios, perfis, convites);
  });

  describe('editarCadastro', () => {
    const cadastro = {
      id: ALVO,
      fullName: 'Maria',
      email: 'maria@x.com',
      phone: '2199',
      cpfCnpj: '12345678900',
      permitCode: '999',
      bloqueado: false,
      status: { id: 1 },
      bankCode: 104,
      bankAgency: '0001',
      bankAccount: '123',
      bankAccountDigit: '1',
      bankAccountType: 'corrente',
      role: PERFIS[1],
    };

    beforeEach(() => {
      usuarios.findOne = jest.fn(async ({ where }) => {
        await Promise.resolve();
        if (where.id === ADMIN_TI) return { id: ADMIN_TI, role: { id: perfilDoSolicitante } };
        if (where.id === ALVO) return cadastro;
        return null; // ninguém mais tem o mesmo e-mail/CPF/código
      });
    });

    it('grava só o que mudou', async () => {
      await service.editarCadastro(ALVO, { nome: 'Maria Souza', phone: '2199' }, ADMIN_TI);
      expect(usuarios.update).toHaveBeenCalledWith({ id: ALVO }, { fullName: 'Maria Souza' });
    });

    it('não grava nada quando nada mudou', async () => {
      await service.editarCadastro(ALVO, { nome: 'Maria', bloqueado: false, ativo: true }, ADMIN_TI);
      expect(usuarios.update).not.toHaveBeenCalled();
    });

    it('troca ativo e bloqueado', async () => {
      await service.editarCadastro(ALVO, { ativo: false, bloqueado: true }, ADMIN_TI);
      expect(usuarios.update).toHaveBeenCalledWith({ id: ALVO }, { bloqueado: true, status: { id: 2 } });
    });

    it('guarda o banco anterior e a data quando os dados bancários mudam', async () => {
      await service.editarCadastro(ALVO, { bankCode: 341, bankAccount: '999' }, ADMIN_TI);
      const [, dados] = usuarios.update.mock.calls[0];
      expect(dados).toMatchObject({ bankCode: 341, bankAccount: '999', previousBankCode: 104 });
      expect(dados.bankDataUpdatedAt).toBeInstanceOf(Date);
    });

    it('não mexe na data do banco quando só o tipo da conta muda', async () => {
      await service.editarCadastro(ALVO, { bankAccountType: 'poupanca' }, ADMIN_TI);
      expect(usuarios.update).toHaveBeenCalledWith({ id: ALVO }, { bankAccountType: 'poupanca' });
    });

    it('acompanha o convite quando o e-mail muda', async () => {
      await service.editarCadastro(ALVO, { email: 'nova@x.com' }, ADMIN_TI);
      expect(usuarios.update).toHaveBeenCalledWith({ id: ALVO }, { email: 'nova@x.com' });
      expect(convites.update).toHaveBeenCalledWith(700, { email: 'nova@x.com' }, 'editarCadastro()');
    });

    it('recusa e-mail, CPF ou código que já são de outro usuário', async () => {
      usuarios.findOne = jest.fn(async ({ where }) => {
        await Promise.resolve();
        if (where.id === ADMIN_TI) return { id: ADMIN_TI, role: { id: perfilDoSolicitante } };
        if (where.id === ALVO) return cadastro;
        return { id: 55 };
      });
      for (const dto of [{ email: 'outra@x.com' }, { cpfCnpj: '98765432100' }, { permitCode: '1' }]) {
        await expect(service.editarCadastro(ALVO, dto, ADMIN_TI)).rejects.toMatchObject({ status: HttpStatus.UNPROCESSABLE_ENTITY });
      }
      expect(usuarios.update).not.toHaveBeenCalled();
    });

    it('ninguém desativa nem bloqueia a si mesmo', async () => {
      for (const dto of [{ ativo: false }, { bloqueado: true }]) {
        await expect(service.editarCadastro(ADMIN_TI, dto, ADMIN_TI)).rejects.toMatchObject({ status: HttpStatus.UNPROCESSABLE_ENTITY });
      }
      expect(usuarios.update).not.toHaveBeenCalled();
    });

    it('recusa quem não é Admin Master TI e usuário inexistente', async () => {
      await expect(service.editarCadastro(777, { nome: 'X' }, ADMIN_TI)).rejects.toMatchObject({ status: HttpStatus.NOT_FOUND });
      perfilDoSolicitante = RoleEnum.admin;
      await expect(service.editarCadastro(ALVO, { nome: 'X' }, ADMIN_TI)).rejects.toMatchObject({ status: HttpStatus.FORBIDDEN });
      await expect(service.obterCadastro(ALVO, ADMIN_TI)).rejects.toMatchObject({ status: HttpStatus.FORBIDDEN });
      expect(usuarios.update).not.toHaveBeenCalled();
    });

    it('devolve o cadastro sem senha nem hash', async () => {
      const resultado = await service.obterCadastro(ALVO, ADMIN_TI);
      expect(resultado).toMatchObject({ id: ALVO, nome: 'Maria', ativo: true, bloqueado: false, bankCode: 104, phone: '2199' });
      expect(resultado).not.toHaveProperty('password');
      expect(resultado).not.toHaveProperty('hash');
    });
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
