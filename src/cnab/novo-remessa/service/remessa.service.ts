import { HttpException, HttpStatus, Injectable } from "@nestjs/common";
import { CustomLogger } from "src/utils/custom-logger";
import { OrdemPagamentoAgrupadoService } from "./ordem-pagamento-agrupado.service";
import { HeaderArquivoService } from "src/cnab/service/pagamento/header-arquivo.service";
import { HeaderLoteService } from "src/cnab/service/pagamento/header-lote.service";
import { DetalheAService } from "src/cnab/service/pagamento/detalhe-a.service";
import { DetalheBService } from "src/cnab/service/pagamento/detalhe-b.service";
import { OrdemPagamentoAgrupadoToHeaderArquivo } from "../convertTo/ordem-pagamento-agrupado-to-header-arquivo.convert";
import { Pagador } from "src/cnab/entity/pagamento/pagador.entity";
import { HeaderArquivo } from "src/cnab/entity/pagamento/header-arquivo.entity";
import { OrdemPagamentoAgrupado } from "../entity/ordem-pagamento-agrupado.entity";
import { SettingsService } from "src/settings/settings.service";
import { UsersService } from "src/users/users.service";
import { HeaderLote } from "src/cnab/entity/pagamento/header-lote.entity";
import { HeaderLoteDTO } from "src/cnab/dto/pagamento/header-lote.dto";
import { Cnab104FormaLancamento } from "src/cnab/enums/104/cnab-104-forma-lancamento.enum";
import { HeaderLoteToDetalheA } from "../convertTo/header-lote-to-detalhe-a.convert";
import { DetalheAToDetalheB } from "../convertTo/detalhe-a-to-detalhe-b.convert";
import { ICnabInfo } from "src/cnab/cnab.service";
import { SftpService } from "src/sftp/sftp.service";
import { HeaderArquivoStatus, HeaderName } from "src/cnab/enums/pagamento/header-arquivo-status.enum";
import { StatusRemessaEnum } from "src/cnab/enums/novo-remessa/status-remessa.enum";
import { isEmpty } from "class-validator";
import { PagadorService } from "src/cnab/service/pagamento/pagador.service";
import { OrdemPagamentoAgrupadoHistorico } from "../entity/ordem-pagamento-agrupado-historico.entity";
import { User } from "src/users/entities/user.entity";
import { DetalhesToCnab } from "../convertTo/detalhes-to-cnab.convert";
import { CnabRegistros104Pgto } from "src/cnab/interfaces/cnab-240/104/pagamento/cnab-registros-104-pgto.interface";
import { Cnab104PgtoTemplates } from "src/cnab/templates/cnab-240/104/pagamento/cnab-104-pgto-templates.const";
import { CnabFile104PgtoDTO } from "src/cnab/interfaces/cnab-240/104/pagamento/cnab-file-104-pgto.interface";
import { CnabHeaderLote104PgtoDTO } from "src/cnab/interfaces/cnab-240/104/pagamento/cnab-header-lote-104-pgto.interface";
import { stringifyCnab104File } from "src/cnab/utils/cnab/cnab-104-utils";
import { CnabHeaderArquivo104DTO } from "src/cnab/dto/cnab-240/104/cnab-header-arquivo-104.dto";
import { PagamentoIndevidoService } from "src/pagamento_indevido/service/pgamento-indevido-service";
import { PagamentoIndevidoDTO } from "src/pagamento_indevido/dto/pagamento-indevido.dto";

/** Quando false, prepararRemessa não abate pagamentos indevidos do valor remetido (nem altera o saldo devedor). */
export const DESCONTAR_PAGAMENTO_INDEVIDO = false;

/**
 * Dados do favorecido que o arquivo de remessa exige: nome (campo do Segmento A; sem ele o banco rejeita o arquivo inteiro com
 * 'AO - nome do favorecido não informado') e banco, agência, conta e dígito. Devolve o que falta, ou null se está completo.
 */
export function dadosFavorecidoFaltantes(user?: { fullName?: string | null; bankCode?: number | null; bankAgency?: string | null; bankAccount?: string | null; bankAccountDigit?: string | null } | null): string | null {
  const vazio = (valor: unknown) => valor === null || valor === undefined || String(valor).trim() === '';
  const faltantes = [
    vazio(user?.fullName) ? 'nome' : null,
    vazio(user?.bankCode) ? 'banco' : null,
    vazio(user?.bankAgency) ? 'agência' : null,
    vazio(user?.bankAccount) ? 'conta' : null,
    vazio(user?.bankAccountDigit) ? 'dígito da conta' : null,
  ].filter(Boolean);
  return faltantes.length ? faltantes.join(', ') : null;
}

