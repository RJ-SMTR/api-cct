import 'reflect-metadata';
import { Reflector } from '@nestjs/core';
import { RoleEnum } from 'src/roles/roles.enum';
import { RolesGuard } from 'src/roles/roles.guard';
import { Roles } from 'src/roles/roles.decorator';
import { Telas, TelasPorRequisicao } from 'src/roles/telas.decorator';
import { PermissaoTelaService } from './permissao-tela.service';

@Roles(RoleEnum.master, RoleEnum.admin)
@Telas('pagamentos-consorcios')
class Consorcios {
  preparar() {
    return null;
  }

  @Telas('pagamentos-consorcios', 'dashboard-pagamentos')
  compartilhada() {
    return null;
  }
}

@Roles(RoleEnum.master, RoleEnum.admin, RoleEnum.agentes)
@Telas('guardadores')
class Guardadores {
  extrato() {
    return null;
  }
}

@Roles(RoleEnum.master)
@TelasPorRequisicao((req) => (req.params.tipo === 'guardadores' ? ['pendentes-guardadores'] : ['pendentes-permissionarios']))
class Pendentes {
  consulta() {
    return null;
  }
}

const contexto = (classe: any, metodo: string, roleId: number, params: Record<string, string> = {}) =>
  ({
    getClass: () => classe,
    getHandler: () => classe.prototype[metodo],
    switchToHttp: () => ({ getRequest: () => ({ user: { role: { id: roleId } }, params }) }),
  }) as any;

const guardCom = (personalizadas: [string, number[]][]) =>
  new RolesGuard(new Reflector(), { personalizadas: jest.fn().mockResolvedValue(new Map(personalizadas)) } as any);

describe('RolesGuard com acessos por tela', () => {
  it('sem alteração salva segue o @Roles', async () => {
    const guard = guardCom([]);
    expect(await guard.canActivate(contexto(Consorcios, 'preparar', RoleEnum.admin))).toBe(true);
    expect(await guard.canActivate(contexto(Consorcios, 'preparar', RoleEnum.lancador_financeiro))).toBe(false);
  });

  it('com a tela alterada, inclui e exclui perfis na API', async () => {
    const guard = guardCom([['pagamentos-consorcios', [RoleEnum.lancador_financeiro]]]);
    expect(await guard.canActivate(contexto(Consorcios, 'preparar', RoleEnum.lancador_financeiro))).toBe(true);
    expect(await guard.canActivate(contexto(Consorcios, 'preparar', RoleEnum.admin))).toBe(false);
    expect(await guard.canActivate(contexto(Consorcios, 'preparar', RoleEnum.master_ti))).toBe(true);
  });

  it('lista vazia deixa a tela só com a TI', async () => {
    const guard = guardCom([['pagamentos-consorcios', []]]);
    expect(await guard.canActivate(contexto(Consorcios, 'preparar', RoleEnum.master))).toBe(false);
  });

  it('rota usada por duas telas abre se uma delas liberar', async () => {
    const guard = guardCom([['pagamentos-consorcios', []]]);
    expect(await guard.canActivate(contexto(Consorcios, 'compartilhada', RoleEnum.admin))).toBe(true);
  });

  it('permissionário e guardador seguem a regra fixa, mesmo que a tabela diga outra coisa', async () => {
    const guard = guardCom([
      ['guardadores', [RoleEnum.user]],
      ['pagamentos-consorcios', [RoleEnum.user, RoleEnum.agentes]],
    ]);
    expect(await guard.canActivate(contexto(Guardadores, 'extrato', RoleEnum.agentes))).toBe(true);
    expect(await guard.canActivate(contexto(Consorcios, 'preparar', RoleEnum.user))).toBe(false);
    expect(await guard.canActivate(contexto(Consorcios, 'preparar', RoleEnum.agentes))).toBe(false);
  });

  it('escolhe a tela pela requisição', async () => {
    const guard = guardCom([['pendentes-guardadores', [RoleEnum.admin]]]);
    expect(await guard.canActivate(contexto(Pendentes, 'consulta', RoleEnum.admin, { tipo: 'guardadores' }))).toBe(true);
    expect(await guard.canActivate(contexto(Pendentes, 'consulta', RoleEnum.admin, { tipo: 'permissionarios' }))).toBe(false);
  });
});

describe('PermissaoTelaService', () => {
  // O logger do sistema formata a hora com este deslocamento, definido só na subida da API.
  beforeAll(() => {
    global.__localTzOffset = 0;
  });

  const servico = (query: jest.Mock) => new PermissaoTelaService({ query } as any);
  const respostas = (roleId: number) =>
    jest.fn((sql: string) => {
      if (sql.includes('FROM public."user"')) return Promise.resolve([{ roleId }]);
      if (sql.includes('FROM public.role')) return Promise.resolve([{ id: 0, name: 'Admin Master' }]);
      if (sql.includes('DISTINCT ON')) return Promise.resolve([{ tela: 'upload', perfis: [1] }, { tela: 'relatorios', perfis: null }]);
      return Promise.resolve([]);
    });

  it('ignora as telas que voltaram ao padrão', async () => {
    const dados = await servico(respostas(RoleEnum.master_ti)).consultar();
    expect(dados.personalizadas).toEqual({ upload: [1] });
  });

  it('grava sem repetir perfis', async () => {
    const query = respostas(RoleEnum.master_ti);
    await servico(query).salvar('upload', [3, 0, 3], 10);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO public.permissao_tela'), ['upload', [0, 3], 10]);
  });

  it.each([
    ['quem não é mais da TI', RoleEnum.master, 'upload', [1]],
    ['perfil de permissionário', RoleEnum.master_ti, 'upload', [RoleEnum.user]],
    ['perfil de guardador', RoleEnum.master_ti, 'upload', [RoleEnum.agentes]],
    ['tela fixa', RoleEnum.master_ti, 'permissao-usuarios', [1]],
  ])('recusa %s', async (_caso, roleId, tela, perfis) => {
    const query = respostas(roleId);
    await expect(servico(query).salvar(tela, perfis, 10)).rejects.toThrow();
    expect(query).not.toHaveBeenCalledWith(expect.stringContaining('INSERT'), expect.anything());
  });

  it('sem a tabela (migration pendente) segue o padrão; outro erro na primeira leitura não libera nada', async () => {
    const semTabela = servico(jest.fn().mockRejectedValue({ code: '42P01' }));
    expect(await semTabela.personalizadas()).toEqual(new Map());
    const comErro = servico(jest.fn().mockRejectedValue(new Error('conexão recusada')));
    await expect(comErro.personalizadas()).rejects.toThrow('conexão recusada');
  });
});
