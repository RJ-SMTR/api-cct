import { SftpService } from 'src/sftp/sftp.service';
import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CronJob, CronJobParameters } from 'cron';
import { AgentesSyncService } from 'src/agentes/agentes-sync.service';
import { AntifraudService } from 'src/antifraud/antifraud.service';
import { HeaderName } from 'src/cnab/enums/pagamento/header-arquivo-status.enum';
import { PagamentoConsorcioService } from 'src/cnab/novo-remessa/service/pagamento-consorcio.service';
import { RemessaService } from 'src/cnab/novo-remessa/service/remessa.service';
import { RetornoService } from 'src/cnab/novo-remessa/service/retorno.service';
import {
  isSaturday,
  isSunday,
  isTuesday,
  nextMonday,
  nextTuesday,
  startOfDay,
  subDays,
} from 'date-fns';
import { CnabService } from 'src/cnab/cnab.service';
import { CONSORCIOS_E_MODAIS_SINCRONIZADOS, OrdemPagamentoService } from 'src/cnab/novo-remessa/service/ordem-pagamento.service';
import { InviteStatus } from 'src/mail-history-statuses/entities/mail-history-status.entity';
import { InviteStatusEnum } from 'src/mail-history-statuses/mail-history-status.enum';
import { MailHistory } from 'src/mail-history/entities/mail-history.entity';
import { MailHistoryService } from 'src/mail-history/mail-history.service';
import { MailService } from 'src/mail/mail.service';
import { appSettings } from 'src/settings/app.settings';
import { cnabSettings } from 'src/settings/cnab.settings';
import { SettingEntity } from 'src/settings/entities/setting.entity';
import { ISettingData } from 'src/settings/interfaces/setting-data.interface';
import { SettingsService } from 'src/settings/settings.service';
import { User } from 'src/users/entities/user.entity';
import { UsersService } from 'src/users/users.service';
import { CustomLogger } from 'src/utils/custom-logger';
import { OrdemPagamentoAgrupadoService } from '../cnab/novo-remessa/service/ordem-pagamento-agrupado.service';
import { AllPagadorDict } from '../cnab/interfaces/pagamento/all-pagador-dict.interface';
import { DistributedLockService } from '../cnab/novo-remessa/service/distributed-lock.service';
import { nextFriday, nextThursday, previousFriday, isFriday, isThursday } from 'date-fns';
import { BigqueryTransacaoService } from 'src/bigquery/services/bigquery-transacao.service';
import { formatDateISODate } from 'src/utils/date-utils';
import { TransferenciaPreparoService } from 'src/cnab/transferencia-arrecadacao/transferencia-preparo.service';

/**
 * Enum CronJobServicesJobs
 */
export enum CronJobsEnum {
  bulkSendInvites = 'bulkSendInvites',
  bulkSendInvitesFixedTime = 'bulkSendInvitesFixedTime',
  sendReport = 'sendReport',
  pollDb = 'pollDb',
  bulkResendInvites = 'bulkResendInvites',
  updateRetorno = 'updateRetorno',
  updateExtrato = 'updateExtrato',
  generateRemessaVLT = 'generateRemessaVLT',
  generateRemessaEmpresa = 'generateRemessaEmpresa',
  generateRemessaVanzeiros = 'generateRemessaVanzeiros',
  generateRemessaLancamento = 'generateRemessaLancamento',
  sincronizarEAgruparOrdensPagamento = 'sincronizarEAgruparOrdensPagamento',
  sincronizarTransacoesBq = 'sincronizarTransacoesBq',
  backupSftp = 'backupSftp',
  sendAdminFraudAlert = 'sendAdminFraudAlert',
  syncWeeklyAgentUsers = 'syncWeeklyAgentUsers',
  syncWeeklyAgentUsers2 = 'syncWeeklyAgentUsers2',
  sincronizarEAgruparOrdensPagamentoGuardador = 'sincronizarEAgruparOrdensPagamentoGuardador',
  transferenciaArrecadacao = 'transferenciaArrecadacao',
}
interface ICronJob {
  name: string;
  cronJobParameters: CronJobParameters;
}

interface ICronJobSetting {
  setting: ISettingData;
  cronJob: CronJobsEnum;
  isEnabledFlag?: ISettingData;
}

/**
 * CronJob tasks and management
 */
@Injectable()
export class CronJobsService {

  private logger = new CustomLogger(CronJobsService.name, { timestamp: true });

  public jobsConfig: ICronJob[] = [];

  private static readonly MODAIS = ['STPC', 'STPL', 'TEC'];
  private static readonly CONSORCIOS = ['VLT', 'Intersul', 'Transcarioca', 'Internorte', 'MobiRio', 'Santa Cruz', 'MOBI-Rio BUM', 'TUSE', 'GTU', 'JAE'];

  constructor(
    private configService: ConfigService,
    private settingsService: SettingsService,
    private schedulerRegistry: SchedulerRegistry,
    private antifraudService: AntifraudService,
    private mailService: MailService,
    private mailHistoryService: MailHistoryService,
    private usersService: UsersService,
    private cnabService: CnabService,
    private ordemPagamentoAgrupadoService: OrdemPagamentoAgrupadoService,
    private remessaService: RemessaService,
    private retornoService: RetornoService,
    private sftpService: SftpService,
    private ordemPagamentoService: OrdemPagamentoService,
    private bigQueryTransacaoService: BigqueryTransacaoService,
    private distributedLockService: DistributedLockService,
    private agentesSyncService: AgentesSyncService,
    private pagamentoConsorcioService: PagamentoConsorcioService,
    private transferenciaPreparoService: TransferenciaPreparoService,
  ) { }

  onModuleInit() {
    void this.sincronizarEAgruparOrdensPagamento();
    this.onModuleLoad().catch((error: Error) => {
      throw error;
    });
  }