/** Bank account copied from the user into the payment history. */
export type ContaHistorico = Pick<OrdemPagamentoAgrupadoHistorico, 'userBankCode' | 'userBankAgency' | 'userBankAccount' | 'userBankAccountDigit' | 'userBankAccountType'>;

/**
 * The account in the CNAB file comes from the copy made when the payment was grouped, which may be days old. Returns the user's
 * current account when that copy is outdated, or null when there is nothing to update. Only payments not yet prepared
 * (status Criado) change: from then on the copy is the record of where the money was sent.
 */
export function contaAtualSeMudou(historico?: Partial<OrdemPagamentoAgrupadoHistorico> | null, user?: User | null): ContaHistorico | null {
  if (!historico || !user || historico.statusRemessa !== StatusRemessaEnum.Criado) return null;
  const { bankCode, bankAgency, bankAccount, bankAccountDigit } = user;
  if (!bankCode || !bankAgency || !bankAccount || !bankAccountDigit) return null;
  const atual: ContaHistorico = {
    userBankCode: String(bankCode),
    userBankAgency: bankAgency,
    userBankAccount: bankAccount,
    userBankAccountDigit: bankAccountDigit,
    userBankAccountType: user.bankAccountType ?? 'corrente',
  };
  const mudou = (Object.keys(atual) as (keyof ContaHistorico)[]).some((campo) => atual[campo] !== historico[campo]);
  return mudou ? atual : null;
}

/**
 * Opções do desconto de pagamentos indevidos na preparação da remessa (hoje só guardadores). `valorMaximo` é o máximo, em R$, que pode
 * ser descontado de cada indevido nesta remessa (padrão R$ 100,00). Sem opções vale DESCONTAR_PAGAMENTO_INDEVIDO e R$ 100,00.
 */
export const VALOR_MAXIMO_DESCONTO_INDEVIDO_PADRAO = 100;

export interface OpcoesDescontoIndevido {
  descontar: boolean;
  valorMaximo?: number;
}

/**
 * Valores, em R$, de um pagamento já calculados por quem prepara (descontos por consórcio). `lancamento` vai no arquivo;
 * `efetivado` é o que o pagamento vale depois de efetivado (na Intersul, o lançamento mais o débito à parte).
 */
export interface ValoresPagamento {
  lancamento: number;
  efetivado: number;
}

@Injectable()
export class RemessaService {
  private logger = new CustomLogger(RemessaService.name, { timestamp: true });

  constructor(
    private ordemPagamentoAgrupadoService: OrdemPagamentoAgrupadoService,
    private headerArquivoService: HeaderArquivoService,
    private headerLoteService: HeaderLoteService,
    private detalheAService: DetalheAService,
    private detalheBService: DetalheBService,
    private settingsService: SettingsService,
    private userService: UsersService,
    private sftpService: SftpService,
    private pagadorService: PagadorService,
    private pagamentoIndevidoService: PagamentoIndevidoService
  ) { }

