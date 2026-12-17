import { CnabHeaderArquivo104DTO } from 'src/cnab/dto/cnab-240/104/cnab-header-arquivo-104.dto';
import { HeaderArquivoDTO } from 'src/cnab/dto/pagamento/header-arquivo.dto';
import { HeaderLoteDTO } from 'src/cnab/dto/pagamento/header-lote.dto';
import { HeaderArquivo } from 'src/cnab/entity/pagamento/header-arquivo.entity';
import { HeaderLote } from 'src/cnab/entity/pagamento/header-lote.entity';
import { Pagador } from 'src/cnab/entity/pagamento/pagador.entity';
import { Cnab104AmbienteCliente } from 'src/cnab/enums/104/cnab-104-ambiente-cliente.enum';
import { Cnab104FinalidadeTed } from 'src/cnab/enums/104/cnab-104-finalidade-ted.enum';
import { Cnab104FormaLancamento } from 'src/cnab/enums/104/cnab-104-forma-lancamento.enum';
import { CnabTipoInscricao } from 'src/cnab/enums/all/cnab-tipo-inscricao.enum';
import { HeaderArquivoTipoArquivo } from 'src/cnab/enums/pagamento/header-arquivo-tipo-arquivo.enum';
import { CnabFile104PgtoDTO } from 'src/cnab/interfaces/cnab-240/104/pagamento/cnab-file-104-pgto.interface';
import { CnabHeaderLote104PgtoDTO } from 'src/cnab/interfaces/cnab-240/104/pagamento/cnab-header-lote-104-pgto.interface';
import { CnabRegistros104Pgto } from 'src/cnab/interfaces/cnab-240/104/pagamento/cnab-registros-104-pgto.interface';
import { Cnab104PgtoTemplates } from 'src/cnab/templates/cnab-240/104/pagamento/cnab-104-pgto-templates.const';
import { stringifyCnab104File } from 'src/cnab/utils/cnab/cnab-104-utils';
import { isCpfOrCnpj } from 'src/utils/cpf-cnpj';

const registros = Cnab104PgtoTemplates.file104.registros;
const BANCO_CAIXA = '104';

export interface DestinoCnabTransferencia {
  pagador: Pagador;
  valorCentavos: number;
  numeroDocumento: number;
}

export interface MontarCnabTransferenciaArgs {
  origem: Pagador;
  destinos: DestinoCnabTransferencia[];
  nsa: number;
  dataGeracao: Date;
  /** Payment date of the cycle, `YYYY-MM-DD`. */
  dataVencimento: string;
  isTeste: boolean;
}

/** Noon UTC keeps the same calendar day in Brasília and in UTC. */
const diaComoData = (dia: string) => new Date(`${dia}T12:00:00.000Z`);

function tipoInscricao(cpfCnpj: string) {
  return isCpfOrCnpj(cpfCnpj) === 'cpf' ? CnabTipoInscricao.CPF : CnabTipoInscricao.CNPJ;
}

function montarRegistros(destino: DestinoCnabTransferencia, indice: number, vencimento: Date): CnabRegistros104Pgto {
  const { pagador, valorCentavos, numeroDocumento } = destino;
  const detalheA = structuredClone(registros.detalheA);
  detalheA.codigoBancoDestino.value = BANCO_CAIXA;
  detalheA.codigoAgenciaDestino.value = pagador.agencia;
  detalheA.contaCorrenteDestino.value = pagador.conta;
  detalheA.dvContaDestino.value = pagador.dvConta;
  detalheA.tipoContaFinalidadeTed.value = Cnab104FinalidadeTed.ContaCorrente;
  detalheA.nomeTerceiro.value = pagador.nomeEmpresa;
  detalheA.numeroDocumentoEmpresa.value = numeroDocumento;
  detalheA.dataVencimento.value = vencimento;
  detalheA.valorLancamento.value = valorCentavos / 100;
  // Return-only field: zero in the remessa, as in the other remessas.
  detalheA.valorRealEfetivado.value = 0;
  detalheA.nsr.value = indice * 2 + 1;

  const detalheB = structuredClone(registros.detalheB);
  detalheB.tipoInscricao.value = tipoInscricao(pagador.cpfCnpj);
  detalheB.numeroInscricao.value = pagador.cpfCnpj;
  detalheB.dataVencimento.value = vencimento;
  detalheB.nsr.value = indice * 2 + 2;

  return { detalheA, detalheB };
}

/**
 * CNAB 240 (Caixa) text that moves money from the Arrecadação account to the Bilhetagem and Rotativo accounts
 * (ARR-24..26): one lot of Caixa current-account credits, one A/B pair per destination. Built in memory only.
 */
export function montarCnabTransferencia(args: MontarCnabTransferenciaArgs): string {
  const { origem, destinos, nsa, dataGeracao, dataVencimento, isTeste } = args;
  if (destinos.length === 0) {
    throw new Error('A transferência precisa de ao menos uma conta de destino.');
  }
  for (const destino of destinos) {
    if (!Number.isInteger(destino.valorCentavos) || destino.valorCentavos <= 0) {
      throw new Error(`Valor inválido para a conta ${destino.pagador.conta}: ${destino.valorCentavos} centavos.`);
    }
  }

  const headerArquivoDTO = new HeaderArquivoDTO({
    _isConf: false,
    codigoBanco: registros.headerArquivo.codigoBanco.value,
    tipoInscricao: registros.headerArquivo.tipoInscricao.value,
    numeroInscricao: String(origem.cpfCnpj),
    codigoConvenio: registros.headerArquivo.codigoConvenioBanco.value,
    parametroTransmissao: registros.headerArquivo.parametroTransmissao.value,
    agencia: origem.agencia,
    dvAgencia: origem.dvAgencia,
    numeroConta: origem.conta,
    dvConta: origem.dvConta,
    nomeEmpresa: origem.nomeEmpresa,
    tipoArquivo: HeaderArquivoTipoArquivo.Remessa,
    dataGeracao,
    horaGeracao: dataGeracao,
    nsa,
    ambienteCliente: isTeste ? Cnab104AmbienteCliente.Teste : Cnab104AmbienteCliente.Producao,
  });
  const headerLoteDTO = HeaderLoteDTO.fromHeaderArquivoDTO(headerArquivoDTO, origem, Cnab104FormaLancamento.CreditoContaCorrente, isTeste);

  const vencimento = diaComoData(dataVencimento);
  const cnab104 = new CnabFile104PgtoDTO({
    headerArquivo: CnabHeaderArquivo104DTO.fromDTO(headerArquivoDTO, isTeste),
    lotes: [
      {
        // Same conversion as RemessaService.gerarListaCnab: no payer address in the lot header.
        headerLote: CnabHeaderLote104PgtoDTO.convert(headerLoteDTO as unknown as HeaderLote, headerArquivoDTO as unknown as HeaderArquivo),
        registros: destinos.map((destino, indice) => montarRegistros(destino, indice, vencimento)),
        trailerLote: structuredClone(registros.trailerLote),
      },
    ],
    trailerArquivo: structuredClone(registros.trailerArquivo),
  });

  const [texto] = stringifyCnab104File(cnab104, true, 'CnabPgtoRem');
  return texto;
}
