import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { UsersService } from 'src/users/users.service';
import { CustomLogger } from 'src/utils/custom-logger';
import { formatDateISODate, getInicioDoDiaBrasilia } from 'src/utils/date-utils';
import { DetalheAValorLancamentoAuditoria } from 'src/cnab/entity/pagamento/detalhe-a-valor-lancamento-auditoria.entity';
import { DetalheARepository } from 'src/cnab/repository/pagamento/detalhe-a.repository';
import { HeaderName } from 'src/cnab/enums/pagamento/header-arquivo-status.enum';
import { ICnabInfo } from 'src/cnab/cnab.service';
import { RemessaService, ValoresPagamento } from './remessa.service';
import { DescontosDoCiclo, calcularDescontosDoPreparo } from './desconto-consorcio.utils';
import { DescontoConsorcioRepository } from '../repository/desconto-consorcio.repository';
import { OrdemPagamentoAgrupadoService } from './ordem-pagamento-agrupado.service';
import {
  IDetalhamentoPorDia,
  ILimparPreparoResult,
  IPagamentoConsorcioPreparado,
  PagamentoConsorcioRepository,
} from '../repository/pagamento-consorcio.repository';

/** Mesma lista usada pelo job de geração de remessa (cron-jobs.service.ts). */
const CONSORCIOS = ['VLT', 'Intersul', 'Transcarioca', 'Internorte', 'MobiRio', 'Santa Cruz', 'MOBI-Rio BUM', 'TUSE', 'GTU', 'JAE'];
/** Só é pago sozinho e tem arquivo próprio: não entra no preparo de "todos". */
export const METRO = 'Metrô';
const TODOS_DA_TELA = [...CONSORCIOS, METRO];

/** Cada arquivo (nome do header) e os consórcios que vão nele. */
const arquivoDe = (consorcio?: string) =>
  consorcio === METRO ? { headerName: HeaderName.METRO, consorcios: [METRO] } : { headerName: HeaderName.CONSORCIO, consorcios: CONSORCIOS };

@Injectable()
export class PagamentoConsorcioService {
  private logger = new CustomLogger(PagamentoConsorcioService.name, { timestamp: true });

  constructor(
    private remessaService: RemessaService,
    private detalheARepository: DetalheARepository,
    private pagamentoConsorcioRepository: PagamentoConsorcioRepository,
    private usersService: UsersService,
    private ordemPagamentoAgrupadoService: OrdemPagamentoAgrupadoService,
    private descontoRepository: DescontoConsorcioRepository,
  ) {}

  /**
   * Agrupa, por pessoa, as ordens de pagamento dos consórcios no período informado
   * (só quem tem dados bancários completos em `user`) e prepara o remessa (cria
   * HeaderArquivo/HeaderLote/DetalheA/DetalheB), sem gerar o TXT do CNAB nem enviar
   * para o SFTP do banco — essas duas últimas etapas ficam de fora por decisão de escopo.
   * O pagamento já nasce com os descontos por consórcio do ciclo (Pagamentos > Descontos).
   */
  async prepararPagamentos(dataInicio: Date, dataFim: Date, consorcio?: string): Promise<IPagamentoConsorcioPreparado[]> {
    const dataPagamento = getInicioDoDiaBrasilia();
    const consorcios = consorcio ? await this.somenteConsorcio(consorcio) : CONSORCIOS;

    // Se o cadastro de descontos não puder ser lido, para antes de agrupar: nada é preparado pelo bruto.
    await this.descontoRepository.vigentes(formatDateISODate(dataFim));

    // Agrupamento pela procedure da main (`P_AGRUPAR_ORDENS`), a mesma usada pelos cron jobs.
    await this.ordemPagamentoAgrupadoService.prepararPagamentoAgrupados(dataInicio, dataFim, dataPagamento, 'contaBilhetagem', consorcios);
    const tiposAtualizados = await this.pagamentoConsorcioRepository.sincronizarTipoContaHistorico(dataPagamento, consorcios, dataInicio, dataFim);
    this.logger.log(`Consórcios agrupados (${tiposAtualizados} histórico(s) com tipo de conta ajustado)`);

    // Descontos só dos consórcios deste preparo: preparar o Metrô sozinho não pode calcular nem gravar desconto dos outros.
    const { valores, avisos } = await this.aplicarDescontos(dataInicio, dataFim, consorcios);
    const descartes = await this.remessaService.prepararRemessa(dataInicio, dataFim, dataPagamento, consorcios, false, undefined, undefined, false, consorcio === METRO ? HeaderName.METRO : undefined, undefined, valores);
    // O que não entrou na remessa não pode consumir o desconto em R$ do ciclo.
    if (descartes.size) await this.descontoRepository.gravarAplicados([...descartes.keys()], []);

    const preparados = (await this.pagamentoConsorcioRepository.listarPreparados(dataPagamento, consorcios, {
      dataInicio,
      dataFim,
      comDescontos: true,
    })) as IPagamentoConsorcioPreparado[];
    return preparados.map((p) => (avisos.has(Number(p.agrupadoId)) ? { ...p, avisos: avisos.get(Number(p.agrupadoId)) } : p));
  }

