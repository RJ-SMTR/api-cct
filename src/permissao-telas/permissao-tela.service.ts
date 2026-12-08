import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { RoleEnum } from 'src/roles/roles.enum';
import { CustomLogger } from 'src/utils/custom-logger';
import { DataSource } from 'typeorm';
import { PERFIS_EDITAVEIS, TELAS_EDITAVEIS } from './telas';

/** Tempo em que a API reaproveita as permissões lidas (outra instância pode ter salvo uma mudança). */
const VALIDADE_MS = 15_000;
const TABELA_INEXISTENTE = '42P01';

export interface PermissoesDeTelas {
  /** Só as telas alteradas; as demais seguem o padrão do sistema. */
  personalizadas: Record<string, number[]>;
  perfis: { id: number; name: string }[];
}

@Injectable()
export class PermissaoTelaService {
  private logger = new CustomLogger(PermissaoTelaService.name, { timestamp: true });
  private cache: { lidoEm: number; telas: Map<string, number[]> } | null = null;

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /** Vale a linha mais nova de cada tela; `perfis` nulo significa que a tela voltou ao padrão. */
  async personalizadas(): Promise<Map<string, number[]>> {
    if (this.cache && Date.now() - this.cache.lidoEm < VALIDADE_MS) {
      return this.cache.telas;
    }
    try {
      const linhas: { tela: string; perfis: number[] | null }[] = await this.dataSource.query(
        `SELECT DISTINCT ON (tela) tela, perfis FROM public.permissao_tela ORDER BY tela, id DESC`,
      );
      const telas = new Map(linhas.flatMap((l): [string, number[]][] => (l.perfis ? [[l.tela, l.perfis.map(Number)]] : [])));
      this.cache = { lidoEm: Date.now(), telas };
      return telas;
    } catch (error) {
      if (error?.code === TABELA_INEXISTENTE || error?.driverError?.code === TABELA_INEXISTENTE) {
        return new Map();
      }
      // Sem a leitura nova vale a anterior; sem nenhuma, a requisição falha em vez de liberar pelo padrão.
      if (this.cache) {
        this.logger.warn(`Falha ao reler as permissões de telas: ${error?.message}`);
        return this.cache.telas;
      }
      throw error;
    }
  }

  async consultar(): Promise<PermissoesDeTelas> {
    const [telas, perfis] = await Promise.all([
      this.personalizadas(),
      this.dataSource.query(`SELECT id, name FROM public.role ORDER BY id`),
    ]);
    return {
      personalizadas: Object.fromEntries(telas),
      perfis: perfis.map((p: { id: number; name: string }) => ({ id: Number(p.id), name: p.name })),
    };
  }

  async salvar(tela: string, perfis: number[], solicitanteId: number): Promise<PermissoesDeTelas> {
    const escolhidos = [...new Set(perfis)].sort((a, b) => a - b);
    if (escolhidos.some((id) => !PERFIS_EDITAVEIS.includes(id))) {
      throw new HttpException({ error: 'Há um perfil que não pode ser incluído em telas.' }, HttpStatus.UNPROCESSABLE_ENTITY);
    }
    return this.gravar(tela, escolhidos, solicitanteId);
  }

  async restaurarPadrao(tela: string, solicitanteId: number): Promise<PermissoesDeTelas> {
    return this.gravar(tela, null, solicitanteId);
  }

  /** Só inserção: a tabela guarda quem alterou o quê e quando. */
  private async gravar(tela: string, perfis: number[] | null, solicitanteId: number): Promise<PermissoesDeTelas> {
    // O perfil do token é o do login; para alterar permissões vale o gravado agora.
    const [solicitante] = await this.dataSource.query(`SELECT "roleId" FROM public."user" WHERE id = $1 AND "deletedAt" IS NULL`, [solicitanteId]);
    if (Number(solicitante?.roleId) !== RoleEnum.master_ti) {
      throw new HttpException({ error: 'Acesso restrito ao Admin Master TI.' }, HttpStatus.FORBIDDEN);
    }
    if (!(TELAS_EDITAVEIS as readonly string[]).includes(tela)) {
      throw new HttpException({ error: 'Esta tela não permite alterar o acesso.' }, HttpStatus.NOT_FOUND);
    }
    await this.dataSource.query(`INSERT INTO public.permissao_tela (tela, perfis, alterado_por) VALUES ($1, $2, $3)`, [tela, perfis, solicitanteId]);
    this.cache = null;
    this.logger.log(`Tela ${tela}: perfis ${perfis === null ? 'padrão' : `[${perfis.join(', ')}]`} (usuário ${solicitanteId})`);
    return this.consultar();
  }
}
