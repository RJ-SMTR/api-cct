import { Module } from '@nestjs/common';
import { BigqueryService } from './bigquery.service';
import { ConfigModule } from '@nestjs/config';
import { BigqueryOrdemPagamentoService } from './services/bigquery-ordem-pagamento.service';
import { BigqueryOrdemPagamentoRepository } from './repositories/bigquery-ordem-pagamento.repository';
import { SettingsModule } from 'src/settings/settings.module';
import { BigqueryTransacaoService } from './services/bigquery-transacao.service';
import { BigqueryTransacaoRepository } from './repositories/bigquery-transacao.repository';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BigqueryTransacaoDiario } from './entities/transaca-diario.entity';
import { BigqueryOrdemPagamentoGuardadorRepository } from './repositories/bigquery-ordem-pagamento-guardador.repository';
import { BigqueryOrdemEntidadeService } from './services/bigquery-ordem-entidade.service';

@Module({
  imports: [ConfigModule, SettingsModule, TypeOrmModule.forFeature([BigqueryTransacaoDiario])],
  providers: [
    BigqueryService,
    BigqueryOrdemPagamentoService,
    BigqueryOrdemPagamentoRepository,
    BigqueryOrdemPagamentoGuardadorRepository,
    BigqueryOrdemEntidadeService,
    BigqueryTransacaoRepository,
    BigqueryTransacaoService,
  ],
  exports: [
    BigqueryService,
    BigqueryOrdemPagamentoRepository,
    BigqueryOrdemPagamentoGuardadorRepository,
    BigqueryOrdemEntidadeService,
    BigqueryOrdemPagamentoService,
    BigqueryTransacaoRepository,
    BigqueryTransacaoService,
  ],
})
export class BigqueryModule { }