  /**
   * Calcula e registra os descontos dos agrupamentos que a remessa vai preparar e devolve o valor de cada um. O consórcio
   * cujos descontos alcançam todo o valor é desagrupado e fica fora, com o motivo no log; os demais seguem. O ciclo cujos
   * descontos alcançam só as próprias ordens tem o desconto limitado a elas, com aviso no log e no pagamento.
   */
  private async aplicarDescontos(dataInicio: Date, dataFim: Date, consorcios: string[]): Promise<{ valores: Map<number, ValoresPagamento>; avisos: Map<number, string[]> }> {
    const avisos = new Map<number, string[]>();
    // A mesma seleção de `prepararRemessa`.
    const agrupados = (await this.ordemPagamentoAgrupadoService.getOrdens(dataInicio, dataFim, consorcios)).map((a) => Number(a.id));
    if (!agrupados.length) return { valores: new Map(), avisos };

    const parcelas = await this.descontoRepository.parcelasPorCiclo(agrupados);
    const ciclos = new Map<string, DescontosDoCiclo>();
    for (const ciclo of new Set(parcelas.map((p) => p.cicloInicio))) {
      ciclos.set(ciclo, { vigentes: await this.descontoRepository.vigentes(ciclo), jaAplicados: await this.descontoRepository.aplicadosNoCiclo(ciclo, agrupados) });
    }

    const { valores, aplicados, excluidos, avisos: limitados } = calcularDescontosDoPreparo(parcelas, ciclos);
    await this.descontoRepository.gravarAplicados(agrupados, aplicados);
    for (const { consorcio, agrupados: fora, motivo } of excluidos) {
      await this.pagamentoConsorcioRepository.desfazerAgrupamentos(fora);
      this.logger.warn(`Fora da remessa: ${consorcio}: ${motivo}`);
    }
    for (const { consorcio, agrupados: doCiclo, aviso } of limitados) {
      this.logger.warn(`Desconto limitado: ${consorcio}: ${aviso}`);
      const texto = aviso.charAt(0).toUpperCase() + aviso.slice(1);
      doCiclo.forEach((id) => avisos.set(id, [...(avisos.get(id) ?? []), texto]));
    }
    return { valores, avisos };
  }

  /**
   * Pagamento individual. O arquivo dos consórcios leva tudo o que está preparado e não enviado, então só dá
   * para pagar um deles sozinho se não houver outro esperando envio. O Metrô tem arquivo próprio.
   */
  private async somenteConsorcio(consorcio: string): Promise<string[]> {
    if (!TODOS_DA_TELA.includes(consorcio)) {
      throw new HttpException({ error: `Consórcio desconhecido: ${consorcio}.` }, HttpStatus.UNPROCESSABLE_ENTITY);
    }
    if (consorcio === METRO) return [METRO];
    const outros = await this.pagamentoConsorcioRepository.consorciosAguardandoEnvio(CONSORCIOS.filter((c) => c !== consorcio));
    if (outros.length > 0) {
      throw new HttpException(
        { error: `Há pagamentos de ${outros.join(', ')} preparados e ainda não enviados. Envie ou limpe o preparo antes de pagar só ${consorcio}.` },
        HttpStatus.CONFLICT,
      );
    }
    return [consorcio];
  }