  //PREPARA DADOS AGRUPADOS SALVANDO NAS TABELAS CNAB
  public async prepararRemessa(dataInicio: Date, dataFim: Date, dataPgto?: Date, consorcio?: string[], pagamentoUnico?: boolean, isPendente?: boolean, idsFavorecidos?: string[], gratuidade = false, headerNameOverride?: HeaderName, opcoesIndevido?: OpcoesDescontoIndevido, valoresPorAgrupamento?: Map<number, ValoresPagamento>) {
    const descontarIndevido = opcoesIndevido?.descontar ?? DESCONTAR_PAGAMENTO_INDEVIDO;
    const valorMaximoIndevido = opcoesIndevido?.valorMaximo ?? VALOR_MAXIMO_DESCONTO_INDEVIDO_PADRAO;
    let ordens;
    // Agrupamentos selecionados que não viraram detalhe no arquivo, com o motivo. Devolvido para quem chamou poder registrar.
    const descartes = new Map<number, string>();
    const descartar = (idAgrupamento: number, motivo: string) => {
      descartes.set(Number(idAgrupamento), motivo);
      this.logger.warn(`Remessa: agrupamento ${idAgrupamento} fora do preparo: ${motivo}`);
    };
    if (gratuidade) {
      ordens = await this.ordemPagamentoAgrupadoService.getOrdensGratuidade(dataInicio, dataFim, consorcio, dataPgto, headerNameOverride === HeaderName.GRATUIDADE_PENDENTE, idsFavorecidos);
    } else if (pagamentoUnico) {
      ordens = await this.ordemPagamentoAgrupadoService.getOrdensUnicas(dataInicio, dataFim);
    } else {
      if (isPendente) {
        ordens = await this.ordemPagamentoAgrupadoService.getOrdensPendentes(dataInicio, dataFim, consorcio, dataPgto, idsFavorecidos);
      } else {
        ordens = await this.ordemPagamentoAgrupadoService.getOrdens(dataInicio, dataFim, consorcio, undefined, gratuidade);
      }
    }

    if (ordens.length > 0) {

      const pagador = await this.pagadorService.getOneByIdPagador(ordens[0].pagadorId);

      if (!isEmpty(ordens)) {
        const headerArquivo = await this.gerarHeaderArquivo(pagador, headerNameOverride ?? this.getHeaderName(consorcio));
        let nsrTed = 1;
        let nsrCC = 1;
        let nsrPoupanca = 1;
        // Duas otimizações puramente de cache, sem mudar nenhuma decisão do loop: (1) o
        // header lote de um bankCode só muda entre "104" (CC) e qualquer outro (TED) — sem
        // isso, cada uma das milhares de ordens de um lote grande (ex.: modais) refazia a
        // mesma consulta pra achar o mesmíssimo header lote; (2) o número do documento é
        // hoje uma query de COUNT(*) idêntica a cada iteração — como só muda quando um
        // DetalheA novo é de fato inserido (não em atualização), dá pra pedir o valor uma
        // vez e incrementar em memória, replicando exatamente o mesmo resultado.
        const headerLoteCache = new Map<string, HeaderLote>();
        const numeroDocumentoRef = { value: await this.detalheAService.getNextNumeroDocumento(new Date()) };

        // Otimização 3: a resolução de op/user/indevido/opa de cada ordem é só leitura e
        // independente entre ordens — só a geração do DetalheA/B (que consome nsr/numeroDocumento
        // em sequência) precisa ser estritamente sequencial. Por isso resolvemos um lote de ordens
        // em paralelo antes do loop de geração, mantendo a MESMA lógica/chamadas de cada ordem
        // (nada de bulk SQL novo aqui) e a MESMA ordem/sequência na hora de gravar.
        const TAMANHO_LOTE_LEITURA = 25;
        interface IOrdemResolvida { user: any; indevido: any; opa: any; }
        const resolvidos: (IOrdemResolvida | null)[] = new Array(ordens.length).fill(null);
        // Todas as ordens do mesmo favorecido neste preparo compartilham o MESMO objeto de indevido: o saldo é lido antes do laço de
        // geração, então sem isso cada ordem partiria do saldo cheio e o desconto passaria do saldo devedor.
        const indevidosDoPreparo = new Map<string, Promise<any>>();

        const resolverOrdem = async (i: number) => {
          // Quem prepara calculou os descontos: um agrupamento sem cálculo não pode sair pelo valor bruto.
          if (valoresPorAgrupamento && !valoresPorAgrupamento.has(Number(ordens[i].id))) {
            descartar(ordens[i].id, 'os descontos do agrupamento não foram calculados');
            return;
          }
          let parentOp = (ordens[i].ordemPagamentoAgrupadoId === null);
          let op;
          let opaChild;
          if (gratuidade) {
            // Agrupado de gratuidade não tem pai/filha: a ordem é achada pelo vínculo de gratuidade.
            parentOp = false;
            op = await this.ordemPagamentoAgrupadoService.getOrdemPagamentoGratuidade(ordens[i].id);
          } else if (pagamentoUnico) {
            op = await this.ordemPagamentoAgrupadoService.getOrdemPagamentoUnico(ordens[i].id);
          } else {
            if (!parentOp) {
              if (consorcio && consorcio.length > 0) {
                op = gratuidade
                  ? await this.ordemPagamentoAgrupadoService.getOrdemPagamentoGratuidade(ordens[i].id)
                  : await this.ordemPagamentoAgrupadoService.getOrdemPagamento(ordens[i].id);
              } else {
                op = await this.ordemPagamentoAgrupadoService.getOrdemPagamentoGuardador(ordens[i].id);
              }
            } else {
              opaChild = await this.ordemPagamentoAgrupadoService.getOrdemPagamentoAgrupadoChild(ordens[i].id);
              if (opaChild) {
                if (consorcio && consorcio.length > 0) {
                  op = gratuidade
                    ? await this.ordemPagamentoAgrupadoService.getOrdemPagamentoGratuidade(opaChild.id)
                    : await this.ordemPagamentoAgrupadoService.getOrdemPagamento(opaChild.id);
                } else {
                  op = await this.ordemPagamentoAgrupadoService.getOrdemPagamentoGuardador(opaChild.id);
                }
              } else {
                parentOp = false
                if (consorcio && consorcio.length > 0) {
                  op = gratuidade
                    ? await this.ordemPagamentoAgrupadoService.getOrdemPagamentoGratuidade(ordens[i].id)
                    : await this.ordemPagamentoAgrupadoService.getOrdemPagamento(ordens[i].id);
                } else {
                  op = await this.ordemPagamentoAgrupadoService.getOrdemPagamentoGuardador(ordens[i].id);
                }
              }
            }
          }

          if (op == null) {
            descartar(ordens[i].id, 'a ordem de pagamento do agrupamento não foi encontrada');
            return;
          }

          let user
          if (pagamentoUnico) {
            // idOperadora é o código de permissão da época da ordem; se o código foi trocado, o dono está no histórico.
            user = (await this.userService.findByAnyPermitCode(String(op.idOperadora))) ?? (await this.userService.getOne({ permitCode: op.idOperadora }));
          } else {
            if (consorcio && consorcio.length > 0) {
              user = await this.userService.getOne({ id: op.userId });
            } else {
              user = op.user;
            }
          }

          // Favorecido sem nome ou sem dados bancários completos não entra na remessa (o banco rejeitaria o arquivo todo); fica de
          // fora do preparo, como já ficava o sem banco, e o log diz quem corrigir.
          const faltantes = dadosFavorecidoFaltantes(user);
          if (faltantes) {
            descartar(ordens[i].id, `favorecido ${user?.id ?? '?'} (${user?.fullName || 'sem nome'}) sem: ${faltantes}`);
            return;
          }

          // Desconto de pagamentos indevidos: sem "indevido" o valor da remessa não é abatido nem o saldo devedor é alterado.
          // Liga-se por opção do preparo (guardadores) ou, sem opção, por DESCONTAR_PAGAMENTO_INDEVIDO.
          const indevido = descontarIndevido ? await this.indevidoCompartilhado(indevidosDoPreparo, user.fullName) : undefined;

          let opa;
          if (gratuidade) {
            opa = await this.ordemPagamentoAgrupadoService.getOrdemPagamentoAgrupadoRepo(ordens[i].id);
          } else if (pagamentoUnico) {
            opa = await this.ordemPagamentoAgrupadoService.getOrdemPagamentoAgrupado(Number(op.idOrdemPagamento));
          } else {
            if (parentOp) {
              opa = await this.ordemPagamentoAgrupadoService.getOrdemPagamentoAgrupadoRepo(ordens[i].id);
            } else {
              opa = op.ordemPagamentoAgrupado
            }
          }

          resolvidos[i] = { user, indevido, opa };
        };

        for (let inicio = 0; inicio < ordens.length; inicio += TAMANHO_LOTE_LEITURA) {
          const fim = Math.min(inicio + TAMANHO_LOTE_LEITURA, ordens.length);
          const promessas: Promise<void>[] = [];
          for (let i = inicio; i < fim; i++) {
            promessas.push(resolverOrdem(i));
          }
          await Promise.all(promessas);
        }

        for (let i = 0; i < ordens.length; i++) {
          const resolvido = resolvidos[i];
          if (resolvido == null) {
            continue;
          }
          const { user, indevido, opa } = resolvido;

          const ehPoupanca = user.bankAccountType === 'poupanca';
          const headerLoteCacheKey = user.bankCode === 104 ? (ehPoupanca ? 'CC_POUPANCA' : 'CC') : 'TED';
          let headerLote = headerLoteCache.get(headerLoteCacheKey);
          if (!headerLote) {
            headerLote = await this.gerarHeaderLote(headerArquivo, pagador, user.bankCode, ehPoupanca);
            if (headerLote) {
              headerLoteCache.set(headerLoteCacheKey, headerLote);
            }
          }
          let detB;

          if (!headerLote) {
            descartar(ordens[i].id, `favorecido ${user.id}: não foi possível montar o lote do banco ${user.bankCode}`);
          }

          if (headerLote) {
            if (headerLote.formaLancamento === Cnab104FormaLancamento.TED) {
              detB = await this.gerarDetalheAB(headerLote, opa, nsrTed, indevido ? indevido[0] : indevido, pagamentoUnico, numeroDocumentoRef, valorMaximoIndevido, user, valoresPorAgrupamento?.get(Number(ordens[i].id)));
              if (detB === null) {
                descartar(ordens[i].id, `favorecido ${user.id}: o detalhe B não foi gravado`);
              }
              if (detB !== null) {
                await this.atualizaStatusRemessa(ordens[i], StatusRemessaEnum.PreparadoParaEnvio);
                this.logger.debug(`Remessa preparado para: ${user.fullName} - TED`);
                nsrTed = detB.nsr + 1;
              }
            } else if (headerLote.formaLancamento === Cnab104FormaLancamento.CreditoContaPoupanca) {
              detB = await this.gerarDetalheAB(headerLote, opa, nsrPoupanca, indevido ? indevido[0] : indevido, pagamentoUnico, numeroDocumentoRef, valorMaximoIndevido, user, valoresPorAgrupamento?.get(Number(ordens[i].id)));
              if (detB === null) {
                descartar(ordens[i].id, `favorecido ${user.id}: o detalhe B não foi gravado`);
              }
              if (detB !== null) {
                await this.atualizaStatusRemessa(ordens[i], StatusRemessaEnum.PreparadoParaEnvio);
                this.logger.debug(`Remessa preparado para: ${user.fullName} - Poupança`);
                nsrPoupanca = detB.nsr + 1;
              }
            } else {
              detB = await this.gerarDetalheAB(headerLote, opa, nsrCC, indevido ? indevido[0] : indevido, pagamentoUnico, numeroDocumentoRef, valorMaximoIndevido, user, valoresPorAgrupamento?.get(Number(ordens[i].id)));
              if (detB === null) {
                descartar(ordens[i].id, `favorecido ${user.id}: o detalhe B não foi gravado`);
              }
              if (detB !== null) {
                await this.atualizaStatusRemessa(ordens[i], StatusRemessaEnum.PreparadoParaEnvio);
                this.logger.debug(`Remessa preparado para: ${user.fullName} - CC`);
                nsrCC = detB.nsr + 1;
              }
            }
          }
        }
      }
    }
    return descartes;
  }