  async onModuleLoad() {   
    const THIS_CLASS_WITH_METHOD = 'CronJobsService.onModuleLoad';
    this.jobsConfig.push(
      {
        /**
         * Job interno.
         * NÃO REMOVER ESTE JOB, É ÚTIL PARA ALTERAR OS CRONJOBS EM CASO DE URGÊNCIA
         */
        name: CronJobsEnum.pollDb,
        cronJobParameters: {
          // cronjob: * * * * - A cada minuto
          cronTime: (await this.settingsService.getOneBySettingData(appSettings.any__poll_db_cronjob, true, THIS_CLASS_WITH_METHOD)).getValueAsString(),
          onTick: async () => await this.pollDb(),
        },
      },
      {
        /**
         * Atualizar Retorno - Leitura dos Arquivos Retorno do Banco CEF para CCT - todo dia, a cada 30m
         *
         * Não executa quando gerar o remessa.
         */
        name: CronJobsEnum.updateRetorno,
        cronJobParameters: {
          cronTime: '*/30 * * * *', //  Every 30 min
          onTick: async () => {
            await this.retornoExec();
          },
        },
      },
      {
        /**
         * Atualizar Extrato - Leitura dos Arquivos de Extrato Retorno do Banco CEF para CCT - todo dia
         *
         * Não executa quando gerar o remessa.
         */
        name: CronJobsEnum.updateExtrato,
        cronJobParameters: {
          cronTime: '*/30 * * * *', //  Every 30 min
          onTick: async () => {
            await this.readRetornoExtrato();
          },
        },
      },
      {
        /**
         * Sincroniza diariamente novos agentes e associações a partir do BigQuery.
         */
        name: CronJobsEnum.syncWeeklyAgentUsers,
        cronJobParameters: {
          cronTime: '0 10 * * *', // Every day, 10:00 UTC = 07:00 BRT (GMT-3)
          onTick: async () => await this.syncWeeklyAgentUsers(),
        }
      },
      {
        /**
         * Sincroniza diariamente novos agentes e associações a partir do BigQuery.
         */
        name: CronJobsEnum.syncWeeklyAgentUsers2,
        cronJobParameters: {
          cronTime: '0 22 * * *', // Every day, 22:00 UTC = 19:00 BRT (GMT-3)
          onTick: async () => await this.syncWeeklyAgentUsers(),
        }
      },
      {
        /**
         * Envio de Relatório Estatística dos Dados - todo dia, 06:00 - 06:01
         *
         * NÃO DESABILITAR ENVIO DE REPORT - Every day, 09:00 GMT = 06:00 BRT (GMT-3)
         *
         * Envio relatório estatística
         */
        name: CronJobsEnum.sendReport,
        cronJobParameters: {
          cronTime: (await this.settingsService.getOneBySettingData(appSettings.any__mail_report_cronjob,
            true, THIS_CLASS_WITH_METHOD)).getValueAsString(),
          onTick: async () => await this.sendStatusReport(),
        },
      },
      {
        /**
         * Gerar arquivo remessa do Consórcio VLT - 2a-6a, 08:00, duração: 15 min       
         *
         * Gerar remessa VLT
         */
        name: CronJobsEnum.generateRemessaVLT,
        cronJobParameters: {
          cronTime: '0 12 * * *', // Every day, 12:00 GMT = 9:00 BRT (GMT-3)
          onTick: () => {
            const today = new Date();
            if (isSaturday(today) || isSunday(today)) {
              return;
            }
          },
        },
      },
      {
        /**
         * Gerar arquivo remessa dos vanzeiros - toda 6a, 10:00, duração: 15 min         
         *
         * Gerar remessa vanzeiros
         */
        name: CronJobsEnum.generateRemessaVanzeiros,
        cronJobParameters: {
          cronTime: '0 13 * * FRI', // Rodar todas as sextas 13:00 GMT = 10:00 BRT (GMT-3)
          onTick: async () => {
            // await this.remessaModalExec(); 
          },
        },
      },
      {
        /**
         * Gerar arquivo Remessa dos Consórcios - toda 6a
         *
         * Gerar remessa consórcios
         */
        name: CronJobsEnum.generateRemessaEmpresa,
        cronJobParameters: {
          cronTime: '0 12 * * FRI', // Rodar todas as sextas 12:00 GMT = 09:00 BRT (GMT-3)
          onTick: async () => {
            // await this.remessaConsorciosExec();
          },
        },
      },
      {
        /**
         * Reenvio de E-mail para Vanzeiros - 1 aceso ou Cadastro de Contas Bancárias - dia 15 de cada mês, 11:45, duração: 5 min
         *
         * Reenvio de emails para vanzeiros
         */
        name: CronJobsEnum.bulkResendInvites,
        cronJobParameters: {
          cronTime: '45 14 15 * *', // Day 15, 14:45 GMT = 11:45 BRT (GMT-3)
          onTick: async () => await this.bulkResendInvites(),
        },
      },
      {
        /**
         * Envio do E-mail - Convite para o usuário realizar o 1o acesso no Sistema CCT - todo dia, 20:30, duração: 5 min
         *
         * 20:30 BRT (GMT-3) = 23:30 GMT (10PM)
         */
        name: CronJobsEnum.bulkSendInvites,
        cronJobParameters: {
          cronTime: (await this.settingsService.getOneBySettingData(appSettings.any__mail_invite_cronjob, true, THIS_CLASS_WITH_METHOD)).getValueAsString(),
          onTick: async () => await this.bulkSendInvites(),
        },
      },
      {
        /**
         * Envio do E-mail - Convite para o usuário realizar o 1o acesso no Sistema CCT - todo dia, 07:30, duração: 5 min
         *
         * 07:30 BRT (GMT-3) = 10:30 GMT (10AM)
         */
        name: CronJobsEnum.bulkSendInvitesFixedTime,
        cronJobParameters: {
          cronTime: '30 10 * * *',
          onTick: async () => await this.bulkSendInvites(),
        },
      },
      {
        /**
         * Sincroniza e agrupa ordens de pagamento.
         * */
        name: CronJobsEnum.sincronizarEAgruparOrdensPagamento,
        cronJobParameters: {
          cronTime: "0 9-21 * * *", // 06:00 BRT (GMT-3) = 09:00 GMT, 18:00 BRT (GMT-3) = 21:00 GMT
          onTick: async () => await this.sincronizarEAgruparOrdensPagamento(),
        },
      },
      {
        /**
         * Sincroniza e agrupa ordens de pagamento.
         * */
        name: CronJobsEnum.sincronizarEAgruparOrdensPagamentoGuardador,
        cronJobParameters: {
          cronTime: "0 9-21 * * *", // 06:00 BRT (GMT-3) = 09:00 GMT, 18:00 BRT (GMT-3) = 21:00 GMT
          onTick: async () => await this.sincronizarEAgruparOrdensPagamento(),
        },
      },
      {
        /**
         *
         * Atualizar Backup do SFTP - Leitura dos Arquivos do SFTP
         * 
         */
        name: CronJobsEnum.backupSftp,
        cronJobParameters: {
          cronTime: "0 23 * * *", //  Todo dia as 20:00 
          onTick: async () => {
            await this.fullBackup();
          },
        },
      },
      {
        /**
         * Envio de alerta antifraude.
         *
         * Segunda e quinta, 20:00 BRT (GMT-3) = 23:00 GMT
         */
        name: CronJobsEnum.sendAdminFraudAlert,
        cronJobParameters: {
          cronTime: (await this.settingsService.getOneBySettingData(
            appSettings.any__mail_admin_fraud_cronjob,
            true,
            THIS_CLASS_WITH_METHOD,
          )).getValueAsString(),
          onTick: async () => await this.sendAdminFraudAlert(),
        },
      },
      {
        /**
         * Prepara a transferência da conta Arrecadação para Bilhetagem e Rotativo (ADR 0026).
         * Só prepara: nada é enviado ao banco sem a aprovação na tela.
         *
         * Padrão: segunda e quinta, 19:00 BRT (GMT-3) = 22:00 GMT.
         */
        name: CronJobsEnum.transferenciaArrecadacao,
        cronJobParameters: {
          cronTime: (await this.settingsService.getOneBySettingData(
            appSettings.any__transferencia_arrecadacao_cronjob,
            true,
            THIS_CLASS_WITH_METHOD,
          )).getValueAsString(),
          onTick: async () => await this.transferenciaArrecadacao(),
        },
      },
      // {
      //   /**
      //    * Sincroniza transacoes do BQ.
      //    * */
      //   name: CronJobsEnum.sincronizarTransacoesBq,
      //   cronJobParameters: {
      //     cronTime: "0 12 * * *", // 07:00 BRT (GMT-3) = 10:00 GMT, 21:00 BRT (GMT-3) = 24:00 GMT
      //     onTick: async () => await this.sincronizarTransacoesBq(),
      //   },
      // }
    );

    /** NÃO COMENTE ISTO, É A GERAÇÃO DE JOBS */
    if (process.env.CRONJOBS != 'false') {
      for (const jobConfig of this.jobsConfig) {
        this.startCron(jobConfig);
        this.logger.log(`Tarefa agendada: ${jobConfig.name}, ${jobConfig.cronJobParameters.cronTime}`);
      }

    } else {
      this.logger.warn(`env->CRONJOBS = false. Cronjobs inativos.`);
    }
  }