  async atualizarValorBi(detalheAId: number, novoValor: number, senha: string, requestUserId: number) {
    const requestUser = await this.usersService.findOne({ id: requestUserId });
    if (!requestUser) {
      throw new HttpException({ error: 'Usuário não encontrado.' }, HttpStatus.UNAUTHORIZED);
    }

    const senhaValida = await bcrypt.compare(senha, requestUser.password);
    if (!senhaValida) {
      throw new HttpException({ error: 'Senha incorreta.' }, HttpStatus.UNPROCESSABLE_ENTITY);
    }

    const detalheA = await this.detalheARepository.getOne({ id: detalheAId });
    const valorAnterior = Number(detalheA.valorLancamento);
    // Arredonda para 2 casas decimais (padrão BRL) antes de persistir, evitando que
    // imprecisão de ponto flutuante do JS grave um valor divergente do exibido na tela.
    const valorNovo = Math.round(novoValor * 100) / 100;

    await this.detalheARepository.save({ id: detalheAId, valorLancamento: valorNovo });
    await this.pagamentoConsorcioRepository.registrarAuditoria(detalheAId, requestUserId, valorAnterior, valorNovo);

    return { detalheAId, valorAnterior, valorNovo };
  }

  async listarAuditoria(detalheAId: number): Promise<DetalheAValorLancamentoAuditoria[]> {
    return this.pagamentoConsorcioRepository.listarAuditoria(detalheAId);
  }

  async detalharPorDia(detalheAId: number): Promise<IDetalhamentoPorDia[]> {
    return this.pagamentoConsorcioRepository.detalharPorDia(detalheAId);
  }

  /**
   * Desfaz o preparo atual (de hoje) dos consórcios, devolvendo as ordens ao estado
   * "não agrupada" para poderem ser preparadas de novo.
   */
  async limparPreparoAtual(consorcio?: string): Promise<ILimparPreparoResult> {
    const dataPagamento = getInicioDoDiaBrasilia();
    return this.pagamentoConsorcioRepository.limparPreparo(dataPagamento, arquivoDe(consorcio).consorcios);
  }

  /**
   * Gera o texto do arquivo CNAB 240 a partir da remessa já preparada (só leitura —
   * não envia nada para o banco). Só retorna dado se "Preparar Pagamentos" já tiver
   * rodado hoje (é o que cria o HeaderArquivo com status "remessaGerado").
   */
  /** Preparados de hoje, para a tela mostrar o que já está pronto (ex.: preparado pelo agendador). */
  async listarPreparadosAtual() {
    return this.pagamentoConsorcioRepository.listarPreparados(getInicioDoDiaBrasilia(), TODOS_DA_TELA);
  }

  async gerarRemessa(consorcio?: string): Promise<ICnabInfo[]> {
    const { headerName, consorcios } = arquivoDe(consorcio);
    return this.remessaService.gerarCnabText(headerName, false, false, consorcios);
  }

  /**
   * Envia a remessa já gerada para o SFTP do banco. Regenera o CNAB no servidor (nunca
   * confia em conteúdo vindo do front) e exige confirmação de senha do usuário logado,
   * já que essa etapa é externa e não pode ser desfeita depois de enviada.
   */
  async enviarParaBanco(senha: string, requestUserId: number, consorcio?: string): Promise<{ enviados: number; arquivos: string[] }> {
    const requestUser = await this.usersService.findOne({ id: requestUserId });
    if (!requestUser) {
      throw new HttpException({ error: 'Usuário não encontrado.' }, HttpStatus.UNAUTHORIZED);
    }

    const senhaValida = await bcrypt.compare(senha, requestUser.password);
    if (!senhaValida) {
      throw new HttpException({ error: 'Senha incorreta.' }, HttpStatus.UNPROCESSABLE_ENTITY);
    }

    const { headerName, consorcios } = arquivoDe(consorcio);
    const listCnab = await this.remessaService.gerarCnabText(headerName, false, false, consorcios);
    if (listCnab.length === 0) {
      throw new HttpException({ error: 'Nenhuma remessa gerada para enviar.' }, HttpStatus.BAD_REQUEST);
    }

    this.logger.log(`Enviando ${listCnab.length} arquivo(s) de remessa para o SFTP do banco (consórcios)`);
    await this.remessaService.enviarRemessa(listCnab, headerName);

    return { enviados: listCnab.length, arquivos: listCnab.map((c) => c.name) };
  }
}
