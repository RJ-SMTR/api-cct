import { Injectable } from '@nestjs/common';
import { BigqueryService, BigquerySource } from '../bigquery.service';
import { BigqueryOrdemEntidadeDia } from '../utils/ordem-entidade-dia.mapper';

/** Tabela lida quando `BQ_ORDEM_ENTIDADE_TABELA` não está definida (ambiente de desenvolvimento do BigQuery). */
export const TABELA_ORDEM_ENTIDADE_PADRAO = 'rj-smtr-dev.projeto_app_cct.ordem_pagamento_entidade_dia';

const NOME_TABELA_VALIDO = /^[\w-]+\.[\w-]+\.[\w-]+$/;

/** Nome `projeto.dataset.tabela` da tabela de ordens por entidade; recusa qualquer coisa que não seja só esse formato. */
export function nomeTabelaOrdemEntidade(configurado?: string | null): string {
  const nome = (configurado ?? '').trim() || TABELA_ORDEM_ENTIDADE_PADRAO;
  if (!NOME_TABELA_VALIDO.test(nome)) {
    throw new Error(`BQ_ORDEM_ENTIDADE_TABELA inválida: use projeto.dataset.tabela (recebido "${nome}")`);
  }
  return nome;
}

const dia = (data: Date) => data.toISOString().slice(0, 10);

@Injectable()
export class BigqueryOrdemEntidadeService {
  constructor(private readonly bigqueryService: BigqueryService) {}

  /** Só leitura (`SELECT`). Linhas com `data_ordem` na janela e `valor_repasse_liquido` maior que zero. */
  public async findMany(startDate: Date, endDate: Date): Promise<BigqueryOrdemEntidadeDia[]> {
    const tabela = nomeTabelaOrdemEntidade(process.env.BQ_ORDEM_ENTIDADE_TABELA);
    const query = `
      SELECT
        CAST(data_ordem AS STRING) AS dataOrdem,
        id_ordem_pagamento_entidade_dia AS id,
        CAST(cnpj_entidade AS STRING) AS cnpjEntidade,
        valor_repasse_liquido AS valorRepasseLiquido
      FROM \`${tabela}\`
      WHERE data_ordem BETWEEN '${dia(startDate)}' AND '${dia(endDate)}'
        AND valor_repasse_liquido > 0
      ORDER BY data_ordem ASC, id ASC
    `;
    const linhas = await this.bigqueryService.query(BigquerySource.smtr, query);
    return linhas.map((l: any) => ({ ...l, valorRepasseLiquido: Number(l.valorRepasseLiquido?.toString?.() ?? l.valorRepasseLiquido) }));
  }
}