  /**
   * Verifica se o ambiente é realmente produção, pois:
   * - É produção se .env -> nodeEnv = production, Banco -> settings.api_env = production
   * - É staging se .env -> nodeEnv = production, Banco -> settings.api_env = staging
   */
  public async getIsProd(method?: string) {
    const apiEnv = await this.settingsService.getOneBySettingData(appSettings.any__api_env);
    const nodeEnv = this.configService.getOrThrow('app.nodeEnv', { infer: true });
    const isProd = nodeEnv === 'production' && apiEnv.getValueAsString() === 'production';
    if (method !== undefined && !isProd) {
      this.logger.log(`Tarefa ignorada pois a variável 'nodeEnv' e no banco o 'production' não estão definidos para 'production' (nodeEnv: ${nodeEnv}, settings.api_env: ${apiEnv.getValueAsString()})`, method);
    }
    return isProd;
  }

  /**
   * Verifica se os cornjobs de envio de CNAB estão ativos no banco de dados.
   */
  async getIsCnabJobEnabled(method?: string) {
    const cnabJobEnabled = await this.settingsService.getOneBySettingData(cnabSettings.any__cnab_jobs_enabled);
    if (method !== undefined && !cnabJobEnabled.getValueAsBoolean()) {
      this.logger.log(`Tarefa ignorada pois está desabilitada em ${cnabSettings.any__cnab_jobs_enabled.name}`, method);
    }
    return cnabJobEnabled.getValueAsBoolean();
  }

  startCron(jobConfig: ICronJob) {
    const job = new CronJob(jobConfig.cronJobParameters);
    this.schedulerRegistry.addCronJob(jobConfig.name, job);
    job.start();
  }


  deleteCron(jobName: string) {
    this.schedulerRegistry.deleteCronJob(jobName);
  }