  //PEGA INFORMAÇÕS DAS TABELAS CNAB E GERA O TXT PARA ENVIAR PARA O BANCO
  async gerarCnabText(headerName: HeaderName, pagamentoUnico?: boolean, isPendente?: boolean, consorcios?: string[], gratuidade = false): Promise<ICnabInfo[]> {
    const headerArquivo = await this.headerArquivoService.getExists(HeaderArquivoStatus._2_remessaGerado, headerName);
    if (headerArquivo[0] !== null && headerArquivo[0] !== undefined) {
      const headerArquivoCnab = CnabHeaderArquivo104DTO.fromDTO(headerArquivo[0]);
      return await this.gerarListaCnab(headerArquivoCnab, headerArquivo[0], pagamentoUnico, isPendente, consorcios, gratuidade)
    }
    return [];
  }

  private async gerarListaCnab(headerArquivoCnab, headerArquivo: HeaderArquivo, pagamentoUnico?: boolean, isPendente?: boolean, consorcios?: string[], gratuidade = false): Promise<ICnabInfo[]> {
    const listCnab: ICnabInfo[] = [];

    const trailerArquivo104 = structuredClone(Cnab104PgtoTemplates.file104.registros.trailerArquivo);

    // Cada pagamento sai uma única vez, no lote da forma de lançamento que corresponde ao banco/tipo de conta escritos no
    // próprio registro (Caixa -> crédito em conta "01"/poupança "05"; demais bancos -> TED "41"). Assim um pagamento preparado
    // no lote errado (cadastro do usuário mudou após o agrupamento) não vai como TED para a Caixa, e nenhum pagamento se repete.
    const registrosPorLote = new Map<number, CnabRegistros104Pgto[]>();

    const headersLote = await this.headerLoteService.findAll(headerArquivo.id);
    const headerPorForma = new Map<string, HeaderLote>();
    for (const headerLote of headersLote) {
      registrosPorLote.set(headerLote.id, []);
      if (!headerPorForma.has(headerLote.formaLancamento)) {
        headerPorForma.set(headerLote.formaLancamento, headerLote);
      }
    }

    for (let i = 0; i < headersLote.length; i++) {
      const detalhesA = await this.detalheAService.getDetalheAHeaderLote(headersLote[i].id);

      for (let index = 0; index < detalhesA.length; index++) {
        let historico;
        this.logger.debug(`NSR: ${detalhesA[index].nsr}`)
        if (isPendente) {
          historico = await this.ordemPagamentoAgrupadoService.getHistoricosOrdemDetalheA(detalhesA[index].id, pagamentoUnico, isPendente);
        } else {
          historico = await this.ordemPagamentoAgrupadoService.getHistoricosOrdemDetalheA(detalhesA[index].id, pagamentoUnico, false, consorcios, gratuidade);
        }

        this.logger.debug(`BANK: ${historico.userBankCode} - ${historico.username}`)

        const detalheB = await this.detalheBService.findDetalheBDetalheAId(detalhesA[index].id);

        const detalhes = await DetalhesToCnab.convert(detalhesA[index], detalheB, historico);
        // O valor real da efetivação é campo de retorno do banco: na remessa vai zerado.
        detalhes.detalheA.valorRealEfetivado.value = 0;

        const formaDoPagamento = Number(historico.userBankCode) === 104
          ? (historico.userBankAccountType === 'poupanca' ? Cnab104FormaLancamento.CreditoContaPoupanca : Cnab104FormaLancamento.CreditoContaCorrente)
          : Cnab104FormaLancamento.TED;
        const headerDestino = headerPorForma.get(formaDoPagamento) ?? headersLote[i];
        registrosPorLote.get(headerDestino.id)!.push(detalhes);
      }
    }

    // O banco exige o NSR sequencial dentro do lote (A=1, B=2, A=3...). O NSR gravado no preparo pode ter lacunas ou
    // repetir quando um detalhe muda de lote (ex.: reprocesso de preparo interrompido), e o banco rejeita o arquivo (AH).
    for (const registros of registrosPorLote.values()) {
      registros.forEach((registro, index) => {
        registro.detalheA.nsr.value = index * 2 + 1;
        registro.detalheB.nsr.value = index * 2 + 2;
      });
    }

    // Lote sem nenhum pagamento (ex.: sem ninguém em poupança) não vai no arquivo: o banco pode rejeitar header + trailer sem detalhe.
    const headersLoteComPagamento = headersLote.filter((headerLote: HeaderLote) => (registrosPorLote.get(headerLote.id)?.length ?? 0) > 0);
    if (headersLoteComPagamento.length === 0) {
      this.logger.warn(`Remessa sem nenhum pagamento nos lotes - headerArqId: ${headerArquivo.id}`);
      return listCnab;
    }

    const lotes = headersLoteComPagamento.map((headerLote: HeaderLote) => ({
      headerLote: CnabHeaderLote104PgtoDTO.convert(headerLote, headerArquivo),
      registros: registrosPorLote.get(headerLote.id) ?? [],
      trailerLote: structuredClone(Cnab104PgtoTemplates.file104.registros.trailerLote),
    }));

    // Ao tirar um lote do meio, os que sobram precisam continuar numerados 1, 2, 3... (header, detalhes e trailer do lote).
    const numerar = (registro: any, numeroLote: number) => {
      if (registro?.loteServico) registro.loteServico.value = numeroLote;
    };
    lotes.forEach((lote, index) => {
      const numeroLote = index + 1;
      numerar(lote.headerLote, numeroLote);
      numerar(lote.trailerLote, numeroLote);
      lote.registros.forEach((registro) => {
        numerar(registro.detalheA, numeroLote);
        numerar(registro.detalheB, numeroLote);
      });
    });

    const cnab104 = new CnabFile104PgtoDTO({
      headerArquivo: headerArquivoCnab,
      lotes,
      trailerArquivo: trailerArquivo104,
    });

    if (cnab104) {
      const [cnabStr] = stringifyCnab104File(cnab104, true, 'CnabPgtoRem');
      if (!cnabStr) {
        this.logger.warn(`Não foi gerado um cnabString - headerArqId: ${headerArquivo.id}`);
      }
      listCnab.push({ name: '', content: cnabStr, headerArquivo: headerArquivo });
    }
    return listCnab;
  }


