import { Injectable } from '@nestjs/common';
import { CnabRegistros104Pgto } from 'src/cnab/interfaces/cnab-240/104/pagamento/cnab-registros-104-pgto.interface';
import { CustomLogger } from 'src/utils/custom-logger';
import { PAGADOR_ID_POR_CONTA } from '../novo-remessa/service/dashboard-pagamentos.utils';
import { TransferenciaArrecadacaoRepository } from './transferencia-arrecadacao.repository';
import { isContaPlaceholder } from './transferencia-arrecadacao.utils';

const SUCESSO = ['00', 'BD'];
/** Accounts are compared without leading zeros, as the return writes them padded. */
const normalizar = (conta: unknown) => String(conta ?? '').trim().replace(/^0+/, '');
const VALIDADE_CONTAS_MS = 5 * 60 * 1000;

interface ContasTransferencia {
  arrecadacao: string | null;
  destinos: Set<string>;
}

/** Bank return of the Arrecadação transfers (ARR-34..36). */
@Injectable()
export class TransferenciaRetornoService {
  private readonly logger = new CustomLogger(TransferenciaRetornoService.name, { timestamp: true });
  private contas: { valor: Promise<ContasTransferencia>; em: number } | null = null;

  constructor(private readonly repository: TransferenciaArrecadacaoRepository) {}

  /**
   * Handles a return line when it belongs to a transfer and returns true, so it never reaches the payee matching (ARR-36).
   * A line is a transfer when its lot is the Arrecadação account or its destination is the Bilhetagem or Rotativo
   * account: the bank may return rejections in a lot of another account, and no payee is paid into those accounts.
   */
  async tratarRegistro(contaLote: string, registro: CnabRegistros104Pgto, ocorrenciaLote: string): Promise<boolean> {
    const contas = await this.contasTransferencia();
    const doLote = contas.arrecadacao !== null && normalizar(contaLote) === contas.arrecadacao;
    const paraDestino = contas.destinos.has(normalizar(registro.detalheA.contaCorrenteDestino?.value));
    if (!doLote && !paraDestino) return false;

    const numeroDocumento = Number(String(registro.detalheA.numeroDocumentoEmpresa?.value ?? '').trim());
    const ocorrencia = String(registro.detalheA.ocorrencias?.value ?? '').trim();
    const ocorrenciaDoLote = String(ocorrenciaLote ?? '').trim();
    const transferencia = Number.isInteger(numeroDocumento) && numeroDocumento > 0 ? await this.repository.acharParaRetorno(numeroDocumento) : null;
    if (!transferencia) {
      this.logger.warn(`Retorno de transferência Arrecadação sem correspondência: documento ${numeroDocumento}, ocorrência '${ocorrencia}'.`);
      return true;
    }

    const loteOk = SUCESSO.includes(ocorrenciaDoLote);
    const efetivado = loteOk && SUCESSO.includes(ocorrencia);
    const situacao = efetivado ? 'efetivado' : 'rejeitado';
    if (transferencia.situacao !== 'enviado') {
      this.logger.warn(`Transferência ${transferencia.id} estava ${transferencia.situacao} e recebeu retorno '${ocorrencia}': o envio tinha ficado incerto.`);
    }
    await this.repository.registrarRetorno(transferencia.id, situacao, loteOk ? ocorrencia : ocorrenciaDoLote);
    this.logger.log(`Transferência ${transferencia.id} (${transferencia.conta}) ${situacao} no retorno: '${loteOk ? ocorrencia : ocorrenciaDoLote}'.`);
    return true;
  }

  private contasTransferencia(): Promise<ContasTransferencia> {
    if (this.contas && Date.now() - this.contas.em < VALIDADE_CONTAS_MS) return this.contas.valor;
    const valor = (async () => {
      const [arrecadacao, destinos] = await Promise.all([
        this.repository.pagadorArrecadacao(),
        this.repository.pagadores([PAGADOR_ID_POR_CONTA.bilhetagem, PAGADOR_ID_POR_CONTA.rotativo]),
      ]);
      return {
        arrecadacao: arrecadacao && !isContaPlaceholder(arrecadacao.conta) ? normalizar(arrecadacao.conta) : null,
        destinos: new Set(destinos.map((p) => normalizar(p.conta)).filter(Boolean)),
      };
    })();
    this.contas = { valor, em: Date.now() };
    valor.catch(() => (this.contas = null));
    return valor;
  }
}