  async bulkSendInvites() {
    const METHOD = this.bulkSendInvites.name;
    try {
      const activateAutoSendInvite = await this.settingsService.findOneBySettingData(appSettings.any__activate_auto_send_invite);
      if (!activateAutoSendInvite) {
        this.logger.log(`Tarefa cancelada pois 'setting.${appSettings.any__activate_auto_send_invite.name}' ` + ' não foi encontrado no banco.', METHOD);
        return;
      } else if (activateAutoSendInvite.getValueAsBoolean() === false) {
        this.logger.log(`Tarefa cancelada pois 'setting.${appSettings.any__activate_auto_send_invite.name}' = 'false'.` + ` Para ativar, altere na tabela 'setting'`, METHOD);
        return;
      }

      // get data
      const sentToday = (await this.mailHistoryService.findSentToday()) || [];
      const unsent = (await this.mailHistoryService.findUnsent()) || [];
      const remainingQuota = await this.mailHistoryService.getRemainingQuota();
      const dailyQuota = () => this.configService.getOrThrow('mail.dailyQuota');

      this.logger.log(`Iniciando tarefa - a enviar: ${unsent.length},enviado: ${sentToday.length}/${dailyQuota()},falta enviar: ${remainingQuota}`, METHOD);
      for (let i = 0; i < remainingQuota && i < unsent.length; i++) {
        const invite = new MailHistory(unsent[i]);

        const user = await this.usersService.findOne({ id: invite.user.id });

        // User mail error
        if (!user?.email) {
          this.logger.error(`Usuário não tem email válido (${user?.email}), este email não será enviado.`, METHOD);
          invite.setInviteError({
            httpErrorCode: HttpStatus.UNPROCESSABLE_ENTITY,
            smtpErrorCode: null,
          });
          invite.sentAt = null;
          invite.failedAt = new Date(Date.now());
          await this.mailHistoryService.update(
            invite.id,
            {
              httpErrorCode: invite.httpErrorCode,
              smtpErrorCode: invite.smtpErrorCode,
              sentAt: invite.sentAt,
              failedAt: invite.failedAt,
            },
            METHOD,
          );
          continue;
        }

        // Send mail
        try {
          const { mailSentInfo } = await this.mailService.sendConcludeRegistration({
            to: user.email,
            data: {
              hash: invite.hash,
              userName: user?.fullName as string,
              roleId: user?.role?.id,
            },
          });

          // Success
          if (mailSentInfo.success === true) {
            invite.setInviteError({
              httpErrorCode: null,
              smtpErrorCode: null,
            });
            invite.setInviteStatus(InviteStatusEnum.sent);
            invite.sentAt = new Date(Date.now());
            invite.failedAt = null;
            await this.mailHistoryService.update(
              invite.id,
              {
                inviteStatus: invite.inviteStatus,
                httpErrorCode: invite.httpErrorCode,
                smtpErrorCode: invite.smtpErrorCode,
                sentAt: invite.sentAt,
                failedAt: invite.failedAt,
              },
              METHOD,
            );
            this.logger.log('Email enviado com sucesso.', METHOD);
          }

          // SMTP error
          else {
            this.logger.error(`Email enviado retornou erro. - mailSentInfo: ${mailSentInfo}`, new Error().stack, METHOD);
            invite.setInviteError({
              httpErrorCode: HttpStatus.INTERNAL_SERVER_ERROR,
              smtpErrorCode: mailSentInfo.response.code,
            });
            invite.sentAt = null;
            invite.failedAt = new Date(Date.now());
            await this.mailHistoryService.update(
              invite.id,
              {
                httpErrorCode: invite.httpErrorCode,
                smtpErrorCode: invite.smtpErrorCode,
                sentAt: invite.sentAt,
                failedAt: invite.failedAt,
              },
              METHOD,
            );
          }

          // API error
        } catch (httpException) {
          this.logger.error('Email falhou ao enviar.', httpException.stack, METHOD);
          invite.httpErrorCode = httpException.statusCode;
          invite.setInviteError({
            httpErrorCode: HttpStatus.INTERNAL_SERVER_ERROR,
            smtpErrorCode: null,
          });
          invite.sentAt = null;
          invite.failedAt = new Date(Date.now());
          await this.mailHistoryService.update(
            invite.id,
            {
              httpErrorCode: invite.httpErrorCode,
              smtpErrorCode: invite.smtpErrorCode,
              sentAt: invite.sentAt,
              failedAt: invite.failedAt,
            },
            METHOD,
          );
        }
      }
      if (unsent.length == 0 || remainingQuota == 0) {
        const reasons: string[] = [...(unsent.length == 0 ? ['no mails to sent'] : []), ...(remainingQuota == 0 ? ['no remaining quota'] : [])];
        this.logger.log(`Tarefa cancelada pois ${reasons.join(' e ')}`, METHOD);
      } else {
        this.logger.log('Tarefa finalizada com sucesso.', METHOD);
      }
    } catch (error) {
      this.logger.error('Erro ao executar tarefa.', error?.stack, METHOD);
    }
  }

  async syncWeeklyAgentUsers() {
    const METHOD = this.syncWeeklyAgentUsers.name;
    try {
      this.logger.log('Iniciando sincronização semanal de agentes.', METHOD);
      const result = await this.agentesSyncService.syncWeeklyAgentUsers();
      this.logger.log(
        `Sincronização semanal de agentes finalizada: ${JSON.stringify(result)}`,
        METHOD,
      );
      return result;
    } catch (error) {
      this.logger.error('Erro ao executar sincronização semanal de agentes.', error?.stack, METHOD);
      throw error;
    }
  }

  async sendStatusReport() {
    const METHOD = this.sendStatusReport.name;
    try {
      if (!(await this.getIsProd(METHOD))) {
        return;
      }
      await this.mailService.runStatusReportJob(this.logger, METHOD);
    } catch (error) {
      this.logger.error('Erro ao executar tarefa.', error?.stack, METHOD);
    }
  }

  async pollDb() {
    const METHOD = this.pollDb.name;
    try {
      const settingPollDbActive = await this.settingsService.findOneBySettingData(appSettings.any__poll_db_enabled);
      if (!settingPollDbActive) {
        this.logger.error(`Tarefa cancelada pois 'setting.${appSettings.any__poll_db_enabled.name}' não foi encontrado no banco.`, new Error().stack, METHOD);
        return;
      }
      if (!settingPollDbActive.getValueAsBoolean()) {
        return;
      }

      const cronjobSettings: ICronJobSetting[] = [
        {
          setting: appSettings.any__poll_db_cronjob,
          cronJob: CronJobsEnum.pollDb,
        },
        {
          setting: appSettings.any__mail_invite_cronjob,
          cronJob: CronJobsEnum.bulkSendInvites,
        },
        {
          setting: appSettings.any__mail_report_cronjob,
          cronJob: CronJobsEnum.sendReport,
        },
        {
          setting: appSettings.any__mail_admin_fraud_cronjob,
          cronJob: CronJobsEnum.sendAdminFraudAlert,
        },
        {
          setting: appSettings.any__transferencia_arrecadacao_cronjob,
          cronJob: CronJobsEnum.transferenciaArrecadacao,
        },
      ];
      for (const setting of cronjobSettings) {
        await this.handleCronjobSettings(setting, METHOD);
      }
    } catch (error) {
      this.logger.error(`Erro ao executar tarefa.`, error?.stack, METHOD);
    }
  }

