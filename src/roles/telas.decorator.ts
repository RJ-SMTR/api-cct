import { SetMetadata } from '@nestjs/common';
import { TelaChave } from 'src/permissao-telas/telas';

export type TelasDaRota = TelaChave[] | ((request: any) => TelaChave[]);

/**
 * Telas que usam a rota. Se o acesso de uma delas for alterado em Permissão de Usuários, o RolesGuard
 * passa a seguir o que foi salvo no lugar do @Roles.
 */
export const Telas = (...telas: TelaChave[]) => SetMetadata('telas', telas);

/** Para rotas em que a tela depende da requisição (ex.: pendentes/:tipo). */
export const TelasPorRequisicao = (resolver: (request: any) => TelaChave[]) => SetMetadata('telas', resolver);
