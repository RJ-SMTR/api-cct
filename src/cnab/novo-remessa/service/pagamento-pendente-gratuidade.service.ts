import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { ICnabInfo } from 'src/cnab/cnab.service';
import { DetalheAValorLancamentoAuditoria } from 'src/cnab/entity/pagamento/detalhe-a-valor-lancamento-auditoria.entity';
import { HeaderName } from 'src/cnab/enums/pagamento/header-arquivo-status.enum';
import { DetalheARepository } from 'src/cnab/repository/pagamento/detalhe-a.repository';
import { PagadorService } from 'src/cnab/service/pagamento/pagador.service';
import { UsersService } from 'src/users/users.service';
import { CustomLogger } from 'src/utils/custom-logger';
import { formatDateISODate, getInicioDoDiaBrasilia } from 'src/utils/date-utils';
import { IDetalhamentoPorDia, ILimparPreparoResult, PagamentoConsorcioRepository } from '../repository/pagamento-consorcio.repository';
import { PagamentoPendenteGratuidadeRepository } from '../repository/pagamento-pendente-gratuidade.repository';
import { IPagamentoPendentePreparado, MODAIS_PENDENTES } from '../repository/pagamento-pendente.repository';
import { RemessaService } from './remessa.service';
import { FavorecidoPendenteRepository } from '../repository/favorecido-pendente.repository';

/**
 * Pendências de gratuidade dos permissionários (STPC/STPL/TEC), pagas pelo pagador CETT em um arquivo próprio
 * (GRATUIDADE_PENDENTE), separado da gratuidade normal.
 */
@Injectable()
export class PagamentoPendenteGratuidadeService {
  private logger = new CustomLogger(PagamentoPendenteGratuidadeService.name, { timestamp: true });
  private emExecucao = false;
  private preparando = false;
  private erroPreparacao: string | null = null;

  constructor(
    private repository: PagamentoPendenteGratuidadeRepository,
    private remessaService: RemessaService,
    private pagadorService: PagadorService,
    private usersService: UsersService,
    private detalheARepository: DetalheARepository,
    private auditoriaRepository: PagamentoConsorcioRepository,
    private favorecidoRepository: FavorecidoPendenteRepository,
  ) {}

  /**
   * Dispara o preparo em segundo plano: um período grande leva minutos, mais do que a requisição aguenta. A tela
   * acompanha por `getStatusPreparacao`.
   */
  iniciarPreparacao(dataInicio: Date, dataFim: Date, userId?: number): void {
    if (!(dataInicio <= dataFim)) {
      throw new HttpException({ error: 'Informe um período válido.' }, HttpStatus.BAD_REQUEST);
    }
    if (this.preparando || this.emExecucao) {
      throw new HttpException({ error: 'Já existe uma operação de gratuidade pendente em andamento. Aguarde terminar.' }, HttpStatus.CONFLICT);
    }
    this.preparando = true;
    this.erroPreparacao = null;
    this.prepararPagamentos(dataInicio, dataFim, userId)
      .catch((error) => {
        this.erroPreparacao = error?.response?.error ?? error?.message ?? 'Erro desconhecido ao preparar a gratuidade pendente.';
        this.logger.error(`Erro ao preparar gratuidade pendente: ${this.erroPreparacao}`, error?.stack);
      })
      .finally(() => {
        this.preparando = false;
      });
  }

  getStatusPreparacao(): { preparando: boolean; erro: string | null } {
    return { preparando: this.preparando, erro: this.erroPreparacao };
  }

  /** Agrupa a gratuidade pendente do período e prepara o remessa, sem gerar o TXT nem enviar. */
  async prepararPagamentos(dataInicio: Date, dataFim: Date, userId?: number): Promise<IPagamentoPendentePreparado[]> {
    if (!(dataInicio <= dataFim)) {
      throw new HttpException({ error: 'Informe um período válido.' }, HttpStatus.BAD_REQUEST);
    }
    return this.exclusivo(async () => {
      if (userId) {
        await this.favorecidoRepository.exigirApto(userId);
      }
      const aberta = await this.repository.consultarRemessaAberta();
      if (aberta.arquivos > 0) {
        throw new HttpException(
          { error: 'Já existe uma remessa de gratuidade pendente preparada e não enviada. Envie ou limpe o preparo dela antes.' },
          HttpStatus.CONFLICT,
        );
      }
      const pagador = (await this.pagadorService.getAllPagador()).cett;
      const dataPagamento = getInicioDoDiaBrasilia();
      const agrupado = await this.repository.agrupar(
        formatDateISODate(dataInicio),
        formatDateISODate(dataFim),
        formatDateISODate(dataPagamento),
        pagador.id,
        userId,
      );
      this.logger.log(
        `Gratuidade pendente: ${agrupado.favorecidos} favorecido(s), ${agrupado.ordensNovas} ordem(ns) nova(s), ` +
          `${agrupado.agrupadosAntigos} agrupado(s) antigo(s), ${agrupado.ignorados} favorecido(s) de fora`,
      );
      await this.remessaService.prepararRemessa(
        dataInicio,
        dataFim,
        dataPagamento,
        MODAIS_PENDENTES,
        false,
        false,
        userId ? [String(userId)] : undefined,
        true,
        HeaderName.GRATUIDADE_PENDENTE,
      );
      return this.repository.listarPreparados();
    });
  }