  async handleCronjobSettings(args: ICronJobSetting, thisMethod: string): Promise<boolean> {
    const { settingFound, isSettingValid } = await this.validateCronjobSetting(args, thisMethod);
    if (!settingFound || !isSettingValid) {
      return false;
    }
    const setting = settingFound.getValueAsString();
    const jobIndex = this.jobsConfig.findIndex((i) => i.name === args.cronJob);
    const job = this.jobsConfig[jobIndex];
    if (job.cronJobParameters.cronTime !== setting) {
      this.logger.log(`Alteração encontrada em` + ` setting.'${args.setting.name}': ` + `${job?.cronJobParameters.cronTime} --> ${setting}.`, thisMethod);
      job.cronJobParameters.cronTime = setting;
      this.jobsConfig[jobIndex] = job;
      this.deleteCron(job.name);
      this.startCron(job);
      this.logger.log(`Tarefa reagendada: ${job.name}, ${job.cronJobParameters.cronTime}`, thisMethod);
      return true;
    }
    return false;
  }

  async validateCronjobSetting(
    args: ICronJobSetting,
    thisMethod: string,
  ): Promise<{
    settingFound: SettingEntity | null;
    isEnabledSetting: SettingEntity | null;
    isSettingValid: boolean;
  }> {
    const settingFound = await this.settingsService.findOneBySettingData(args.setting);
    if (!settingFound) {
      return {
        settingFound: null,
        isEnabledSetting: null,
        isSettingValid: false,
      };
    }
    if (!args?.isEnabledFlag) {
      return {
        settingFound: settingFound,
        isEnabledSetting: null,
        isSettingValid: true,
      };
    }

    const isEnabledFlag = await this.settingsService.getOneBySettingData(args.isEnabledFlag, true, thisMethod);
    if (!isEnabledFlag.getValueAsBoolean()) {
      return {
        settingFound: settingFound,
        isEnabledSetting: isEnabledFlag,
        isSettingValid: false,
      };
    }

    return {
      settingFound: settingFound,
      isEnabledSetting: isEnabledFlag,
      isSettingValid: true,
    };
  }

  async bulkResendInvites(): Promise<HttpStatus> {
    const METHOD = this.bulkResendInvites.name;
    try {
      const notRegisteredUsers = await this.usersService.getNotRegisteredUsers();

      if (notRegisteredUsers.length === 0) {
        this.logger.log('Não há usuários para enviar, abortando...', METHOD);
        return HttpStatus.NOT_FOUND;
      }
      this.logger.log('Enviando emails específicos para ' + `${notRegisteredUsers.length} usuários não totalmente registrados`, METHOD);
      for (const user of notRegisteredUsers) {
        await this.resendInvite(user, METHOD);
      }
      return HttpStatus.OK;
    } catch (error) {
      this.logger.error(`Erro ao executar tarefa, abortando. - ${error}`, error?.stack, METHOD);
      return HttpStatus.INTERNAL_SERVER_ERROR;
    }
  }

  /** Prepares the Arrecadação transfer of the cycle that ended. Never approves, takes an NSA or sends a file. */
  async transferenciaArrecadacao() {
    const METHOD = this.transferenciaArrecadacao.name;
    try {
      const habilitado = await this.settingsService.getOneBySettingData(appSettings.any__transferencia_arrecadacao_job_habilitado, true, METHOD);
      if (!habilitado.getValueAsBoolean()) {
        this.logger.log(`Tarefa ignorada pois 'setting.${appSettings.any__transferencia_arrecadacao_job_habilitado.name}' = 'false'.`, METHOD);
        return;
      }
      await this.transferenciaPreparoService.prepararAutomatico();
    } catch (error) {
      this.logger.error('Erro ao preparar a transferência Arrecadação.', error?.stack, METHOD);
    }
  }

  async sendAdminFraudAlert() {
    const METHOD = this.sendAdminFraudAlert.name;
    try {
      await this.antifraudService.runAdminFraudAlertJob();
    } catch (error) {
      this.logger.error('Erro ao executar tarefa.', error?.stack, METHOD);
    }
  }

  async resendInvite(user: User, outerMethod: string) {
    const METHOD = `${outerMethod} > ${this.resendInvite.name}`;
    try {
      const mailSentInfo = await this.mailService.reSendEmailBank({
        to: user.email as string,
        data: {
          hash: user.aux_inviteHash as string,
          inviteStatus: user.aux_inviteStatus as InviteStatus,
        },
      });

      // Success
      if (mailSentInfo.success) {
        const inviteHash = user.aux_inviteHash as string | null;
        if (!inviteHash) {
          this.logger.warn('Email enviado, mas o hash do convite não foi encontrado para atualização.', METHOD);
          return;
        }
        const mailHistory = await this.mailHistoryService.findOne({
          hash: inviteHash,
        });
        if (!mailHistory) {
          this.logger.warn(`Email enviado, mas o convite não foi encontrado (hash: ${inviteHash}).`, METHOD);
          return;
        }
        this.logger.log(`Email enviado com sucesso para ${mailSentInfo.envelope.to}. (último envio: ${mailHistory.sentAt?.toISOString()})`, METHOD);
        await this.mailHistoryService.update(mailHistory.id, {
          sentAt: new Date(Date.now()),
        });
      } else {
        this.logger.error('Email enviado retornou erro.' + ` - mailSentInfo: ${JSON.stringify(mailSentInfo)}`, new Error().stack, METHOD);
      }
    } catch (httpException) {
      this.logger.error(`Erro ao executar tarefa, abortando. - ${httpException}`, httpException?.stack, METHOD);
    }
  }

  async readRetornoExtrato() {
    const METHOD = 'readRetornoExtrato';
    try {
      await this.cnabService.readRetornoExtrato();
      this.logger.log('Tarefa finalizada com sucesso.', METHOD);
    } catch (error) {
      this.logger.error(`Erro ao executar tarefa, abortando. - ${error}`, error?.stack, METHOD);
    }
  }

