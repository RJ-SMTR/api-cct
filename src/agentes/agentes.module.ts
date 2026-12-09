import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BigqueryModule } from 'src/bigquery/bigquery.module';
import { MailHistoryModule } from 'src/mail-history/mail-history.module';
import { SettingsModule } from 'src/settings/settings.module';
import { User } from 'src/users/entities/user.entity';
import { PagamentosIndevidosGuardadoresService } from 'src/pagamento_indevido/service/pagamentos-indevidos-guardadores.service';
import { UsersModule } from 'src/users/users.module';
import { AgentesController } from './agentes.controller';
import { AgentesBigqueryRepository } from './agentes-bigquery.repository';
import { AgentesRepository } from './agentes.repository';
import { AgentesSyncService } from './agentes-sync.service';
import { AgentesService } from './agentes.service';
import { ImportacaoDadosBancariosService } from './dados-bancarios/importacao-dados-bancarios.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([User]),
    BigqueryModule,
    UsersModule,
    MailHistoryModule,
    SettingsModule,
  ],
  controllers: [AgentesController],
  providers: [
    AgentesService,
    AgentesRepository,
    AgentesBigqueryRepository,
    AgentesSyncService,
    PagamentosIndevidosGuardadoresService,
    ImportacaoDadosBancariosService,
  ],
  exports: [AgentesSyncService],
})
export class AgentesModule { }
