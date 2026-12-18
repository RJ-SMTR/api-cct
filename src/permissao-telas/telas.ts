import { RoleEnum } from 'src/roles/roles.enum';

/** Telas cujo acesso pode ser alterado em Permissão de Usuários. As mesmas chaves são usadas no app. */
export const TELAS_EDITAVEIS = [
  'dashboard-pagamentos',
  'permissionarios',
  'upload',
  'guardadores',
  'ordem-pagamento-permissionario',
  'ordem-pagamento-guardador',
  'extrato-contas',
  'relatorios',
  'pagamentos-consorcios',
  'pagamentos-modais',
  'pagamentos-guardadores',
  'pagamentos-configuracoes',
  'feriados',
  'pagamentos-descontos',
  'pagamentos-transferencia-arrecadacao',
  'pagamentos-indevidos',
  'pendentes-permissionarios',
  'pendentes-guardadores',
  'pendente-unico',
] as const;

export type TelaChave = (typeof TELAS_EDITAVEIS)[number];

/**
 * Perfis que podem ser incluídos ou retirados de uma tela. Ficam de fora o Admin Master TI (acessa tudo),
 * o User (permissionário) e o Agente (guardador): para eles vale sempre a regra fixa do código.
 */
export const PERFIS_EDITAVEIS: number[] = [
  RoleEnum.master,
  RoleEnum.admin,
  RoleEnum.lancador_financeiro,
  RoleEnum.aprovador_financeiro,
  RoleEnum.admin_finan,
];