  private async geradorRemessaExec(dataInicio: Date, dataFim: Date, dataPagamento: Date,
    consorcios: string[], headerName: HeaderName, pagamentoUnico?: boolean) {
    // // Agrupa pagamentos        

    for (let index = 0; index < consorcios.length; index++) {
      if (pagamentoUnico) {
        await this.ordemPagamentoAgrupadoService.prepararPagamentoAgrupadosUnico(dataInicio,
           dataFim, dataPagamento, "cett", [consorcios[index]]);
      } else {
        await this.ordemPagamentoAgrupadoService.prepararPagamentoAgrupados(dataInicio,
          dataFim, dataPagamento, "contaBilhetagem", [consorcios[index]]);
      }
    }

    if (consorcios.length == 0) {
      await this.ordemPagamentoAgrupadoService.prepararPagamentoAgrupados(dataInicio, dataFim, dataPagamento, "contaRotativo", []);
    }

    await this.remessaService.prepararRemessa(dataInicio, dataFim, dataPagamento, consorcios, pagamentoUnico);

    // Gera o TXT
    const txt = await this.remessaService.gerarCnabText(headerName, pagamentoUnico, false, consorcios);
    //Envia para o SFTP
    await this.remessaService.enviarRemessa(txt, headerName);
  }

  async remessaPendenteExec(dtInicio: string, dtFim: string, dataPagamento?: string, idsFavorecidos?: string[]) {
    const today = new Date();
    const dataInicio = new Date(dtInicio);
    const dataFim = new Date(dtFim);
    await this.geradorRemessaPendenteExec(dataInicio, dataFim, dataPagamento ? new Date(dataPagamento) : today,
      HeaderName.MODAL, idsFavorecidos);
  }

  /** Group eligible guardador pendencies, prepare the CNAB and send it. */
  // Parameters are kept for the public API while group/prepare remains operationally disabled.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async pagamentoPendentesGuardadoresExec(dtInicio: string, dtFim: string, dataPagamento?: string) {
    // const dataInicio = new Date(dtInicio);
    // const dataPgto = dataPagamento ? new Date(dataPagamento) : new Date();

    // // Exclude the current normal payment cycle from never-paid candidates.
    // const limiteSeguro = this.getLimiteSeguroPendentes();
    // const dataFimSolicitada = new Date(dtFim);
    // const dataFim = dataFimSolicitada >= limiteSeguro ? subDays(limiteSeguro, 1) : dataFimSolicitada;
    // if (dataFim.getTime() !== dataFimSolicitada.getTime()) {
    //   this.logger.warn(`Pendentes guardador: dtFim ${dataFimSolicitada.toISOString()} alcançava o ciclo em curso (limite ${limiteSeguro.toISOString()}) - ajustado para ${dataFim.toISOString()}`);
    // }

    // this.logger.debug('iniciando o agrupamento pendente de guardador');
    // // Use the same payer as normal guardador payments.
    // await this.ordemPagamentoAgrupadoService.prepararPagamentoAgrupadosGuardadorPendentes(dataInicio, dataFim, dataPgto, 'contaRotativo');

    // // An empty consortium list selects guardadores; prepare parent histories for sending.
    // await this.remessaService.prepararRemessa(dataInicio, dataFim, dataPgto, [], false, true);

    const txt = await this.remessaService.gerarCnabText(HeaderName.GUARDADOR, undefined, true);

