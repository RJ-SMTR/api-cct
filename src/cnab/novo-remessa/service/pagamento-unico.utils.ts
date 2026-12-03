import { StatusRemessaEnum } from 'src/cnab/enums/novo-remessa/status-remessa.enum';

/** Linha de `ordem_pagamento_unico` com o que é preciso para decidir se ela pode ser paga. */
export interface IPagamentoUnicoLinha {
  id: number;
  operadora: string;
  cpfCnpj: string | null;
  idOperadora: string | null;
  consorcio: string | null;
  dataOrdem: string;
  valor: number;
  agrupadoId: number | null;
  /** Preenchido quando o agrupado já foi repago por um agrupamento novo. */
  agrupadoPaiId: number | null;
  /** 'YYYY-MM-DD' do agrupado. */
  dataPagamento: string | null;
  status: number | null;
  motivo: string | null;
  temDetalhe: boolean;
  /** Usuários com o CPF/CNPJ da linha (é por ele que a procedure acha o favorecido). */
  cadastros: number;
  bloqueado: boolean;
  semDadosBancarios: boolean;
  usuarioCpfId: number | null;
  /** Usuário do código de permissão (é por ele que o preparo da remessa acha o favorecido). */
  usuarioCodigoId: number | null;
  /** Há outra linha do mesmo código, data e consórcio que não está rejeitada. */
  temIrmaAtiva: boolean;
}

export type SituacaoPagamentoUnico = 'naoAgrupado' | 'agrupado' | 'rejeitado' | 'emAndamento' | 'pago';

export interface IPagamentoUnicoItem {
  id: number;
  operadora: string;
  consorcio: string | null;
  dataOrdem: string;
  valor: number;
  situacao: SituacaoPagamentoUnico;
  motivo: string | null;
  /** Motivo pelo qual a linha fica de fora do pagamento. */
  impedimento: string | null;
  /** Problema de cadastro que impede preparar o período enquanto não for corrigido. */
  bloqueio: string | null;
  /** Entra no preparo sem precisar ser escolhida. */
  entraNoPreparo: boolean;
  /** Rejeitada que pode ser escolhida para uma nova tentativa. */
  podeRepagar: boolean;
}

function situacaoDe(linha: IPagamentoUnicoLinha): SituacaoPagamentoUnico {
  if (linha.agrupadoId === null) return 'naoAgrupado';
  if (linha.status === StatusRemessaEnum.Efetivado || linha.status === StatusRemessaEnum.PendenciaPaga) return 'pago';
  if (linha.status === StatusRemessaEnum.NaoEfetivado) return 'rejeitado';
  if (linha.status === StatusRemessaEnum.Criado) return 'agrupado';
  return 'emAndamento';
}

/** Os mesmos casos em que `p_agrupar_ordem_pagamento_unico` ignora a linha. */
function impedimentoDoCadastro(linha: IPagamentoUnicoLinha): string | null {
  if (!(linha.valor > 0)) return 'Valor zerado';
  if (!linha.idOperadora) return 'Sem código de operadora';
  if (linha.cadastros === 0) return 'Nenhum usuário com este CPF/CNPJ';
  if (linha.bloqueado) return 'Usuário bloqueado';
  if (linha.semDadosBancarios) return 'Dados bancários incompletos';
  return null;
}

/** Casos em que a procedure agruparia, mas o preparo poderia pagar com o cadastro errado. */
function bloqueioDoCadastro(linha: IPagamentoUnicoLinha): string | null {
  if (linha.cadastros > 1) return 'Mais de um usuário com este CPF/CNPJ';
  if (linha.cadastros === 1 && linha.usuarioCodigoId !== linha.usuarioCpfId) {
    return 'O código de permissão não pertence ao usuário deste CPF/CNPJ';
  }
  return null;
}

export function classificarPagamentoUnico(linha: IPagamentoUnicoLinha): IPagamentoUnicoItem {
  const situacao = situacaoDe(linha);
  const avaliar = situacao === 'naoAgrupado' || situacao === 'rejeitado';
  let impedimento = avaliar ? impedimentoDoCadastro(linha) : null;
  if (situacao === 'rejeitado' && linha.agrupadoPaiId !== null) impedimento = 'Já tem uma nova tentativa';
  else if (situacao === 'rejeitado' && linha.temIrmaAtiva) impedimento = 'Existe outra linha igual não rejeitada';
  if (situacao === 'emAndamento') impedimento = 'Já preparada ou enviada: aguarde o retorno do banco';

  const bloqueio = !impedimento && (avaliar || situacao === 'agrupado') ? bloqueioDoCadastro(linha) : null;

  return {
    id: linha.id,
    operadora: linha.operadora,
    consorcio: linha.consorcio,
    dataOrdem: linha.dataOrdem,
    valor: linha.valor,
    situacao,
    motivo: linha.motivo,
    impedimento,
    bloqueio,
    entraNoPreparo: situacao === 'agrupado' || (situacao === 'naoAgrupado' && !impedimento),
    podeRepagar: situacao === 'rejeitado' && !impedimento && !bloqueio,
  };
}

const chaveDaOrdem = (l: IPagamentoUnicoLinha) => `${l.idOperadora}|${l.dataOrdem}|${l.consorcio}`;

/**
 * Decide se o período pode ser preparado. Devolve a mensagem do primeiro problema ou `null`.
 * `linhas` precisa ter todas as linhas do período, inclusive as pagas.
 */
export function validarPreparoPagamentoUnico(linhas: IPagamentoUnicoLinha[], rejeitadosIds: number[], hoje: string): string | null {
  const itens = new Map(linhas.map((l) => [l.id, classificarPagamentoUnico(l)]));
  const escolhidas = linhas.filter((l) => rejeitadosIds.includes(l.id));

  const invalidos = rejeitadosIds.filter((id) => !itens.get(id)?.podeRepagar);
  if (invalidos.length) return `Linha(s) que não podem ser pagas de novo: ${invalidos.join(', ')}.`;
  if (new Set(escolhidas.map(chaveDaOrdem)).size !== escolhidas.length) {
    return 'Foram escolhidas linhas rejeitadas repetidas (mesmo favorecido, data e consórcio). Escolha apenas uma.';
  }

  const incluidas = linhas.filter((l) => itens.get(l.id)!.entraNoPreparo || rejeitadosIds.includes(l.id));
  if (incluidas.length === 0) return 'Não há pagamento único para preparar neste período.';

  const bloqueadas = incluidas.filter((l) => itens.get(l.id)!.bloqueio);
  if (bloqueadas.length) {
    return `Corrija o cadastro antes de preparar: ${bloqueadas.map((l) => `${l.operadora} (${itens.get(l.id)!.bloqueio})`).join('; ')}.`;
  }

  // A procedure reaproveita um agrupado do mesmo CPF com a data de hoje; se ele já andou, a linha nova nunca seria paga.
  const aAgrupar = incluidas.filter((l) => itens.get(l.id)!.situacao !== 'agrupado');
  const conflito = aAgrupar.find((nova) =>
    linhas.some((l) => l.cpfCnpj === nova.cpfCnpj && l.agrupadoId !== null && l.dataPagamento === hoje && l.status !== StatusRemessaEnum.Criado),
  );
  if (conflito) return `${conflito.operadora} já tem um agrupamento de hoje que foi preparado ou enviado. Prepare em outro dia.`;

  return null;
}
