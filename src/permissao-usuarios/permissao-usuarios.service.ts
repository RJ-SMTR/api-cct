import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Role } from 'src/roles/entities/role.entity';
import { RoleEnum } from 'src/roles/roles.enum';
import { User } from 'src/users/entities/user.entity';
import { CustomLogger } from 'src/utils/custom-logger';
import { Brackets, Repository } from 'typeorm';

export interface FiltroPermissaoUsuarios {
  busca?: string;
  roleId?: number;
  page?: number;
  pageSize?: number;
}

export interface UsuarioPermissao {
  id: number;
  nome: string | null;
  cpfCnpj: string | null;
  permitCode: string | null;
  email: string | null;
  role: { id: number; name: string } | null;
}

const LINHAS_PADRAO = 50;
const MAX_LINHAS = 200;

const inteiroPositivo = (valor: unknown, padrao: number): number => Math.max(1, Math.floor(Number(valor)) || padrao);

/** Busca que parece CPF/CNPJ: só dígitos e a pontuação do documento. */
export const pareceDocumento = (termo: string): boolean => /\d/.test(termo) && /^[\d.\-/\s]+$/.test(termo);

export function paraUsuarioPermissao(u: User): UsuarioPermissao {
  const nomeComposto = [u.firstName, u.lastName].filter(Boolean).join(' ').trim();
  return {
    id: u.id,
    nome: u.fullName?.trim() || nomeComposto || null,
    cpfCnpj: u.cpfCnpj || null,
    permitCode: u.permitCode || null,
    email: u.email || null,
    role: u.role ? { id: u.role.id, name: u.role.name as string } : null,
  };
}

@Injectable()
export class PermissaoUsuariosService {
  private logger = new CustomLogger(PermissaoUsuariosService.name, { timestamp: true });

  constructor(
    @InjectRepository(User) private readonly usuarios: Repository<User>,
    @InjectRepository(Role) private readonly perfis: Repository<Role>,
  ) {}

  /**
   * O perfil do token é o do momento do login. Para mexer em permissões vale o perfil gravado agora,
   * para que quem perdeu o acesso não continue alterando até o token expirar.
   */
  private async exigirAdminMasterTi(solicitanteId: number): Promise<void> {
    const solicitante = await this.usuarios.findOne({ where: { id: solicitanteId } });
    if (solicitante?.role?.id !== RoleEnum.master_ti) {
      throw new HttpException({ error: 'Acesso restrito ao Admin Master TI.' }, HttpStatus.FORBIDDEN);
    }
  }

  async listarPerfis(solicitanteId: number) {
    await this.exigirAdminMasterTi(solicitanteId);
    const perfis = await this.perfis.find({ order: { id: 'ASC' } });
    return perfis.map((p) => ({ id: p.id, name: p.name }));
  }

  async listar(filtro: FiltroPermissaoUsuarios, solicitanteId: number) {
    await this.exigirAdminMasterTi(solicitanteId);
    const page = inteiroPositivo(filtro.page, 1);
    const pageSize = Math.min(MAX_LINHAS, inteiroPositivo(filtro.pageSize, LINHAS_PADRAO));

    const query = this.usuarios
      .createQueryBuilder('u')
      .leftJoin('u.role', 'r')
      .select(['u.id', 'u.fullName', 'u.firstName', 'u.lastName', 'u.cpfCnpj', 'u.permitCode', 'u.email', 'r.id', 'r.name']);

    if (filtro.roleId !== undefined && Number.isInteger(filtro.roleId)) {
      query.andWhere('r.id = :roleId', { roleId: filtro.roleId });
    }

    const termo = filtro.busca?.trim();
    if (termo) {
      query.andWhere(
        new Brackets((qb) => {
          qb.where(`unaccent(coalesce(u."fullName", concat_ws(' ', u."firstName", u."lastName"))) ILIKE unaccent(:termo)`)
            .orWhere('u."permitCode" ILIKE :termo')
            .orWhere('u."email" ILIKE :termo');
          if (pareceDocumento(termo)) {
            // CPF/CNPJ é comparado só pelos dígitos: funciona com ou sem pontuação.
            qb.orWhere(`regexp_replace(coalesce(u."cpfCnpj", ''), '[^0-9]', '', 'g') LIKE :digitos`);
          }
        }),
      );
      query.setParameters({ termo: `%${termo}%`, digitos: `%${termo.replace(/\D/g, '')}%` });
    }

    const [linhas, total] = await query
      .orderBy('u.fullName', 'ASC')
      .addOrderBy('u.id', 'ASC')
      .skip((page - 1) * pageSize)
      .take(pageSize)
      .getManyAndCount();

    return { itens: linhas.map(paraUsuarioPermissao), total, page, pageSize };
  }

  /** Troca o perfil (role) de um usuário. Ninguém altera o próprio, para não perder o acesso sem querer. */
  async alterarPerfil(usuarioId: number, roleId: number, solicitanteId: number): Promise<UsuarioPermissao> {
    await this.exigirAdminMasterTi(solicitanteId);
    if (usuarioId === solicitanteId) {
      throw new HttpException({ error: 'Você não pode alterar a própria permissão.' }, HttpStatus.UNPROCESSABLE_ENTITY);
    }
    const perfil = await this.perfis.findOne({ where: { id: roleId } });
    if (!perfil) {
      throw new HttpException({ error: 'Permissão inexistente.' }, HttpStatus.UNPROCESSABLE_ENTITY);
    }
    const usuario = await this.usuarios.findOne({ where: { id: usuarioId } });
    if (!usuario) {
      throw new HttpException({ error: 'Usuário não encontrado.' }, HttpStatus.NOT_FOUND);
    }

    const anterior = usuario.role?.id;
    if (anterior !== perfil.id) {
      // update() grava só o perfil; save() tocaria nas relações e nos hooks de senha.
      await this.usuarios.update({ id: usuarioId }, { role: { id: perfil.id } });
      this.logger.log(
        `Permissão do usuário ${usuarioId} alterada de ${anterior ?? 'nenhuma'} para ${perfil.id} pelo usuário ${solicitanteId}`,
        'alterarPerfil()',
      );
    }
    return paraUsuarioPermissao(Object.assign(usuario, { role: perfil }));
  }
}