  async listarPreparados(): Promise<IPagamentoPendentePreparado[]> {
    return this.repository.listarPreparados();
  }

  async atualizarValorBi(detalheAId: number, novoValor: number, senha: string, requestUserId: number) {
    await this.confirmarSenha(senha, requestUserId);
    const preparados = await this.repository.listarPreparados();
    if (!preparados.some((p) => p.detalheAId === detalheAId)) {
      throw new HttpException({ error: 'Pagamento não está entre as gratuidades pendentes preparadas.' }, HttpStatus.NOT_FOUND);
    }
    const detalheA = await this.detalheARepository.getOne({ id: detalheAId });
    const valorAnterior = Number(detalheA.valorLancamento);
    const valorNovo = Math.round(novoValor * 100) / 100;
    await this.detalheARepository.save({ id: detalheAId, valorLancamento: valorNovo });
    await this.auditoriaRepository.registrarAuditoria(detalheAId, requestUserId, valorAnterior, valorNovo);
    return { detalheAId, valorAnterior, valorNovo };
  }

  async listarAuditoria(detalheAId: number): Promise<DetalheAValorLancamentoAuditoria[]> {
    return this.auditoriaRepository.listarAuditoria(detalheAId);
  }

  async detalharPorDia(detalheAId: number): Promise<IDetalhamentoPorDia[]> {
    return this.repository.detalharPorDia(detalheAId);
  }

  async limparPreparoAtual(): Promise<ILimparPreparoResult> {
    return this.exclusivo(async () => {
      const aberta = await this.repository.consultarRemessaAberta();
      if (aberta.outros > 0) {
        throw new HttpException({ error: 'A remessa de gratuidade pendente tem pagamentos que não são pendências. Nada foi apagado.' }, HttpStatus.CONFLICT);
      }
      const pagador = (await this.pagadorService.getAllPagador()).cett;
      return this.repository.limparPreparo(formatDateISODate(getInicioDoDiaBrasilia()), pagador.id);
    });
  }

  /** Texto do CNAB do que está preparado (não envia nada ao banco). */
  async gerarRemessa(): Promise<ICnabInfo[]> {
    if (this.preparando) {
      throw new HttpException({ error: 'A preparação ainda está em andamento. Aguarde terminar.' }, HttpStatus.CONFLICT);
    }
    const aberta = await this.repository.consultarRemessaAberta();
    if (aberta.pendentes === 0) {
      throw new HttpException({ error: 'Não há gratuidade pendente preparada.' }, HttpStatus.BAD_REQUEST);
    }
    if (aberta.arquivos > 1 || aberta.outros > 0) {
      throw new HttpException(
        { error: 'Há outra remessa de gratuidade preparada junto com as pendências. Resolva-a antes de gerar ou enviar.' },
        HttpStatus.CONFLICT,
      );
    }
    return this.remessaService.gerarCnabText(HeaderName.GRATUIDADE_PENDENTE, false, false, MODAIS_PENDENTES, true);
  }

  /** Regenera o CNAB no servidor e envia ao SFTP do banco. Exige a senha do usuário logado: não se desfaz. */
  async enviarParaBanco(senha: string, requestUserId: number): Promise<{ enviados: number; arquivos: string[] }> {
    await this.confirmarSenha(senha, requestUserId);
    return this.exclusivo(async () => {
      const listCnab = await this.gerarRemessa();
      if (listCnab.length === 0) {
        throw new HttpException({ error: 'Nenhuma remessa gerada para enviar.' }, HttpStatus.BAD_REQUEST);
      }
      this.logger.log(`Gratuidade pendente: usuário ${requestUserId} enviando ${listCnab.length} arquivo(s) ao SFTP do banco`);
      await this.remessaService.enviarRemessa(listCnab, HeaderName.GRATUIDADE_PENDENTE);
      if (listCnab.some((c) => !c.name)) {
        throw new HttpException({ error: 'O arquivo não foi enviado ao banco (falha no SFTP). O preparo continua disponível.' }, HttpStatus.BAD_GATEWAY);
      }
      return { enviados: listCnab.length, arquivos: listCnab.map((c) => c.name) };
    });
  }

  private async exclusivo<T>(fn: () => Promise<T>): Promise<T> {
    if (this.emExecucao) {
      throw new HttpException({ error: 'Já existe uma operação de gratuidade pendente em andamento. Aguarde terminar.' }, HttpStatus.CONFLICT);
    }
    this.emExecucao = true;
    try {
      return await fn();
    } finally {
      this.emExecucao = false;
    }
  }

  private async confirmarSenha(senha: string, usuarioId: number) {
    const usuario = await this.usersService.findOne({ id: usuarioId });
    if (!usuario) {
      throw new HttpException({ error: 'Usuário não encontrado.' }, HttpStatus.UNAUTHORIZED);
    }
    if (!(await bcrypt.compare(senha ?? '', usuario.password as string))) {
      throw new HttpException({ error: 'Senha incorreta.' }, HttpStatus.UNPROCESSABLE_ENTITY);
    }
  }
}