  //PEGA O ARQUIVO TXT GERADO E ENVIA PARA O SFTP
  public async enviarRemessa(listCnab: ICnabInfo[], headerName?: string) {
    for (const cnab of listCnab) {
      cnab.name = await this.sftpService.submitCnabRemessa(cnab.content, headerName);
      if (cnab.name !== '') {
        const remessaName = ((l = cnab.name.split('/')) => l.slice(l.length - 1)[0])();
        await this.headerArquivoService.save({
          id: cnab.headerArquivo.id, remessaName,
          status: HeaderArquivoStatus._3_remessaEnviado
        });
      } else {
        this.logger.debug("Arquivo não enviado por problemas de conexão com o SFTP");
      }
    }
  }

  /**
   * Reabre uma remessa rejeitada pelo banco para ser gerada de novo com um NSA NOVO. O header do arquivo rejeitado (achado pelo
   * NSA que consta nele) volta ao status "remessaGerado" e recebe o próximo NSA do contador; "Gerar Remessa"/"Enviar" passam a
   * montar o arquivo a partir dos mesmos pagamentos já preparados, sem precisar preparar de novo.
   */
  async renovarNsaRemessa(nsaRejeitado: number, headerName: HeaderName) {
    const candidatos = (await this.headerArquivoService.findMany({ nsa: nsaRejeitado }))
      .filter((h) => h.status === HeaderArquivoStatus._2_remessaGerado || h.status === HeaderArquivoStatus._3_remessaEnviado)
      .sort((a, b) => b.id - a.id);
    const header = candidatos[0];
    if (!header) {
      throw new HttpException({ error: `Nenhuma remessa gerada/enviada encontrada com o NSA ${nsaRejeitado}.` }, HttpStatus.NOT_FOUND);
    }

    const emAberto = ((await this.headerArquivoService.getExists(HeaderArquivoStatus._2_remessaGerado, headerName)) as unknown as HeaderArquivo[]).filter((h) => h.id !== header.id);
    if (emAberto.length > 0) {
      throw new HttpException(
        { error: `Já existe outra remessa gerada e não enviada (NSA ${emAberto[0].nsa}); envie-a ou limpe o preparo antes de renovar o NSA.` },
        HttpStatus.CONFLICT,
      );
    }

    const nsaNovo = await this.settingsService.getNextNSA(false);
    await this.headerArquivoService.save({
      id: header.id,
      nsa: nsaNovo,
      status: HeaderArquivoStatus._2_remessaGerado,
      remessaName: headerName,
    });
    this.logger.log(`Remessa ${headerName} reaberta: header ${header.id}, NSA ${nsaRejeitado} -> ${nsaNovo}`);
    return { headerArquivoId: header.id, nsaAnterior: nsaRejeitado, nsaNovo };
  }

