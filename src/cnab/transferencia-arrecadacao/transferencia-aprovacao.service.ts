import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AllConfigType } from 'src/config/config.type';
import { RoleEnum } from 'src/roles/roles.enum';
import { SettingsService } from 'src/settings/settings.service';
import { SftpService } from 'src/sftp/sftp.service';
import { CustomLogger } from 'src/utils/custom-logger';
import { DataSource } from 'typeorm';
import { hojeEmBrasilia } from '../novo-remessa/service/proximo-pagamento.utils';
import { TransferenciaCalculoService } from './transferencia-calculo.service';
import { PreparoRegistro, TransferenciaArrecadacaoRepository, TransferenciaEnviando } from './transferencia-arrecadacao.repository';
import { CONTAS_TRANSFERENCIA, DiferencaAprovacao, diferencasDeAprovacao, isContaPlaceholder } from './transferencia-arrecadacao.utils';
import { montarCnabTransferencia } from './transferencia-cnab.utils';

/** Roles that may approve, whatever screen access was granted (ARR-31). */
const PODEM_APROVAR = [RoleEnum.master, RoleEnum.master_ti];

export interface Aprovador {
  userId: number;
  roleId: number;
}

type ResultadoTransacao =
  | { tipo: 'enviando'; nsa: number; transferencias: TransferenciaEnviando[]; dataPagamento: string }
  | { tipo: 'mudou'; diferencas: DiferencaAprovacao[] };

/** Approves a prepared transfer and sends its remessa (ARR-23..33, ARR-49, ARR-53). */
@Injectable()
export class TransferenciaAprovacaoService {
  private readonly logger = new CustomLogger(TransferenciaAprovacaoService.name, { timestamp: true });

  constructor(
    private readonly dataSource: DataSource,
    private readonly repository: TransferenciaArrecadacaoRepository,
    private readonly calculoService: TransferenciaCalculoService,
    private readonly settingsService: SettingsService,
    private readonly sftpService: SftpService,
    private readonly configService: ConfigService<AllConfigType>,
  ) {}

  async aprovar(preparoId: number, aprovador: Aprovador, hoje: string = hojeEmBrasilia()): Promise<PreparoRegistro | null> {
    if (!PODEM_APROVAR.includes(aprovador.roleId)) {
      throw new HttpException({ error: 'Só Admin Master ou Admin Master TI podem aprovar a transferência.' }, HttpStatus.FORBIDDEN);
    }
    const isTeste = Boolean(this.configService.get('sftp.remessaModoTeste', { infer: true }));

    // Transaction A: everything up to `enviando` commits before the file leaves (ARR-53).
    const resultado = await this.dataSource.transaction(async (manager): Promise<ResultadoTransacao> => {
      const preparo = await this.repository.travarPreparo(manager, preparoId);
      if (!preparo) {
        throw new HttpException({ error: 'Preparo não encontrado.' }, HttpStatus.NOT_FOUND);
      }
      if (preparo.situacao !== 'aguardandoAprovacao') {
        throw new HttpException({ error: `O preparo está ${preparo.situacao} e não pode ser aprovado.` }, HttpStatus.CONFLICT);
      }
      const arrecadacao = await this.repository.pagadorArrecadacao();
      if (!arrecadacao || isContaPlaceholder(arrecadacao.conta)) {
        throw new HttpException({ error: 'A conta Arrecadação ainda não tem os dados bancários cadastrados.' }, HttpStatus.UNPROCESSABLE_ENTITY);
      }
      if (preparo.dataPagamento < hoje) {
        throw new HttpException(
          { error: `A data de pagamento do ciclo (${preparo.dataPagamento}) já passou; prepare de novo para levar a diferença ao próximo ciclo.` },
          HttpStatus.UNPROCESSABLE_ENTITY,
        );
      }

      const preparado = (await this.repository.preparoPorId(preparoId))?.transferencias ?? [];
      const { contas } = await this.calculoService.calcular(preparo.cicloInicio, hoje);
      const diferencas = diferencasDeAprovacao(
        preparado.map((t) => ({ conta: t.conta, centavos: t.valorCentavos })),
        CONTAS_TRANSFERENCIA.map((conta) => ({ conta, centavos: contas[conta].aTransferir })),
      );
      if (diferencas.length > 0) {
        await this.repository.cancelar(preparoId, 'Valores mudaram desde o preparo; prepare de novo.', manager);
        return { tipo: 'mudou', diferencas };
      }

      await manager.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, ['cnab-nsa']);
      const nsa = await this.settingsService.getNextNSA(isTeste);
      const transferencias = await this.repository.marcarEnviando(manager, preparoId, { nsa, aprovadoPor: aprovador.userId });
      return { tipo: 'enviando', nsa, transferencias, dataPagamento: preparo.dataPagamento };
    });

    if (resultado.tipo === 'mudou') {
      throw new HttpException(
        { error: 'Os valores mudaram desde o preparo. O preparo foi cancelado; prepare de novo.', diferencas: resultado.diferencas },
        HttpStatus.CONFLICT,
      );
    }
    this.logger.log(`Transferência Arrecadação: preparo ${preparoId} aprovado por ${aprovador.userId}, NSA ${resultado.nsa}.`);

    let conteudo: string;
    try {
      conteudo = await this.montarArquivo(resultado.transferencias, resultado.nsa, resultado.dataPagamento, isTeste);
    } catch (error) {
      this.logger.error(`Falha ao montar a remessa da transferência ${preparoId} (NSA ${resultado.nsa}): ${(error as Error)?.message}`, (error as Error)?.stack);
      await this.repository.marcarErroEnvio(preparoId);
      throw new HttpException({ error: 'Não foi possível gerar o arquivo da transferência.' }, HttpStatus.INTERNAL_SERVER_ERROR);
    }

    let caminho: string;
    try {
      caminho = await this.sftpService.enviarRemessaOuFalhar(conteudo);
    } catch (error) {
      this.logger.error(`Falha ao enviar a remessa da transferência ${preparoId} (NSA ${resultado.nsa}): ${(error as Error)?.message}`, (error as Error)?.stack);
      await this.repository.marcarErroEnvio(preparoId);
      throw new HttpException({ error: 'O SFTP não confirmou o envio da transferência.' }, HttpStatus.BAD_GATEWAY);
    }

    await this.repository.marcarEnviado(preparoId, caminho.split('/').pop() ?? caminho);
    this.logger.log(`Transferência Arrecadação: preparo ${preparoId} enviado em ${caminho}.`);
    return this.repository.preparoPorId(preparoId);
  }

  private async montarArquivo(transferencias: TransferenciaEnviando[], nsa: number, dataPagamento: string, isTeste: boolean): Promise<string> {
    const origem = await this.repository.pagadorArrecadacao();
    if (!origem) throw new Error('Pagador Arrecadação não encontrado.');
    const pagadores = await this.repository.pagadores(transferencias.map((t) => t.pagadorDestinoId));
    const destinos = transferencias.map((t) => {
      const pagador = pagadores.find((p) => p.id === t.pagadorDestinoId);
      if (!pagador) throw new Error(`Pagador de destino ${t.pagadorDestinoId} não encontrado.`);
      return { pagador, valorCentavos: t.valorCentavos, numeroDocumento: t.numeroDocumento };
    });
    return montarCnabTransferencia({ origem, destinos, nsa, dataGeracao: new Date(), dataVencimento: dataPagamento, isTeste });
  }
}
