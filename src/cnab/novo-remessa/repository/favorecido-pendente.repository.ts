import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { RoleEnum } from 'src/roles/roles.enum';
import type { TipoPendente } from './pagamento-pendente.repository';

export interface IFavorecidoPendente {
  id: number;
  nome: string;
  cpfCnpj: string | null;
  permitCode: string | null;
}

const PERFIS: Record<TipoPendente, { role: RoleEnum; nome: string }> = {
  permissionarios: { role: RoleEnum.user, nome: 'permissionário' },
  guardadores: { role: RoleEnum.agentes, nome: 'guardador' },
};

/** Escolha do permissionário ou do guardador no preparo individual de pendências. */
@Injectable()
export class FavorecidoPendenteRepository {
  constructor(private readonly dataSource: DataSource) {}

  /** Até 20 pessoas do tipo, por nome, CPF/CNPJ ou código (mínimo de 3 caracteres). */
  async buscar(busca: string, tipo: TipoPendente = 'permissionarios'): Promise<IFavorecidoPendente[]> {
    const termo = String(busca ?? '').trim();
    if (termo.length < 3) {
      return [];
    }
    const contem = `%${termo.replace(/[\\%_]/g, '\\$&')}%`;
    return this.dataSource.query(
      `SELECT u.id, u."fullName" AS nome, u."cpfCnpj", u."permitCode"
         FROM "user" u
        WHERE u."roleId" = $1 AND (u."fullName" ILIKE $2 OR u."cpfCnpj" LIKE $2 OR u."permitCode" LIKE $2)
        ORDER BY u."fullName", u.id
        LIMIT 20`,
      [PERFIS[tipo].role, contem],
    );
  }

  /** Recusa com o motivo quem o agrupamento deixaria de fora sem avisar. */
  async exigirApto(userId: number, tipo: TipoPendente = 'permissionarios'): Promise<void> {
    const perfil = PERFIS[tipo];
    const pessoa = perfil.nome;
    const [u] = await this.dataSource.query(
      `SELECT COALESCE(u.bloqueado, FALSE) AS bloqueado,
              (u."bankCode" IS NOT NULL AND COALESCE(u."bankAgency", '') <> '' AND COALESCE(u."bankAccount", '') <> ''
               AND COALESCE(u."bankAccountDigit", '') <> '') AS "temConta"
         FROM "user" u
        WHERE u.id = $1 AND u."roleId" = $2`,
      [userId, perfil.role],
    );
    const motivo = !u
      ? `${pessoa.charAt(0).toUpperCase()}${pessoa.slice(1)} não encontrado.`
      : u.bloqueado
      ? `Este ${pessoa} está bloqueado.`
      : !u.temConta
      ? `Este ${pessoa} está com os dados bancários incompletos.`
      : null;
    if (motivo) {
      throw new HttpException({ error: motivo }, HttpStatus.UNPROCESSABLE_ENTITY);
    }
  }

  /** Há arquivo preparado e ainda não enviado com este nome? Os pagamentos novos entrariam nele. */
  async temRemessaAberta(status: string, remessaName: string): Promise<boolean> {
    const [linha] = await this.dataSource.query(`SELECT EXISTS (SELECT 1 FROM header_arquivo WHERE status = $1 AND "remessaName" = $2) AS aberta`, [
      status,
      remessaName,
    ]);
    return linha?.aberta === true;
  }
}