  private async gerarHeaderArquivo(pagador: Pagador, remessaName: HeaderName) {
    const headerArquivoExists =
      await this.headerArquivoService.getExists(HeaderArquivoStatus._2_remessaGerado, remessaName)
    if (isEmpty(headerArquivoExists) || headerArquivoExists[0] === undefined) {
      const nsa = await this.settingsService.getNextNSA(false);
      const convertToHeader = OrdemPagamentoAgrupadoToHeaderArquivo.convert(pagador, nsa, remessaName);
      return await this.headerArquivoService.save(convertToHeader);
    }
    return headerArquivoExists[0];
  }

  private async gerarHeaderLote(headerArquivo: HeaderArquivo, pagador: Pagador, bankCode: number, ehPoupanca = false) {
    //verifica se existe header lote para o convenio para esse header arquivo
    const formaLancamento = bankCode === 104
      ? (ehPoupanca ? Cnab104FormaLancamento.CreditoContaPoupanca : Cnab104FormaLancamento.CreditoContaCorrente)
      : Cnab104FormaLancamento.TED;

    const headersLote = await this.headerLoteService.findByFormaLancamento(headerArquivo.id, formaLancamento);

    if (!isEmpty(headersLote) && headersLote.length > 0) {
      const headerLote = headersLote.filter((h: { formaLancamento: Cnab104FormaLancamento; }) =>
        h.formaLancamento === formaLancamento);

      if (headerLote) {
        return headerLote[0];
      } else {
        return await this.criarHeaderLote(headerArquivo, pagador, formaLancamento)
      }
    } else {
      return await this.criarHeaderLote(headerArquivo, pagador, formaLancamento)
    }
  }

