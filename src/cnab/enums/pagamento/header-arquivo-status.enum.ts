export enum HeaderArquivoStatus {
  _0_desconhecido = '',
  _1_criado = 'criado',
  _2_remessaGerado = 'remessaGerado',
  _3_remessaEnviado = 'remessaEnviado',
}

export enum HeaderName{
  CONSORCIO = 'CONSORCIO',
  MODAL = 'MODAL',
  GUARDADOR = 'GUARDADOR',
  VLT = 'VLT',
  GRATUIDADE = 'GRATUIDADE',
  /** Arquivo próprio das pendências de gratuidade: nunca se mistura com a gratuidade normal. */
  GRATUIDADE_PENDENTE = 'GRATUIDADE_PENDENTE',
}
