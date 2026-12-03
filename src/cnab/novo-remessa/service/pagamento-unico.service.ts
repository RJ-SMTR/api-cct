import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { ICnabInfo } from 'src/cnab/cnab.service';
import { HeaderName } from 'src/cnab/enums/pagamento/header-arquivo-status.enum';
import { PagadorService } from 'src/cnab/service/pagamento/pagador.service';
import { UsersService } from 'src/users/users.service';
import { CustomLogger } from 'src/utils/custom-logger';
import { formatDateISODate, getInicioDoDiaBrasilia, parseFimDoDia, parseInicioDoDia } from 'src/utils/date-utils';
import { ILimparPagamentoUnicoResult, IPagamentoUnicoPreparado, PagamentoUnicoRepository } from '../repository/pagamento-unico.repository';
import { classificarPagamentoUnico, IPagamentoUnicoItem, validarPreparoPagamentoUnico } from './pagamento-unico.utils';
import { RemessaService } from './remessa.service';

/** Os mesmos modais com que o fluxo antigo (`remessaModalExec(true)`) chamava o preparo do pagamento único. */
const MODAIS_UNICO = ['STPC', 'STPL', 'TEC'];

/**
 * Pendência de pagamento único (`ordem_pagamento_unico`): conferir, preparar, gerar a remessa e enviar ao banco.
 * Usa o pagador CETT e o cabeçalho MODAL, o mesmo dos outros pagamentos de modais; por isso nenhuma ação é feita
 * enquanto houver outra remessa de modais preparada e não enviada.
 */
@Injectable()
export class PagamentoUnicoService {
  private logger = new CustomLogger(PagamentoUnicoService.name, { timestamp: true });
  private emExecucao = false;

  constructor(
    private repository: PagamentoUnicoRepository,
    private remessaService: RemessaService,
    private pagadorService: PagadorService,
    private usersService: UsersService,
  ) {}

  /** O que existe no período e ainda não foi pago. Só leitura. */
  async previa(dataInicio: string, dataFim: string): Promise<IPagamentoUnicoItem[]> {
    this.validarPeriodo(dataInicio, dataFim);
    const linhas = await this.repository.listarLinhas(dataInicio, dataFim);
    return linhas.map(classificarPagamentoUnico).filter((item) => item.situacao !== 'pago');
  }

  /** Agrupa o período (e as rejeitadas escolhidas) e prepara o remessa, sem gerar o TXT nem enviar. */
  async preparar(dataInicio: string, dataFim: string, rejeitadosIds: number[], requestUserId: number): Promise<IPagamentoUnicoPreparado[]> {
    this.validarPeriodo(dataInicio, dataFim);
    return this.exclusivo(async () => {
      const aberta = await this.repository.consultarRemessaAberta();
      if (aberta.arquivos > 0) {
        throw new HttpException(
          { error: 'Já existe uma remessa de modais preparada e não enviada. Envie ou limpe o preparo dela antes.' },
          HttpStatus.CONFLICT,
        );
      }
      const hoje = formatDateISODate(getInicioDoDiaBrasilia());
      const problema = validarPreparoPagamentoUnico(await this.repository.listarLinhas(dataInicio, dataFim), rejeitadosIds, hoje);
      if (problema) {
        throw new HttpException({ error: problema }, HttpStatus.UNPROCESSABLE_ENTITY);
      }
      const pagador = (await this.pagadorService.getAllPagador()).cett;

      this.logger.log(`Pagamento único: usuário ${requestUserId} preparando ${dataInicio} a ${dataFim}; rejeitadas: ${rejeitadosIds.join(',') || '-'}`);
      await this.repository.agrupar(dataInicio, dataFim, hoje, pagador.id, rejeitadosIds);
      await this.remessaService.prepararRemessa(parseInicioDoDia(dataInicio), parseFimDoDia(dataFim), getInicioDoDiaBrasilia(), MODAIS_UNICO, true);
      return this.repository.listarPreparados();
    });
  }

  async listarPreparados(): Promise<IPagamentoUnicoPreparado[]> {
    return this.repository.listarPreparados();
  }

  async limparPreparo(): Promise<ILimparPagamentoUnicoResult> {
    return this.exclusivo(async () => {
      const aberta = await this.repository.consultarRemessaAberta();
      if (aberta.outrosPagamentos > 0) {
        throw new HttpException({ error: 'A remessa aberta tem outros pagamentos além do pagamento único. Nada foi apagado.' }, HttpStatus.CONFLICT);
      }
      const pagador = (await this.pagadorService.getAllPagador()).cett;
      return this.repository.limparPreparo(formatDateISODate(getInicioDoDiaBrasilia()), pagador.id);
    });
  }

  /** Texto do CNAB do que está preparado (não envia nada ao banco). */
  async gerarRemessa(): Promise<ICnabInfo[]> {
    await this.exigirRemessaSomenteDePagamentoUnico();
    return this.remessaService.gerarCnabText(HeaderName.MODAL, true, false, MODAIS_UNICO);
  }

  /** Regenera o CNAB no servidor e envia ao SFTP do banco. Exige a senha do usuário logado: não se desfaz. */
  async enviarParaBanco(senha: string, requestUserId: number): Promise<{ enviados: number; arquivos: string[] }> {
    await this.confirmarSenha(senha, requestUserId);
    return this.exclusivo(async () => {
      const listCnab = await this.gerarRemessa();
      if (listCnab.length === 0) {
        throw new HttpException({ error: 'Nenhuma remessa gerada para enviar.' }, HttpStatus.BAD_REQUEST);
      }
      this.logger.log(`Pagamento único: usuário ${requestUserId} enviando ${listCnab.length} arquivo(s) ao SFTP do banco`);
      await this.remessaService.enviarRemessa(listCnab, HeaderName.MODAL);
      if (listCnab.some((c) => !c.name)) {
        throw new HttpException({ error: 'O arquivo não foi enviado ao banco (falha no SFTP). O preparo continua disponível.' }, HttpStatus.BAD_GATEWAY);
      }
      return { enviados: listCnab.length, arquivos: listCnab.map((c) => c.name) };
    });
  }

  /** `gerarCnabText` pega o primeiro arquivo MODAL aberto: ele precisa ser único e conter só pagamento único. */
  private async exigirRemessaSomenteDePagamentoUnico() {
    const aberta = await this.repository.consultarRemessaAberta();
    if (aberta.pagamentosUnicos === 0) {
      throw new HttpException({ error: 'Não há pagamento único preparado.' }, HttpStatus.BAD_REQUEST);
    }
    if (aberta.arquivos > 1 || aberta.outrosPagamentos > 0) {
      throw new HttpException(
        { error: 'Há outra remessa de modais preparada junto com o pagamento único. Resolva-a antes de gerar ou enviar.' },
        HttpStatus.CONFLICT,
      );
    }
  }

  private validarPeriodo(dataInicio: string, dataFim: string) {
    const formato = /^\d{4}-\d{2}-\d{2}$/;
    if (!formato.test(dataInicio ?? '') || !formato.test(dataFim ?? '') || dataInicio > dataFim) {
      throw new HttpException({ error: 'Informe um período válido (AAAA-MM-DD).' }, HttpStatus.BAD_REQUEST);
    }
  }

  /** Uma ação de pagamento único por vez (preparar, limpar, enviar). */
  private async exclusivo<T>(fn: () => Promise<T>): Promise<T> {
    if (this.emExecucao) {
      throw new HttpException({ error: 'Já existe uma operação de pagamento único em andamento. Aguarde terminar.' }, HttpStatus.CONFLICT);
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