  private async gerarDetalheAB(headerLote: HeaderLote, ordem: OrdemPagamentoAgrupado, nsr: number,
    indevido?: PagamentoIndevidoDTO, pagamentoUnico?: boolean, numeroDocumentoRef?: { value: number }, valorMaximoIndevido = VALOR_MAXIMO_DESCONTO_INDEVIDO_PADRAO, user?: User, valores?: ValoresPagamento) {
    let ultimoHistorico;
    if (pagamentoUnico) {
      ultimoHistorico = await this.ordemPagamentoAgrupadoService.getHistoricoUnico(ordem.id);
    } else {
      ultimoHistorico = ordem.ordensPagamentoAgrupadoHistorico[ordem.ordensPagamentoAgrupadoHistorico.length - 1];
    }

    const contaAtual = contaAtualSeMudou(ultimoHistorico, user);
    if (contaAtual) {
      await this.ordemPagamentoAgrupadoService.salvarContaHistorico(ultimoHistorico.id, contaAtual);
      this.logger.log(`Remessa: agrupamento ${ordem.id} atualizado para a conta atual do favorecido ${user?.id} (banco ${ultimoHistorico.userBankCode} -> ${contaAtual.userBankCode})`);
      Object.assign(ultimoHistorico, contaAtual);
    }

    const detalheA = await this.existsDetalheA(ultimoHistorico)

    // Se o chamador passou o contador em memória, usa e só avança ele quando for um
    // DetalheA novo de fato (mesma regra do COUNT(*) original: atualização não muda a
    // contagem). Sem o contador (chamadas fora do laço principal), mantém a consulta.
    const numeroDocumento = numeroDocumentoRef ? numeroDocumentoRef.value : await this.detalheAService.getNextNumeroDocumento(new Date());
    const detalheADTO = await HeaderLoteToDetalheA.convert(headerLote, ordem, nsr, ultimoHistorico, numeroDocumento);

    if (detalheA.length > 0) {
      detalheADTO.id = detalheA[0].id;
      detalheADTO.valorRealEfetivado = detalheA[0].valorLancamento;
    } else if (numeroDocumentoRef) {
      numeroDocumentoRef.value += 1;
    }

    if (valores) {
      // Também no preparo refeito: o DetalheA antigo pode ter sido gravado com outros descontos.
      detalheADTO.valorLancamento = valores.lancamento;
      detalheADTO.valorRealEfetivado = valores.efetivado;
    }

    if (indevido && detalheA.length > 0) {
      // DetalheA já gerado (preparo interrompido e refeito) com o desconto do indevido ligado: mantém o valor já gravado e NÃO debita
      // o indevido de novo, senão o saldo devedor cairia duas vezes por um único desconto no pagamento.
      detalheADTO.valorLancamento = detalheA[0].valorLancamento;
    } else if (indevido && indevido.saldoDevedor > 0) {
      const valor = await this.debitarPagamentoIndevido(indevido, detalheADTO.valorLancamento, valorMaximoIndevido);
      detalheADTO.valorLancamento = valor;
      detalheADTO.valorRealEfetivado = valor;
    }

    const detalheASavesd = await this.detalheAService.save(detalheADTO);
    if (detalheASavesd) {
      const detalheB = DetalheAToDetalheB.convert(detalheASavesd, ordem);
      // Mesma ideia do reaproveitamento de id do DetalheA logo acima: se esse DetalheA já
      // tinha um DetalheB (reprocessamento de um historico que ficou com statusRemessa=0
      // sem concluir, ex.: reinício do servidor no meio do preparo), atualiza o existente
      // em vez de tentar inserir outro e violar a constraint única de detalheAId.
      const detalheBExistente = await this.detalheBService.findDetalheBDetalheAId(detalheASavesd.id);
      if (detalheBExistente) {
        detalheB.id = detalheBExistente.id;
      }
      return await this.detalheBService.save(detalheB);
    }
    return null;
  }

