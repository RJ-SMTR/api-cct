export enum RoleEnum {
  /** Admin de todas as funcionalidades + manutenção */
  'master' = 0,
  /** Admin da func. vanzeiros */
  'admin' = 1,
  /** Usuário da func. vanzeiros */
  'user' = 2,
  /** Usuário da func. financeiro */
  'lancador_financeiro' = 3,
  /** Admin da func. financeiro */
  'aprovador_financeiro' = 4,
  /** Administrador do financeiro */
  'admin_finan' = 5,
  /** Usuário da func. guardadores */
  'agentes' = 6,
  /** TI: acesso total ao sistema, inclusive áreas restritas (dashboard, pagamentos, auditoria) */
  'master_ti' = 7,

}