    await this.remessaService.enviarRemessa(txt, HeaderName.GUARDADOR);
  }

  // idsFavorecidos is kept for the public API while the filtering logic below stays disabled.
  private async geradorRemessaPendenteExec(dataInicio: Date, dataFimSolicitada: Date, dataPagamento: Date,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    headerName: HeaderName, idsFavorecidos?: string[]) {
    this.logger.debug('iniciando o agrupamento pendente')

    // // Exclude the current normal payment cycle from never-paid candidates.
    // const limiteSeguro = this.getLimiteSeguroPendentes();
    // const dataFim = dataFimSolicitada >= limiteSeguro ? subDays(limiteSeguro, 1) : dataFimSolicitada;
    // if (dataFim.getTime() !== dataFimSolicitada.getTime()) {
    //   this.logger.warn(`Pendentes consórcio: dtFim ${dataFimSolicitada.toISOString()} alcançava o ciclo em curso (limite ${limiteSeguro.toISOString()}) - ajustado para ${dataFim.toISOString()}`);
    // }

    // // AGRUPAR ORDENS POR INDIVIDUO
    // await this.ordemPagamentoAgrupadoService.prepararPagamentoAgrupadosPendentes(dataInicio, dataFim, dataPagamento, "contaBilhetagem", idsFavorecidos);

    // // Create bank details and prepare parent histories for sending.
    // await this.remessaService.prepararRemessa(dataInicio, dataFim, dataPagamento, ['STPC', 'STPL', 'TEC'], false, true, idsFavorecidos);

    // // Gera o TXT
    const txt = await this.remessaService.gerarCnabText(headerName, undefined, true);

    await this.remessaService.enviarRemessa(txt, headerName);    
  }


  
  async remessaModalExec(pagamentoUnico?: boolean, gratuidade?: boolean) {
    const today = new Date();

    // if (isTuesday(today)) {
    //   // Terça paga sexta, sábado, domingo e segunda; o dia atual (terça) fica de fora.
    //   subDaysInt = 4;
     
    // } else if (isFriday(today)) {
    //   subDaysInt = 3;
    // } else {
    //   return;
    // }

    const dataInicio = today;
    const dataFim = today;

    // const dataInicio = subDays(today, subDaysInt);
    // const dataFim = subDays(today, dataFimOffset);

    const consorcios = ['STPC', 'STPL', 'TEC'];
    if (gratuidade) {
      await this.geradorRemessaGratuidadeExec(dataInicio, dataFim, today, consorcios, HeaderName.MODAL);
      return;
    }
   // await this.limparAgrupamentos(dataInicio, dataFim, consorcios);
    await this.geradorRemessaExec(dataInicio, dataFim, today,
      consorcios, HeaderName.MODAL, pagamentoUnico);
  }

  /**
   * Remessa de gratuidade: agrupa com o pagador CETT usando ordem_pagamento.valorGratuidade
   * (vínculo em ordemPagamentoAgrupadoGratuidadeId), prepara, gera e envia o CNAB.
   * Não chama limparAgrupamentos, que apagaria os agrupamentos normais do intervalo.
   */
  private async geradorRemessaGratuidadeExec(dataInicio: Date, dataFim: Date, dataPagamento: Date,
    consorcios: string[], headerName: HeaderName) {
    for (const consorcio of consorcios) {
      await this.ordemPagamentoAgrupadoService.prepararPagamentoAgrupadosGratuidade(dataInicio, dataFim, dataPagamento, "cett", [consorcio]);
    }

    await this.remessaService.prepararRemessa(dataInicio, dataFim, dataPagamento, consorcios, false, false, undefined, true);

    const txt = await this.remessaService.gerarCnabText(headerName, false, false, consorcios, true);
    await this.remessaService.enviarRemessa(txt, headerName);
  }

  async remessaGuardadorExec(pagamentoUnico?: boolean) {
    const today = new Date();

    // if (isTuesday(today)) {
    //   subDaysInt = 4;
    // } else if (isFriday(today)) {
    //   subDaysInt = 3;
    // } else {
    //   return;
    // }

    // const dataInicio = subDays(today, subDaysInt);
    // const dataFim = subDays(today, 0);

    const dataInicio = today;
    const dataFim = today;
   // await this.limparAgrupamentos(dataInicio, dataFim, []);
    await this.geradorRemessaExec(dataInicio, dataFim, today, [], HeaderName.GUARDADOR, pagamentoUnico);
  }

  async limparAgrupamentos(dataInicio: Date, dataFim: Date, consorcios: string[]) {
    let ordensAgrupadas;
    if (consorcios.length > 0) {
      ordensAgrupadas = await this.ordemPagamentoService.findOrdensAgrupadas(dataInicio, dataFim, consorcios);
    } else {
      ordensAgrupadas = await this.ordemPagamentoService.findOrdensAgrupadasGuardador(dataInicio, dataFim);
    }

    const idsAgrupamentos =
      ordensAgrupadas.map(f => f.ordemPagamentoAgrupadoId)
        .join("','");

    if (idsAgrupamentos && idsAgrupamentos.trim() != '') {
      //exclui historico
      await this.ordemPagamentoAgrupadoService.excluirHistorico(idsAgrupamentos);
      //atualizar ordens
      if (consorcios.length > 0) {
        await this.ordemPagamentoService.removerAgrupamentos(consorcios, idsAgrupamentos);
      } else {
        await this.ordemPagamentoService.removerAgrupamentosGuardador(idsAgrupamentos);
      }
      //excluir ordens agrupadas
      await this.ordemPagamentoAgrupadoService.excluirOrdensAgrupadas(idsAgrupamentos);
    }
  }

  async remessaConsorciosExec() {
    const today = new Date();
    let subDaysInt = 0;

    if (isTuesday(today)) {
      subDaysInt = 4;
    } else if (isFriday(today)) {
      subDaysInt = 3;
    } else {
      return;
    }

    const dataInicio = subDays(today, subDaysInt);
    const dataFim = subDays(today, 1);

    //await this.limparAgrupamentos(dataInicio, dataFim, CronJobsService.CONSORCIOS);
    // Prepares through the service that applies the consortium discounts; never by the gross amount.
    await this.pagamentoConsorcioService.prepararPagamentos(dataInicio, dataFim);
    const txt = await this.pagamentoConsorcioService.gerarRemessa();
    await this.remessaService.enviarRemessa(txt, HeaderName.CONSORCIO);
  }

  async retornoExec() {
    const METHOD = 'retornoExec';
    let arq = true;
    let processados = 0;
    while (arq) {
      const txt = await this.retornoService.lerRetornoSftp();
      if (txt) {
        this.logger.log(`Processando arquivo de retorno: ${txt.name}`, METHOD);
        try {
          await this.retornoService.salvarRetorno({ name: txt?.name, content: txt?.content });
          processados++;
        } catch (err) {
          this.logger.error(`Erro ao processar retorno ${txt?.name} - ${err?.message}`, err?.stack, METHOD);
        }
      } else {
        arq = false;
      }
    }
    this.logger.log(`retornoExec finalizado - arquivos processados: ${processados}`, METHOD);
  }

  /**
   * Exclusive cutoff for never-paid orders. On Tuesday and Friday, protect
   * the previous cycle as well because its payment is due that day.
   * Failed attempts remain eligible without a date cutoff in the procedures.
   */
  private getLimiteSeguroPendentes(hoje: Date = new Date()): Date {
    // Calendar helpers preserve the time of day; compare local midnights.
    const hojeNormalizado = startOfDay(hoje);
    const cicloAtual = this.calcularPeriodoPagamento(hojeNormalizado);
    const dataInicioCicloAtual = startOfDay(cicloAtual.dataInicio);
    const primeiroDiaDoCiclo = dataInicioCicloAtual.getTime() === hojeNormalizado.getTime();
    const limiteLocal = primeiroDiaDoCiclo
      ? startOfDay(this.calcularPeriodoPagamento(subDays(dataInicioCicloAtual, 1)).dataInicio)
      : dataInicioCicloAtual;

    // Match the UTC date-only representation used by the callers.
    return new Date(formatDateISODate(limiteLocal));
  }

  private calcularPeriodoPagamento(today: Date = new Date()) {
    let dataInicio: Date;
    let dataFim: Date;
    let dataPagamento: Date;

    const dayOfWeek = today.getDay();
    const isFimDeSemanaEstendido = dayOfWeek === 5 || dayOfWeek === 6 || dayOfWeek === 0 || dayOfWeek === 1;

    if (isFimDeSemanaEstendido) {
      // Sexta a Segunda -> paga Terça
      dataInicio = isFriday(today) ? today : this.getPreviousFriday(today);
      dataFim = nextMonday(today);
      dataPagamento = nextTuesday(today);
    } else {
      // Terça a Quinta -> paga Sexta
      dataInicio = isTuesday(today) ? today : this.getPreviousTuesday(today);
      dataFim = nextThursday(today);
      dataPagamento = nextFriday(today);
    }

    return { dataInicio, dataFim, dataPagamento };
  }

  async executarSincronizacaoEAgrupamento(
    tipo: 'MODAL' | 'GUARDADOR'
  ) {
    const METHOD = tipo === 'MODAL'
      ? 'sincronizarEAgruparOrdensPagamento'
      : 'sincronizarEAgruparOrdensPagamentoGuardador';

    this.logger.log(`Tentando adquirir lock para execução da tarefa ${tipo}.`);
    const locked = await this.distributedLockService.acquireLock(METHOD);

    if (!locked) {
      this.logger.log(`Não foi possível adquirir o lock para a tarefa ${tipo}.`);
      return;
    }

    try {
      this.logger.log(`Lock adquirido para a tarefa ${tipo}.`);

      let { dataInicio, dataFim, dataPagamento } = this.calcularPeriodoPagamento();

      if (tipo === 'GUARDADOR') {
        const dataHoje = new Date("2026-10-16");
        dataInicio = dataHoje
        dataFim = dataHoje
        dataPagamento = dataHoje
      }     

      this.logger.log(
        `Iniciando sincronização das ordens de pagamento (${tipo}) do BigQuery. Data de Início: ${dataInicio.toISOString()}, Data Fim: ${dataFim.toISOString()}`,
        METHOD
      );

      if (tipo === 'MODAL') {
        await this.ordemPagamentoService.sincronizarOrdensPagamento(dataInicio, dataFim, CONSORCIOS_E_MODAIS_SINCRONIZADOS);
        // JAE vem de outra tabela do BigQuery; uma falha dele não pode impedir o agrupamento dos demais.
        try {
          await this.ordemPagamentoService.sincronizarOrdensEntidade(dataInicio, dataFim);
        } catch (error) {
          this.logger.error(`Erro ao sincronizar as ordens do JAE: ${error?.message}`, error?.stack, METHOD);
        }
      } else {
        await this.ordemPagamentoService.sincronizarOrdensPagamentoGuardador(dataInicio, dataFim);
      }

      this.logger.log('Sincronização finalizada. Iniciando agrupamento.', METHOD);

      const config = {
        MODAL: { pagadorKey: 'contaBilhetagem' as const, modais: CronJobsService.MODAIS },
        GUARDADOR: { pagadorKey: 'contaRotativo' as const, modais: [] as string[] }
      }[tipo];

      await this.ordemPagamentoAgrupadoService.prepararPagamentoAgrupados(
        dataInicio,
        dataFim,
        dataPagamento,
        config.pagadorKey as keyof AllPagadorDict,
        config.modais
      );

      this.logger.log('Tarefa finalizada com sucesso.', METHOD);
    } catch (error) {
      this.logger.error(`Erro ao executar tarefa ${tipo}, abortando. - ${error}`, error?.stack, METHOD);
    } finally {
      await this.distributedLockService.releaseLock(METHOD);
    }
  }

  // Métodos públicos viram wrappers - mantém compatibilidade com os cronjobs existentes
  async sincronizarEAgruparOrdensPagamento() {
    return this.executarSincronizacaoEAgrupamento('MODAL');
  }

  async sincronizarEAgruparOrdensPagamentoGuardador() {
    return this.executarSincronizacaoEAgrupamento('GUARDADOR');
  }

  async sincronizarTransacoesBq() {
    const METHOD = 'sincronizarTransacoesBq';
    this.logger.log('Tentando adquirir lock para execução da tarefa de sincronização das transações.');
    const locked = await this.distributedLockService.acquireLock(METHOD);
    if (locked) {
      try {
        this.logger.log('Lock adquirido para a tarefa de sincronização e agrupamento.');
        const today = startOfDay(new Date());

        await this.bigQueryTransacaoService.getAllTransacoes(today);

      } catch (error) {
        this.logger.error(`Erro ao executar tarefa, abortando. - ${error}`, error?.stack, METHOD);
      } finally {
        await this.distributedLockService.releaseLock(METHOD);
      }
    } else {
      this.logger.log('Não foi possível adquirir o lock para a tarefa de sincronização e agrupamento.');
    }
  }

  getNextThursday(date = new Date()) {
    if (isThursday(date)) {
      return new Date(date.toISOString().split('T')[0]);
    }
    return nextThursday(date);
  }

  getLastFriday(date = new Date()) {
    if (isFriday(date)) {
      return new Date(date.toISOString().split('T')[0]);
    }
    return previousFriday(date);
  }

  getNextFriday(date = new Date()) {
    return nextFriday(date);
  }

  getPreviousFriday(today: Date) {
    const dayOfWeek = today.getDay(); // 0 = domingo, 1 = segunda, ..., 6 = sábado
    // Calcula quantos dias voltar até a última sexta-feira
    const daysSinceFriday = (dayOfWeek + 2) % 7 || 7;
    const previousFriday = new Date(today);
    previousFriday.setDate(today.getDate() - daysSinceFriday);
    return previousFriday;
  }

  getPreviousTuesday(today: Date) {
    const dayOfWeek = today.getDay(); // 0 = domingo, 1 = segunda, ..., 6 = sábado
    // Calcula quantos dias voltar até a última terça-feira
    const daysSinceTuesday = (dayOfWeek + 5) % 7 || 7;
    const previousTuesday = new Date(today);
    previousTuesday.setDate(today.getDate() - daysSinceTuesday);
    return previousTuesday;
  }

  async fullBackup() {
    const METHOD = 'fullBackup';
    try {
      this.logger.log('Iniciando BACKUP selecionado do SFTP', METHOD);
      await this.sftpService.backupSelectedFoldersToGcs([
        '/backup/extrato/success/2026',
        '/backup/remessa/2026',
        '/backup/retorno/success/2026',
        '/enviados',
        '/retorno'
      ]);
      this.logger.log('BACKUP selecionado finalizado', METHOD);
    } catch (error) {
      this.logger.error(`Erro ao executar backup selecionado: ${error.message}`, error?.stack, METHOD);
    }
  }
}