  /** Indevido do favorecido (por nome) lido uma única vez por preparo; as ordens seguintes recebem o mesmo objeto e o saldo já abatido. */
  private indevidoCompartilhado(cache: Map<string, Promise<any>>, nome: string): Promise<any> {
    let busca = cache.get(nome);
    if (!busca) {
      busca = this.pagamentoIndevidoService.findByNome(nome);
      cache.set(nome, busca);
    }
    return busca;
  }

  private async atualizaStatusRemessa(opa: OrdemPagamentoAgrupado, statusRemessa: StatusRemessaEnum) {
    const historico = await this.ordemPagamentoAgrupadoService.getHistoricosOrdem(opa.id);
    if (historico) {
      await this.ordemPagamentoAgrupadoService.saveStatusHistorico(historico[historico.length - 1], statusRemessa);
    }
  }

  private getHeaderName(consorcio: string[] | undefined): HeaderName {
    if (['STPC', 'STPL', 'TEC'].some(i => consorcio?.includes(i))) {
      return HeaderName.MODAL;
    } else if (consorcio && consorcio.length > 0) {
      return HeaderName.CONSORCIO;
    } else {
      return HeaderName.GUARDADOR;
    }
  }

  private async criarHeaderLote(headerArquivo: HeaderArquivo, pagador: Pagador, formaPagamento: Cnab104FormaLancamento) {
    const headerLoteNew = HeaderLoteDTO.fromHeaderArquivoDTO(headerArquivo, pagador, formaPagamento);
    return await this.headerLoteService.saveDto(headerLoteNew);
  }

  async existsDetalheA(ultimoHistorico: OrdemPagamentoAgrupadoHistorico) {
    return await this.detalheAService.existsDetalheA(ultimoHistorico.id)

  }

  /**
   * Desconta do pagamento (`valor`) o indevido: no máximo `valorMaximo` (R$) por indevido, nunca mais que o saldo devedor nem que o
   * próprio pagamento. Grava o novo saldo devedor e devolve o que sobra a pagar (valor - desconto).
   */
  async debitarPagamentoIndevido(pagamentoIndevido: PagamentoIndevidoDTO, valor: any, valorMaximo = VALOR_MAXIMO_DESCONTO_INDEVIDO_PADRAO) {
    const valorPagamento = Number(Number(valor).toFixed(2));
    const teto = Math.min(pagamentoIndevido.saldoDevedor, Math.max(Number(valorMaximo) || 0, 0));
    const desconto = Number(Math.min(valorPagamento, teto).toFixed(2));
    const aPagar = Number((valorPagamento - desconto).toFixed(2));

    if (desconto > 0) {
      pagamentoIndevido.saldoDevedor = Number((pagamentoIndevido.saldoDevedor - desconto).toFixed(2));
      pagamentoIndevido.dataReferencia = new Date();
      await this.pagamentoIndevidoService.save(pagamentoIndevido);
    }

    return aPagar;
  }
}
