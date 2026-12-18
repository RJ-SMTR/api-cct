# api-cct

Memória evolutiva do projeto: o que sabemos, o que foi decidido e o que o trabalho futuro deve lembrar. Comandos e estrutura ficam em [PROJECT.md](PROJECT.md); dívidas técnicas ficam em [docs/TECH-DEBT.md](docs/TECH-DEBT.md).

## Language

Termos do domínio como o código os escreve. Itens marcados _(a confirmar)_ vêm só do código ou de diagramas e ainda não foram validados por pessoa do time. Revisado por Matthew em 2026-09-30.

### Origem dos pagamentos

**Bilhetagem**:
Nome do domínio de pagamento das ordens do transporte público; aparece em `ContaBilhetagem`, `TransacaoView` e na pasta `docs/bilhetagem`.

**Jaé**:
Sistema externo que gera as ordens de pagamento consumidas pela CCT via BigQuery.

**OrdemPagamento** (`ordem-pagamento`):
Espelho local de uma ordem de pagamento vinda do BigQuery: um consórcio ou operador, em um dia (`BigqueryOrdemPagamento`, campo `dataOrdem`).
_Avoid_: OrdemPgto, bqOrdem, BqOrdemPgto (nomes do diagrama e de comentários)

**Sincronismo**:
Passo que copia ordens e transações do BigQuery para o Postgres e associa cada transação a uma ordem. Roda pelo job `sincronizarEAgruparOrdensPagamento`.
_Avoid_: sync, importação

**Conta Arrecadação**:
Conta pagadora onde entra o dinheiro das passagens. A cada ciclo ela transfere para Bilhetagem e Rotativo o que essas contas vão pagar (ADR 0026). No código é o `Pagador` com `chave = 'arrecadacao'`; enquanto a conta gravada for só zeros, nada é preparado nem enviado.
_Avoid_: conta de receita, conta principal

**Consórcio**:
Empresa concessionária que recebe pagamento em conjunto pelas linhas que opera. Lista atual em `CronJobsService.CONSORCIOS`: VLT, Intersul, Transcarioca, Internorte, MobiRio, Santa Cruz, MOBI-Rio BUM, TUSE e GTU.
_Avoid_: empresa (usado só no nome do job `generateRemessaEmpresa`)

**Desconto de consórcio**:
Valor, percentual ou em R$, tirado do pagamento de um consórcio no preparo da remessa (ADR 0025). `retido` não é pago e fica na conta; `debito_a_parte` sai da remessa, mas o banco o debita da conta separadamente (só a Intersul).
_Avoid_: pagamento indevido (abatimento do saldo do favorecido, outro fluxo)

**Entidade**:
Organização à qual pertence cada permissionário que não é de um consórcio. Hoje: STPC, STPL e TEC (`CronJobsService.MODAIS`).
_Avoid_: modal (nome usado no código, ver abaixo)

**Permissionário**:
Usuário que presta o serviço e recebe o pagamento. Ou pertence a um consórcio, ou a uma entidade.

**Modal**:
Nome que o código dá às entidades (`CronJobsService.MODAIS`, `HeaderName.MODAL`, `remessaModalExec`). O pagamento dos modais é por favorecido, com agrupamento que soma transações.
_Avoid_: vanzeiros (termo informal; nomeia o job `generateRemessaVanzeiros`)

**ClienteFavorecido**:
Quem recebe o pagamento (pessoa ou empresa), identificado por CPF/CNPJ único. Uma ordem pode gerar vários itens para o mesmo favorecido. Sem dados do favorecido, o item é ignorado até serem preenchidos.
_Avoid_: beneficiário, destinatário

**Pagador**:
Conta de onde sai o dinheiro. Existem três: `CETT` (pagamento único), `ContaBilhetagem` (pagamento normal dos modais e consórcios) e `ContaRotativo` (guardadores). Números de conta ficam em `PagadorContaEnum`, nunca neste arquivo.
_Avoid_: remetente

### Agrupamento

**ItemTransacao**:
Uma ordem de pagamento (ou lançamento) atribuída a um favorecido. Gera, com sucesso, um `DetalheA`; sem `DetalheA`, ainda não foi processado.

**Transacao** e **TransacaoAgrupado**:
`Transacao` representa um pagamento a um favorecido em uma data. `TransacaoAgrupado` agrupa transações por data da ordem CCT e pagador, e representa um arquivo CNAB.

**ItemTransacaoAgrupado**:
Um destinatário a ser pago dentro de um `TransacaoAgrupado`: a soma de todos os `ItemTransacao` dele naquele CNAB.

**OrdemPagamentoAgrupado** (e **Histórico**):
Agrupamento das ordens de pagamento por favorecido para uma data de pagamento; o valor é somado. O Histórico registra cada tentativa de pagamento (cópia) e é o que a remessa lê.
_Avoid_: agrupamento (genérico)

**OPA filha**:
Obrigação original vinculada a uma nova tentativa de pagamento pendente. Preserva as ordens e o histórico de origem, mas não representa um segundo pagamento ao banco.

**OPA pai**:
Tentativa de pagamento pendente que consolida uma ou mais OPAs filhas do mesmo favorecido. É a única representante financeira dessas filhas na remessa.

**STUC - Gratuidade**:
Item do combo "Específico" nos relatórios Consolidado e Movimentação Financeira (perfil Permissionário, `app-cct`). Busca em `ordem_pagamento` pelo campo `valorGratuidade` (não nulo), seguindo o agrupamento de gratuidade separado do agrupamento normal: `ordem_pagamento.ordemPagamentoAgrupadoGratuidadeId` → `ordem_pagamento_agrupado` → `ordem_pagamento_agrupado_historico` (ver ADR 0004). O valor exibido é `valorGratuidade`, não o `valor` total da ordem. Com esse filtro, cada linha do relatório representa uma **Janela de pagamento** (ver abaixo), com colunas por dia (ADR 0012).

**Janela de pagamento**:
Período fixo de dias (3 ou 4, por dia da semana) cujas ordens são pagas juntas numa mesma data de pagamento (`calcularPeriodoPagamento`, ver Regras de negócio "Pagamento"). No filtro STUC - Gratuidade, é a unidade que cada linha do relatório representa; os até-4 dias da janela aparecem como colunas (ADR 0012).

**TransacaoView**:
Visão das transações de bilhetagem por dia. **Legado: ninguém mais usa** (confirmado por Matthew em 2026-09-30); não a use em código novo.

### Remessa e retorno

**Remessa**:
Arquivo CNAB 240 enviado ao banco (Caixa Econômica Federal, código 104) por SFTP com as ordens a pagar. Cada `id_transacao` do dia cria um `HeaderArquivo`.
_Avoid_: envio, arquivo de pagamento

**Retorno**:
Arquivo CNAB devolvido pelo banco com o resultado de cada pagamento. É lido do SFTP a cada 30 minutos (`retornoExec`).

**Extrato**:
Arquivos de extrato bancário devolvidos pelo banco e lidos por `readRetornoExtrato` / `cnabService.readRetornoExtrato`; alimentam `ExtratoHeaderArquivo`, `ExtratoHeaderLote` e `ExtratoDetalheE`.

**HeaderArquivo**, **HeaderLote**, **DetalheA**, **DetalheB**:
Registros do CNAB 240: cabeçalho do arquivo, cabeçalho do lote, detalhe de pagamento (segmento A) e detalhe complementar (segmento B). Um `ItemTransacao` gera um `DetalheA`; o favorecido do `DetalheA` e do `ItemTransacao` é sempre o mesmo. Status do header em `HeaderArquivoStatus`: criado, remessaGerado, remessaEnviado.

**NSA**:
Número sequencial do arquivo de remessa, guardado em settings (`any__cnab_current_nsa`, com variante `_test`). Vai de 1 a 999999 e volta a 1. `getNextNSA` o incrementa e grava.

**NSR**:
Número gerado e associado ao lote enviado na remessa; é sempre novo, nunca se repete. Guardado em settings (`any__cnab_current_nsr_sequence`, `..._last_nsr_sequence`, `..._nsr_date`).

**Ocorrência**:
Código de retorno do banco por pagamento (por exemplo `EA - Excedeu limite de horário`); lista em `ocorrencia.enum.ts`. Erros técnicos são ocultados do usuário por uma mensagem genérica (`Ocorrencia.formatToUserErrors`).

**ArquivoPublicacao**:
Resultado do pagamento de uma ordem a um operador (`idOrdemPagamento`, `idConsorcio`, `idOperadora`), publicado de volta ao sistema externo. É atualizado pela leitura do retorno.
_Avoid_: publicação

### Outros

**Lançamento**:
Pagamento gerado manualmente por pessoa do financeiro, 1 para 1 (não agrupa), com fluxo de aprovação (ver Regras de negócio).
_Avoid_: ordem manual

**Pagamento indevido**:
Valor pago a mais a um favorecido no passado (issue #488), guardado na tabela `pagamento_indevido` com `saldoDevedor`, que abate pagamentos futuros.

**Pagamento pendente**:
Pagamento que já sofreu uma tentativa de pagamento antes e vai ser reprocessado (`remessaPendenteExec`, entidade `pagamentos-pendentes`, campo `ocorrenciaErro`).

**Data Tentativa Pagamento do guardador**:
Data da tentativa registrada na ordem de pagamento agrupada. No relatório de movimentação financeira, cada filha continua sendo exibida em sua própria linha. Para uma consulta de um único dia de `Pendência Paga`, a data vem da filha e a data efetiva da pai seleciona a família. Para uma consulta de um único dia de `Pendência de Pagamento` (`Rejeitado` ou `Estorno`), a data de tentativa da pai seleciona e é exibida para a família; o histórico mais recente da pai determina status e ocorrência, enquanto a filha preserva o valor da linha. Consultas de mais de um dia permanecem orientadas pela data da filha.

**Data Efetiva Pagamento do guardador**:
Data em que a ordem de pagamento agrupada pai foi efetivamente paga. Em uma consulta de `Pendência Paga` para um único dia, essa data seleciona a família pai/filhas e é repetida nas linhas das filhas, sem somar ou repetir seus valores.

**Consulta de família de pagamento no relatório financeiro**:
Para guardadores e permissionários, uma consulta de um único dia de `Pendência Paga` ou `Pendência de Pagamento` seleciona a família pela ordem pai: as linhas continuam no grão das filhas, com seus valores, e usam os dados de tentativa/status/ocorrência apropriados da pai. Uma consulta por intervalo mantém o grão e as datas das filhas.

**Guardador**:
Beneficiário do fluxo de pagamento próprio "guardador": ordens em `ordem-pagamento-guardador`, pagador `ContaRotativo`, `HeaderName.GUARDADOR`, sincronismo `sincronizarOrdensPagamentoGuardador` e relatórios específicos. O significado de negócio não está no código _(a confirmar)_.

**Agente**:
Usuário sincronizado do BigQuery pelo módulo `agentes` (`syncWeeklyAgentUsers`, papel `RoleEnum.agentes`). O significado de negócio não está no código _(a confirmar)_.

**Antifraude**:
Módulo `antifraud`, que gera o alerta enviado aos administradores (`sendAdminFraudAlert`, cron na setting `mail_admin_fraud_cronjob`). Desde a issue #1353 (2026-11-24) o alerta é **por favorecido no ciclo de pagamento**: soma de `ordem_pagamento.valor` de STPC/STPL/TEC por `userId`, com `"dataCaptura"::date` dentro do ciclo que contém a execução, comparada com `mail_admin_fraud_threshold` (15000). O ciclo segue o `calcularPeriodoPagamento` (sexta a segunda paga terça, terça a quinta paga sexta; `src/antifraud/ciclo-pagamento.ts`). Entram ordens agrupadas e não agrupadas, porque o agrupamento automático dos modais pode não ter rodado antes do pagamento (em 24/11/2026 havia 5.593 ordens de 21 a 23/11 sem OPA). Pendências de ciclos anteriores e gratuidade ficam de fora. Com o cron de seg e qui às 23h UTC, cada execução fecha um ciclo antes do pagamento; se o cron rodar mais vezes, o mesmo favorecido é alertado de novo no mesmo ciclo. `mail_admin_fraud_last_execution` só registra a última execução.

**Convite**:
Email enviado ao usuário para concluir o cadastro; estados `queued`, `sent`, `used` (`InviteStatusEnum`).

## Regras de negócio

Fonte entre parênteses. Revisado por Matthew em 2026-09-30 (janelas de pagamento, pagamento manual, entidades, legado); o que ainda não foi validado por pessoa fica marcado _(a confirmar)_. Baseado no código da `main` (commit `c83718e2`).

### Relatório de Movimentação Financeira

- **Pendência Paga é consultada por data de pagamento, em qualquer intervalo** (ADR 0001, 2026-10-07). A consulta principal do relatório (`buildBaseQuery`) filtra por data de vencimento, onde Pendência Paga nunca aparece; uma consulta dedicada (`buildPendenciaPagaSingleDateQuery`, nome desatualizado) sempre trouxe esse status pela data de pagamento com um `BETWEEN`, aceitando intervalo — o antigo gate de "dia único" vivia só em JS (`resolveStatuses`) e no front, e por isso Pendência Paga desaparecia silenciosamente ao selecionar todos os status num intervalo de mais de um dia. Vale só para Movimentação Financeira do Permissionário; o Consolidado do Permissionário não tem essa lógica, e o fluxo de Guardador tem cópia própria (não alterada).
- **Cursor de paginação precisa de tie-breakers além de `(dataReferencia, nomes, status, cpfCnpj)`** (ADR 0002, 2026-10-08). O `GROUP BY` do CTE `grouped` usa mais colunas que essas 4; duas linhas agrupadas podem empatar nessa tupla (ex.: mesmo favorecido pago sob dois `nomeConsorcio` diferentes na mesma data/status), e um limite de página caindo dentro do empate perde linhas silenciosamente. Guardador (`relatorio-guardador-financial-movement.repository.ts`) já ganhou os tie-breakers `nomeConsorcio, codBanco, dataPagamento, codigoErro, email`; Permissionário (**serviço** `relatorio-novo-remessa-financial-movement.service.ts`, não o repository homônimo — esse é código morto, ver ADR 0001) tem o mesmo bug e ainda não foi corrigido (próxima tarefa, mesmo ADR). `nextCursor` deixou de ser opaco para o front por causa disso — o app-cct monta/lê os campos do cursor manualmente e precisa de PR espelhado a cada campo novo.
- **Filtro de valor (`valorMin`/`valorMax`) só é correto se aplicado depois do agrupamento** (ADR 0002, 2026-10-08). Antes do `GROUP BY`, o valor é de um lançamento individual, não o total somado que o relatório exibe e pagina. O serviço do Permissionário já aplicava corretamente (literais neutros substituindo `$6`/`$7` dentro do CTE `base`, filtro real só sobre `grouped`); Guardador aplicava antes (em `guardador-novo-remessa-query-builder.ts`, sobre `da."valorLancamento"`) e foi corrigido para aplicar depois, igual ao Permissionário. Esse ponto já está fechado nos dois fluxos.
- **Estorno/Rejeitado de dia único exige agrupamento pai — registros de primeiro nível somem sem ele** (ADR 0008, 2026-10-21). `buildPendenciaPagamentoTemplate` (dia único, Estorno/Rejeitado) só tinha a branch de família pai/filha (`INNER JOIN` exigindo `opa."ordemPagamentoAgrupadoId"`); uma ordem que nunca teve retentativa (`opa."ordemPagamentoAgrupadoId" IS NULL`) ficava de fora do filtro de dia único, mesmo aparecendo corretamente em intervalos de mais de um dia (via `buildBaseQuery`). Corrigido com uma segunda branch (`UNION ALL`) usando a própria data/status do registro quando não há pai — sem `DISTINCT` (mesmo motivo do ADR 0007).
- **`buildPendenciaPagaTemplate`/`buildPendenciaPagamentoTemplate` também subcontavam por `SELECT DISTINCT` sem `op.id`** (ADR 0010/TD-14, 2026-10-21 — mesmo mecanismo do ADR 0007, agora confirmado também nesses dois fluxos, incluindo a branch de família do item acima). Duas ordens de pagamento distintas do mesmo agrupamento que coincidem em valor eram colapsadas em uma linha: confirmado com dado real (2026-04-02, Pendência de Pagamento → Estorno, `opa.id=253902`), subcontando R$ 313,72 no total do dia para um favorecido. `DISTINCT` removido das duas funções; TD-14 fechado. **Correção (ADR 0011, 2026-10-21): esse diagnóstico estava errado** — `opa.id=253902` não tem 3 lançamentos distintos de R$12,38, tem 1 único lançamento (`da.id=21536`) com 3 ordens de pagamento filhas do mesmo agrupamento (o valor real do grupo é R$12,38, não R$37,14). TD-14 reaberto, ver item abaixo.
- **ADR 0007/0010 removeram o `DISTINCT` errado para o fluxo normal (`AGRUPAMENTO_NORMAL`) e sobrecontam o valor do lote** (ADR 0011, 2026-10-21). O `valor` de `AGRUPAMENTO_NORMAL` é `da."valorLancamento"` — o total do **lote** (`OrdemPagamentoAgrupado`/Histórico, que "soma" as ordens, ver glossário acima) —, não um valor por `ordem_pagamento`. Quando um agrupamento tem N ordens filhas (`op."ordemPagamentoAgrupadoId" = opa.id`, 1:N por design), a query seleciona uma linha por ordem filha mas repete o mesmo `da."valorLancamento"` em cada uma; sem `DISTINCT`, o `SUM` do `GROUP BY` (no CTE `grouped`, ver ADR 0002) soma o mesmo lote N vezes. Confirmado com dado real (banco local, 2026-09-10, Permissionário, Pago): agrupamento com 8 ordens filhas (`opa.id` com `n_orders=8`) tem seu lançamento de R$ 5.548,80 somado 8x; no total do dia, a Movimentação Financeira mostrava R$ 281.131,68 contra R$ 59.212,56 reais (24 lançamentos distintos) — quase 5x a mais. Diferente do caso do ADR 0007 (STUC-Gratuidade, `op."valorGratuidade"` — valor genuinamente por ordem, sem fan-out real naquele teste): aqui o fan-out é real e by-design (um agrupamento normal tem, de fato, múltiplas ordens). Corrigido deduplicando por agrupamento/`detalhe_a` (uma linha representativa por `opa.id`) só na fonte `AGRUPAMENTO_NORMAL`; `AGRUPAMENTO_GRATUIDADE` continua sem dedupe (seu valor é mesmo por ordem). Afeta `buildGroupedQuery` e as duas templates de dia único (`buildPendenciaPagaTemplate`/`buildPendenciaPagamentoTemplate`, mesma fonte `AGRUPAMENTO_NORMAL`). O Consolidado (`RelatorioNovoRemessaConsolidadoRepository.getQueryConsorcios`/`getQueryVanzeiros`) não usa essas funções e não sofria essa sobrecontagem — seu próprio `SELECT DISTINCT (nome, nome2, valor, idLinha)` já colapsava o fan-out por acidente —, mas não tinha o guard `NOT EXISTS (agrupamento filha)`/exclusão de `motivoStatusRemessa IN ('AM','AE')` que as consultas de Pendência Paga do mesmo arquivo já tinham; corrigido para usar o mesmo guard, por defesa em profundidade (não muda o valor total hoje, já descartado por acidente pelo filtro `nome IS NOT NULL`).

### Filtro de período (todos os relatórios Consolidado/Movimentação Financeira)

- **`dataVencimento`/`dataPagamento` são `timestamp` gravados às 03:00:00 (meia-noite de Brasília)** (ADR 0005, 2026-10-19). `getInicioDoDiaBrasilia()` grava meia-noite de Brasília, que em UTC (coluna sem timezone) é `03:00:00`. Um `BETWEEN $1 AND $2` sem cast, com `$1`/`$2` em `'yyyy-MM-dd'`, compara contra `00:00:00` e exclui silenciosamente o registro do último dia do período — corrigido com `coluna::date BETWEEN $1::date AND $2::date` (cast na coluna **e** nos parâmetros; só nos parâmetros não resolve, o Postgres promove de volta para `timestamp`). `dataOrdem` (`ordem_pagamento` e `ordem_pagamento_guardador`) é `date` puro e não tem esse problema — não confundir os dois ao investigar bugs de data nos relatórios.
- **Escopo do bug corrigido**: `buildGroupedQuery`/`buildBaseQuery`/`buildStucGratuidadeQuery` e `buildEleicaoQuery` (`novo-remessa-query-builder.ts`), e `buildGuardadorBaseQuery` (`guardador-novo-remessa-query-builder.ts`). Afetava a busca normal de Movimentação Financeira (Permissionário e Guardador) e Consolidado Guardador; o Consolidado Permissionário só era afetado no filtro STUC-Gratuidade (sua busca normal usa queries próprias já corretas).

### Status "A Pagar" significa "banco ainda não confirmou o pagamento"

- **Achado 2026-11-06, testando contra produção** (Permissionário, Favorecido=Todos, A Pagar, 02/11–06/11/2026): os totais não batem porque cada relatório usa uma fonte de dados e um filtro de data diferentes para "A Pagar", não por duplicação/filtro de consórcio.
  - **Consolidado** (`RelatorioNovoRemessaConsolidadoRepository.getQueryApagarVanzeiros`/`getWhereApagar`): ordens **ainda não agrupadas/enviadas em remessa** — `(op."ordemPagamentoAgrupadoId" IS NULL) OR (da.id IS NULL)` —, filtradas por `op."dataCaptura"`. Produção: R$ 1.427.881,70 (1.757 favorecidos).
  - **Movimentação Financeira** (`RelatorioNovoRemessaFinancialMovementService.buildFinalBaseQuery` → `buildBaseQuery`/`STATUS_CASE` em `novo-remessa-query-builder.ts`): ordens **já agrupadas e enviadas**, com `oph."statusRemessa" IN (0,1)` (aguardando retorno do banco), filtradas por `da."dataVencimento"`. Produção: R$ 585.390,38 (463 linhas).
  - As duas populações não se sobrepõem (confirmado contra produção, 0 ordens em comum) — somadas dão R$ 2.014.192,08, o total realmente pendente de pagamento no período.
- **Decisão confirmada por Rayanne, 2026-11-06, revisitada no mesmo dia** (ADR 0017): "A Pagar" é a **união** das duas populações — nunca enviada + enviada aguardando retorno do banco —, nas duas telas (e em Guardador, Eleição, STUC-Gratuidade). Não existe status novo "Em Remessa"; a versão original desta decisão, que propunha separar em dois status, foi descartada.
  - Guardador (`relatorio-guardador-consolidado.repository.ts`, `relatorio-guardador-financial-movement.repository.ts`) já somava as duas populações sob "A Pagar", inclusive com "A Pagar" selecionado explicitamente — serviu de referência para a implementação do Permissionário.
  - **Corrigido** no Permissionário: `relatorio-novo-remessa-consolidado.repository.ts` (`querHistorico` passa a incluir `filter.aPagar`; `status` ganha `0,1` quando `filter.aPagar`) e `relatorio-novo-remessa-financial-movement.service.ts` (`resolveStatuses` deixa de remover `A_PAGAR` de `baseStatuses`). Com testes. Ver [`docs/adr/0017-a-pagar-definicao-unica-nao-enviado-remessa.md`](docs/adr/0017-a-pagar-definicao-unica-nao-enviado-remessa.md).

### CNPJs institucionais somem quando um Consórcio é escolhido na Movimentação Financeira

- **Achado 2026-11-06**: `NOT_CPF_FILTER`/`MODAIS_FILTER` (`novo-remessa-query-builder.ts`) excluíam os 6 CNPJs institucionais dos consórcios mesmo com um Consórcio específico escolhido (VLT, Internorte, Santa Cruz etc.) — o pagamento desses consórcios é lançado no CNPJ institucional dele, então a Movimentação Financeira mostrava R$ 0,00 onde o Consolidado mostra o valor certo.
- **Decisão confirmada por Rayanne, 2026-11-06** (ADR 0018): os dois filtros deixam de valer quando `hasConsorcioFilter` é verdadeiro. **Corrigido** em `buildTodosVanzeirosFilter`, com testes.

### Eleição/Movimentação Financeira perdia ordens antigas sem `idOperadora`

- **Achado 2026-11-06**: `buildEleicaoQuery` liga ordem↔favorecido por `permitCode`/`idOperadora` (não por `cpfCnpj`, que não é único - ver ADR anterior de 19/10/2026). Ordens de nov/2024 (806 de 807) têm `idOperadora` `NULL` - campo ainda não preenchido na época - e desapareciam do relatório.
- **Decisão confirmada por Rayanne, 2026-11-06, após verificação no banco** (ADR 0019): fallback por `cpfCnpj`, usado só quando nenhum usuário tem o `permitCode` da ordem. Verificado que essa população (806 ordens de nov/2024) não tem CPF duplicado - não reintroduz o fan-out. **Corrigido** com `INNER JOIN LATERAL`, com testes; validado contra o banco local (nov/2024 volta a somar R$ 830.180,00, bate com produção).

### Erro/Rejeitado/Estorno: Consolidado só mostra o que ainda seria pago de novo

- **Achado 2026-11-06**: Movimentação Financeira mostra toda rejeição histórica; Consolidado mostra só a que não foi substituída por um pagamento posterior bem-sucedido - por isso meses com rejeição já corrigida aparecem com R$ 0,00 no Consolidado e com valor na Movimentação Financeira.
- **Decisão confirmada por Rayanne, 2026-11-06** (ADR 0020): mantém a regra do Consolidado; a Movimentação Financeira precisa mudar para igualar. **Corrigido**: `buildPendenciaPagamentoSingleDateQuery` (consulta ciente de retentativa, cujo `WHERE` já é por `BETWEEN $1 AND $2`, não um dia só) passa a ser usada para Estorno/Rejeitado em qualquer intervalo no fluxo normal, não só dia único - `parentErrorStatusesSingleDate` (restrito a dia único) continua existindo só para STUC-Gratuidade, fora do escopo desta decisão. Com teste.

### Consolidado Permissionário: filtro de valor, Pendência Paga (duplicação e PASSO 0) e Pendência Paga da Gratuidade

Quatro bugs diretos (sem decisão de negócio pendente), achados 2026-11-06 testando contra produção, todos em `relatorio-novo-remessa-consolidado.repository.ts`. **Todos corrigidos, com testes.**

- **Filtro de valor zera o total com `valorMax`/faixa.** `somarValorSemDuplicidade` descontava do total toda linha de favorecido individual sempre que "Favorecido=Todos" cobria os MODAIS (`vanzeiroJaIncluidoNoConsorcio`), assumindo que a linha agregada do consórcio correspondente sempre está presente - premissa que só vale sem filtro de valor. Com `HAVING SUM(valor) <= $N` (valor máximo/faixa), nenhum consórcio (soma do período sempre grande) sobrevive ao filtro, só vanzeiros pequenos sobram, e a dedup os zerava mesmo assim. Corrigido: só desconta a vanzeiro quando **algum** consórcio realmente sobrevive ao mesmo filtro no resultado (`algumConsorcioPresente`), não por suposição.
- **Pendência Paga duplica a filha com mais de uma linha em `detalhe_a`** (reenvio sem troca de pai). `getQueryPendenciaPagaConsorcios`/`Vanzeiros` não tinham a guard `umaLinhaPorFilhaPaga` que o query-builder compartilhado já tem (`umaLinhaPorFilhaPagaFilter`, usado pela Movimentação Financeira/Guardador) - cada `detalhe_a` extra da mesma filha somava o mesmo pagamento de novo. Corrigido com a mesma guard: restringe a 1 linha por filha (prioriza a que bate em valor com `opafi."valorTotal"`, senão a mais recente).
- **Pendência Paga omite o PASSO 0** (filhas pagas nunca enviadas em arquivo próprio, sem nenhum `detalhe_a`). `getQueryPendenciaPagaConsorcios`/`Vanzeiros` partem de `from detalhe_a da`, estruturalmente incapazes de achar uma filha sem `detalhe_a`. Corrigido com duas consultas novas (`getQueryPendenciaPagaPasso0Consorcios`/`Vanzeiros`), espelhando `buildPendenciaPagaPasso0Query` (query-builder compartilhado, já usado pela Movimentação Financeira/Guardador): parte de `ordem_pagamento_agrupado` direto, valor = `valorTotal` da OPA da filha, data = `dataPagamento` do pai.
- **STUC-Gratuidade "Pendência Paga" devolve o total de "Todos".** A consulta principal do STUC (`buildStucGratuidadeLiteral`) só reconhece `statusStuc`/`subErroStatus`/`condicaoRejeitado` como "havia filtro de status" - `filter.pendenciaPaga` (que tem consulta própria por data de pagamento, à parte) não entrava nessa checagem (`tinhaFiltroDeStatus`), então "Pendência Paga" sozinha deixava essa consulta sem nenhuma condição de status, devolvendo tudo. Corrigido: `filter.pendenciaPaga` também marca `tinhaFiltroDeStatus`, fazendo a consulta principal não contribuir nada (`AND FALSE`) quando só Pendência Paga é pedida - correto, já que a Gratuidade nunca tem essa pendência de verdade.

### Relatório Consolidado e Movimentação Financeira (filtro Específico, Permissionário)

- **STUC - Gratuidade é exclusivo com os demais itens do combo Específico** (Eleição, Desativados, Pendentes) (ADR 0004, 2026-10-09, Rayanne). Selecionar um limpa/desabilita os outros na UI — a query muda de fonte de dados (agrupamento de gratuidade em vez do normal), misturar não tem sentido de negócio.
- **Todos os status principais continuam disponíveis com STUC selecionado** (Todos, A pagar, Aguardando Pagamento, Pago, Pendência de Pagamento, Pendencia Paga) (ADR 0004). Diferente do item Eleição, que já restringe via `ELEICAO_STATUS_CASE`.
- **"OPs atrasadas" não fica disponível como motivo de Pendência de Pagamento quando STUC está selecionado** (ADR 0004). Esse motivo corresponde à query `buildPendentesQuery`, que opera sobre o fluxo normal sem agrupamento e não se aplica à gratuidade.
- **Seleção de usuário "Todos" continua válida com STUC selecionado**; não há exigência de escolher permissionários específicos.
- Datas, Vlr Min./Vlr Max. e a mensagem para "data de pagamento não encontrada" seguem o comportamento padrão já usado pelos demais itens do combo — nenhuma regra nova.
- Escopo: relatórios Consolidado e Movimentação Financeira do perfil **Permissionário** em `app-cct`. Não se aplica a Guardador.
- **Colunas de dia da janela de pagamento** (ADR 0012, 2026-10-23, Rayanne). Cada linha do relatório passa a representar uma Janela de pagamento de um favorecido, com até 4 colunas (`dataOrdemPagamento1..4`/`valorOrdemPagamento1..4`) — uma por dia da janela, com a data de referência/vencimento da ordem daquele dia e a soma do `valorGratuidade` naquele dia. Janela de 3 dias (terça-quinta) deixa a 4ª coluna vazia. A coluna "Valor" existente passa a representar a soma da janela (deixa de ser um total geral do favorecido no Consolidado). Pendência de Pagamento deriva a janela pela própria data de referência da ordem (mesma regra `calcularPeriodoPagamento`), já que ainda não tem `dataPagamento`. Sem overflow: a janela nunca passa de 4 dias, então nunca precisa de linha extra — múltiplas janelas no período geram múltiplas linhas, como já é hoje.
- **Dia sem lançamento dentro da janela mostra data real + valor 0, não fica em branco** (2026-10-27). Achado: a ausência da coluna/linha de um dia sem `valorGratuidade` fazia parecer que as datas da janela estavam erradas (quebra da sequência de dias consecutivos), quando na verdade só faltava lançamento naquele dia. `pivotStucGratuidadeRows` (`stuc-gratuidade-pivot.ts`) agora usa `resolveStucWindowDays` (`stuc-payment-window.util.ts`) para preencher todo dia dentro do comprimento real da janela (3 ou 4, conforme o dia de pagamento) que não tiver lançamento, com a data de calendário real e valor `0` — só a posição que de fato não existe (4ª coluna de uma janela de 3 dias) continua `null`/vazia. Isso propaga sem mudança extra de código para a Movimentação Financeira (tela, export CSV e resumo) e para o Consolidado, que reaproveitam a mesma função; e para a tela do `app-cct` (`explodeStucGratuidadeRows`), cujo filtro já tratava `valorOrdemPagamentoN === 0` como "existe" (`0 != null`).
- **`dataReferencia` de `buildGroupedQuery`/`buildPendenciaPagaTemplate` precisa ser por ordem, não por lote** (2026-10-26, achado testando contra produção com dados reais). `da."dataVencimento"` (usado por padrão nesses dois templates) é a data de pagamento do **lote** (um só `detalhe_a` por agrupamento) — igual pra toda `ordem_pagamento` filha do mesmo `opa`. Pra `AGRUPAMENTO_NORMAL` isso é inofensivo (não há pivot). Pra `AGRUPAMENTO_GRATUIDADE`, porém, o pivot (`pivotStucGratuidadeRows`, ADR 0012 acima) usa exatamente essa `dataReferencia` pra decidir em qual coluna 1-4 cada ordem cai — com o valor do lote repetido em toda ordem irmã, todas caíam na mesma coluna (somadas ali) e a data mostrada era a de pagamento do lote, não o dia real da ordem. Confirmado com dado real (CPF 00054892708, agrupamento com ordens em 13/14/15 de out, pagas em 16/10): aparecia 1 linha só, coluna 1 = "16/10" (data do lote), valor = soma de outro lote inteiro (100, de um lote completamente diferente que também caía na mesma data de vencimento) — nem a granularidade por dia nem o valor certo. Corrigido com `AgrupamentoSource.dataReferenciaGrouped` (`DATE(op."dataOrdem")` pra `AGRUPAMENTO_GRATUIDADE`, mesmo padrão do já existente `dataReferenciaPendenciaPagamento` pra Estorno/Rejeitado). Um teste antigo (`relatorio-novo-remessa-consolidado.repository.spec.ts`, descrição "dataReferencia é por dia em todos os status") já tinha o comentário certo (ADR 0012) mas a asserção errada (`da."dataVencimento"`) — passava por nunca ter sido validado com um agrupamento de mais de 1 ordem/dia real.

- **"Nenhum favorecido selecionado" equivale a "Todos" na Movimentação Financeira** (ADR 0014, 2026-10-29). `todosVanzeiros` só ficava `true` com a marcação explícita de "Todos"; sem seleção nenhuma (nem `userIds`, nem "Todos"), o `NOT_CPF_FILTER` (exclui os 6 CNPJs dos próprios consórcios das consultas de favorecido) não entrava, misturando esses CNPJs com os vanzeiros individuais — diferente de marcar "Todos". Normalizado em `RelatorioNovoRemessaFinancialMovementService.normalizeFilter` para as duas seleções convergirem. Mesmo padrão que o Consolidado já aplicava (`relatorio-novo-remessa-consolidado.repository.ts:294-296`). Não se aplica a Guardador (lógica separada).
- **"Favorecido = Todos" só deve trazer favorecidos pagos avulso/individualmente — os modais STPC/STPL/TEC — nunca favorecidos de consórcio comum** (2026-11-04, confirmado por Rayanne; achado comparando Consolidado × Movimentação Financeira em hml). Pelo glossário ("Permissionário": "Ou pertence a um consórcio, ou a uma entidade"), todo permissionário é de um dos dois grupos; não existe um terceiro grupo "avulso" além dos modais — "avulso" aqui é só o jeito de descrever como os modais são pagos (por favorecido, não agregado por consórcio). Favorecido de consórcio comum (Internorte, Santa Cruz etc.) só deveria aparecer agregado, via o filtro de Consórcio, nunca como linha individual na busca por Favorecido.
  - **Consolidado já implementa certo**: `getQueryVanzeiros` (`relatorio-novo-remessa-consolidado.repository.ts`, ramo `todosVanzeiros` sem `todosConsorcios`) restringe a `this.MODAIS` (`['STPC','STPL','TEC']`) via `op."nomeConsorcio" IN(...)` + `length(operadoraCpfCnpj)<=11`.
  - **Divergência confirmada contra hml** (01/09–01/10/2026, Permissionário, Pago, Favorecido=Todos), antes da correção: Consolidado R$ 33.821.587,53 (1937 favorecidos) × Movimentação Financeira R$ 36.814.034,73 (16343 linhas) — a Movimentação Financeira sobrava ~R$ 2,99M por incluir favorecidos de consórcio comum que o Consolidado corretamente exclui.
  - **Corrigido** (2026-11-04): novo `MODAIS_FILTER` (`novo-remessa-query-builder.ts`) — `pu."permitCode" LIKE '4%' OR ... '81%' OR ... '7%'` (STPC/STPL/TEC; exclui VLT, permitCode `'8'`, que é pago por consórcio) — aplicado junto com `NOT_CPF_FILTER` em todo `${params.todosVanzeiros ? ... : ''}` de `buildGroupedQuery` (`buildBaseQuery`/`buildStucGratuidadeQuery`), `buildPendenciaPagaTemplate`, `buildPendenciaPagamentoTemplate` (as duas branches do `UNION ALL`), `buildEleicaoQuery` e `buildPendenciaPagaPasso0Query`. Por `pu."permitCode"` (não `op."nomeConsorcio"`/`CONSORCIO_CASE`) porque `buildEleicaoQuery` não tem a tabela `op` principal joinada. `buildPendentesQuery` não precisou de mudança - já restringia aos modais por um mecanismo próprio (default do bind de consórcio para `ARRAY['STPC','STPL','TEC']`). Testes em `novo-remessa-query-builder.spec.ts`.
- **"Consórcio = Todos" (ou um consórcio comum específico) precisa trazer todos os consórcios e bater o valor total com o Consolidado — regressão do fix de `MODAIS_FILTER` acima** (2026-11-04). `MODAIS_FILTER` foi pensado só para "Favorecido = Todos" **sem** nenhum Consórcio selecionado, mas `RelatorioNovoRemessaFinancialMovementService.normalizeFilter` marca `todosVanzeiros=true` por padrão sempre que não há `userIds` específicos (ADR 0014 acima) — **independente** de o usuário ter selecionado Consórcio. Resultado: selecionar Consórcio = Todos (ou um consórcio comum não-modal, ex. Internorte) sem escolher um favorecido específico também acionava `MODAIS_FILTER`, restringindo a STPC/STPL/TEC e descartando VLT e todos os consórcios comuns — Movimentação Financeira ficava bem abaixo do total do Consolidado (que expande "Todos" para a lista fixa `CONSORCIOS`, com GTU).
  - Causa adicional: `getInnerQueryParameters` (`relatorio-novo-remessa-financial-movement.service.ts`) nunca lia `filter.todosConsorcios` — só `filter.consorcioNome`. "Consórcio = Todos" virava parâmetro `$5 = NULL` (sem filtro algum), indistinguível de "nenhum consórcio selecionado" — o que deixava `MODAIS_FILTER` sem como saber que havia, sim, um filtro de consórcio ativo.
  - **Corrigido**: `NovoRemessaBaseParams.hasConsorcioFilter` (novo campo em `novo-remessa-query-builder.ts`) desliga `MODAIS_FILTER` (mas mantém `NOT_CPF_FILTER`, que é independente de Consórcio) sempre que um filtro de consórcio está ativo — via `buildTodosVanzeirosFilter`. `RelatorioNovoRemessaFinancialMovementService` passa `hasConsorcioFilter: Boolean(filter.consorcioNome?.length) || Boolean(filter.todosConsorcios)` em toda chamada aos builders, e `getInnerQueryParameters` agora expande `filter.todosConsorcios` para a mesma lista fixa `CONSORCIOS` (com GTU) usada pelo Consolidado (`RelatorioNovoRemessaConsolidadoRepository.CONSORCIOS`) em vez de `NULL` — como bônus, isso também propaga para `buildPendentesQuery` (que já usava o bind `$5` como lista de consórcios, com fallback para modais só quando vazio/nulo). Testes em `novo-remessa-query-builder.spec.ts` (describe `hasConsorcioFilter desliga o MODAIS_FILTER`).

### Relatório Consolidado Permissionário — query pesada e tabela não limpa em erro

Achados de 2026-11-03, validando "todos os status" em três janelas de data (64, 15 e 90 dias). Não são bugs de cálculo/duplicação de valor — isso foi descartado por reconstrução direta no banco (totais batem exatamente para as janelas de 64 e 15 dias).

- **`getQueryConsorcios`/`getQueryVanzeiros` (`fromQueryPrincipal`) esgotam a memória do Postgres em janelas largas com "Todos" os status** (ADR 0016). Esse repository tem sua própria implementação paralela de query (não usa o query-builder compartilhado de `novo-remessa-query-builder.ts`, que já ganhou a correção do ADR 0011). Cada linha de `detalhe_a` é multiplicada pelo número de `ordem_pagamento` internas do mesmo agrupamento antes do `SELECT DISTINCT` colapsar de volta "por acidente" (mesmo mecanismo do ADR 0011, nunca corrigido aqui porque o `DISTINCT` escondia o sintoma) — confirmado um agrupamento real com 55 ordens internas para 1 único lançamento de R$ 4.660.553,36. Para janelas de 15–64 dias a query roda e os totais batem; para 90 dias com "Todos" os status, falhou no Postgres local com `could not resize shared memory segment ... No space left on device` (HTTP 400). Testei o mesmo cenário no perfil Guardador (`relatorio-guardador-consolidado.repository.ts`, usa `guardador-novo-remessa-query-builder.ts`, builder diferente) e **não reproduziu** (HTTP 200, ~15s) — o problema é isolado ao Permissionário.
- **`submitPagePermissionario` não limpa a tabela quando a busca falha** (`app-cct/src/app/main/pages/admin/Report/components/ConsolidatedReportPage.js`). O `.catch()` já despacha corretamente um toast de erro (confirmado ao vivo, monitorando o DOM: ele aparece ~14s após o clique) — o toast não é o problema. O problema é que `dispatch(setReportList(...))` nunca é chamado no caminho de erro, então a tabela continua exibindo os dados da última busca bem-sucedida como se fossem do filtro atual; combinado com o `autoHideDuration` de 2000ms do toast (`messageSlice.js`, global do app-cct, fora de escopo mexer), o usuário pode não perceber que está vendo dados de outro período. `submitGuardador` (mesmo arquivo) já faz `setReportBlocks([])` no catch — só o Permissionário tem esse gap.

### Relatório Consolidado Guardador — combinação de status (cards por status)

- **Combinar status no Consolidado Guardador quebra em três pontos independentes, front e back** (2026-11-03, reclamação de usuário, issue a abrir). Cada status selecionado deve gerar seu próprio card/subtotal na tela (mesmo padrão hoje usado quando só um status é escolhido) — "um card por status", não um total único somado.
  1. **Front força "Pendência de pagamento" (Erros) a ser exclusivo** (`app-cct/src/app/store/agentConsolidatedReportUtils.js`, `normalizeAgentStatusSelection`). Ao incluir `"Erros"` na seleção, a função descarta todos os outros status marcados — só para Guardador no Consolidado; a Movimentação Financeira Guardador não tem essa restrição (usa `normalizeSelectAllAutocompleteValue`). Testado e fixado como comportamento esperado em `agentConsolidatedReportUtils.test.js` (precisa mudar junto).
  2. **Front mapeia "Erros" para `pago=false`** (`buildAgentConsolidatedReportParams`, mesmo arquivo). Isso bloqueia logicamente "Pago" + "Pendência de pagamento" juntos, já que `pago` é tratado como campo tri-state (true=Pago, false=Erros, undefined=indiferente) em vez de um filtro independente. O backend já aceita `rejeitado`/`estorno` como flags totalmente independentes de `pago` (`getSelectedStatuses` em `relatorio-guardador-consolidado.repository.ts`) — a correção do front deve mandar `rejeitado=true`/`estorno=true` (todos os motivos de erro, se nenhum motivo específico foi escolhido) em vez de `pago=false`, preservando `pago=true` quando também marcado.
  3. **Backend não separa um card próprio para Aguardando Pagamento / Pendência de pagamento quando combinados com Pago/A Pagar** (`resolveStatus()`, `relatorio-novo-remessa.service.ts:93-111`). É uma cadeia de if/else mutuamente exclusiva que só conhece `pago`/`aPagar`/`pendenciaPaga`; `emProcessamento`/`rejeitado`/`estorno` nunca formam seu próprio bloco — ficam "escondidos" dentro do bloco que `pago`/`aPagar` gerar (ou caem no fallback `['todos']` se nenhum desses dois estiver marcado). A busca de dados em si (`RelatorioGuardadorConsolidadoRepository.getSelectedStatuses`/`resolveStatuses`) já é array-based e combina status corretamente — o problema é só na divisão em cards, uma camada acima.
  - Escopo: `GET /cnab/relatorio/consolidadoGuardador` (perfil Guardador). O Consolidado Permissionário (`relatorio-novo-remessa-consolidado.repository.ts`) já combina status livremente (lógica própria, não compartilhada) e não tem esse bug. Pendência Paga já funciona combinada no Guardador hoje (vira bloco próprio em `instanceDataGuardadorConsolidado`) — só faltam Aguardando Pagamento e Pendência de Pagamento (Rejeitado/Estorno).

- **`"user"."cpfCnpj" não é único`** (achado contra stag, 2026-10-29, testando Eleição + 19/10/2026: um favorecido tinha 2 cadastros ativos com o mesmo CPF, nenhum `deletedAt`/`bloqueado`). `buildEleicaoQuery` ligava `"user"` por `pu."cpfCnpj" = opu."operadoraCpfCnpj"` — com CPF duplicado isso faz fan-out (a mesma ordem vira 2 linhas, dobrando o valor dela no total do dia). Corrigido ligando por `pu."permitCode" = opu."idOperadora"` (a chave do operador, não o CPF dele). Outros lugares do código que ainda ligam `"user"` por `cpfCnpj` (`relatorio-novo-remessa-movimentacao.repository.ts`, `relatorio-novo-remessa-consolidado.repository.ts`) têm o mesmo risco e não foram corrigidos ainda — fora do escopo desse fix (só Eleição estava em teste).

### Relatório Extrato Bancário

Único dos três relatórios legados (`analitico`, `sintetico`, `extrato-bancario`) com endpoint ativo (`GET /cnab/relatorio/extrato`, `RelatorioExtratoBancarioRepository`); ver "Áreas frágeis" sobre o estado dos outros dois.

- **Intervalo de data invertido ignora o filtro em vez de rejeitar** (ADR 0015, 2026-11-03, [issue #1276](https://github.com/RJ-SMTR/api-cct/issues/1276)). Se `dataFim < dataInicio`, a condição que aplica o `BETWEEN` não bate e a query roda sem filtro de data nenhum, trazendo todo o histórico de lançamentos. Confirmado como bug a corrigir (não comportamento aceito); correção ainda não feita.
- **`conta` só distingue dois grupos** _(a confirmar)_: `'cett'` mapeia para `loteServico='1'`; qualquer outro valor (incluindo ausente) mapeia para `loteServico='2'`. O glossário lista três Pagadores (`CETT`, `ContaBilhetagem`, `ContaRotativo`) — não está confirmado se `ContaBilhetagem` e `ContaRotativo` devem mesmo cair juntos em `loteServico='2'` sem distinção nessa tela, ou se falta um terceiro valor de `conta`.
- **`valorSaldoInicial` é o saldo do lote do arquivo de retorno, não um saldo corrente** _(a confirmar)_. Cada linha de lançamento carrega o `valorSaldoInicial` do `extrato_header_lote` ao qual pertence; um período com múltiplos arquivos/lotes pode trazer vários valores de `valorSaldoInicial` diferentes na mesma lista. Não confirmado se o `app-cct` soma algo por cima disso para exibir um saldo corrente.
- **Endpoint sem checagem de papel** _(a confirmar)_: `GET /cnab/relatorio/extrato` só exige `AuthGuard('jwt')`, sem `@Roles` — qualquer usuário autenticado vê saldo inicial e lançamentos bancários da Prefeitura. Não confirmado se é intencional.
- **Filtro `operacao` compara texto livre exato, sem enum no backend** _(a confirmar)_: `descricaoHistoricoBanco = ANY($1::text[])`, sem tabela/lista de valores possíveis em `relatorio/`. Não confirmado de onde o `app-cct` tira as opções mostradas no filtro.

### Conciliação do extrato bancário (`extrato-contas/detalhe`)

Detalhes em ADR 0024 (2026-12-10). Nada no banco liga `extrato_detalhe_e` a `detalhe_a`, então a conciliação casa pela conta (pagador), pela data de vencimento e pelo valor.

- **Saída** (`PAGAMENTO A FORNECEDOR`/`PAG FORNEC`, débito): o banco lança um bloco = `header_arquivo` × (TED `41` | crédito em conta `01`+`05`). Às vezes junta blocos do mesmo dia numa linha só. O valor inclui os pagamentos que voltam depois como devolução.
- O bloco não leva os rejeitados antes do débito (status 4, ocorrência diferente de `02`).
- O bloco não leva a parte da Intersul, que vira um `DEBITO AUTORIZADO` separado: 5% do valor cheio desde 09/2026 (às vezes debitado dias depois) e, de 03 a 08/2026, o valor do débito do mesmo dia.
- **Devolução** (`DEVOLUCAO DE TED`/`EST PG FOR`, crédito): um `detalhe_a` do mesmo pagador, no mesmo dia e com o mesmo valor, com status 4 (ocorrência diferente de `00`/`BD`) ou 5.
- O status 5 conta como devolução porque a pendência paga sobrescreve o motivo para `00` e a tabela `ocorrencia` fica vazia.
- Valores repetidos no dia não têm como ser desempatados: a resposta marca `ambiguo` e lista todos.
- **Fluxo antigo** (até 02/2025, sobretudo 2024): o `detalhe_a` não tem `ordem_pagamento_agrupado_historico`. A ocorrência do retorno fica só em `detalhe_a.ocorrenciasCnab`: `00` pago, `02` devolvido (vira `EST PG FOR`), `AL`/`AE`/`AM` rejeitado antes do débito. Um arquivo todo rejeitado não entra em nenhuma saída. Vale para as contas Bilhetagem e CETT (adendo de 2026-12-14 no ADR 0024).

### Pagamento

- **Janelas de pagamento.** Ordens de sexta a segunda são pagas na terça seguinte; ordens de terça a quinta são pagas na sexta seguinte (`calcularPeriodoPagamento`, `src/cron-jobs/cron-jobs.service.ts`). Vale para modais e consórcios (confirmado por Matthew em 2026-09-30).
- **Sincronismo e agrupamento** rodam de hora em hora entre 09:00 e 21:00 GMT (06:00 a 18:00 BRT), com lock distribuído para não haver duas execuções ao mesmo tempo. Há um job para modais e outro para guardadores.
- **A geração de remessa não é automática.** Os jobs `generateRemessaVLT` (corpo vazio), `generateRemessaVanzeiros` e `generateRemessaEmpresa` (chamadas comentadas) não geram remessa.
- **Processo manual de pagamento** (débito técnico, TD-9) _(confirmado por Matthew em 2026-09-30)_: no dia de pagamento coloca-se uma chamada em `onModuleLoad` de `CronJobsService` (`remessaModalExec`, `remessaGuardadorExec` ou `remessaConsorciosExec`), faz-se o deploy (a remessa roda quando o app sobe) e depois remove-se a chamada. **Por padrão `onModuleLoad` não chama geração de remessa**: a linha `await this.remessaModalExec(true)`, que existia na `main` em `c83718e2` e gerava remessa dos modais a cada boot, foi removida em 2026-09-30 (pedido de Matthew). `remessaPendenteExec` reprocessa pendentes por `GET .../financial-movement` (`src/pendentes/pagamento-pendente.controller.ts`).
- **Escopo de cada gatilho** (estado da `main`): `remessaModalExec` e `remessaGuardadorExec` trabalham com o dia de hoje; `remessaConsorciosExec` só roda na terça ou na sexta e usa o intervalo de 4 (terça) ou 3 (sexta) dias atrás até ontem. `remessaGuardadorExec` apaga os agrupamentos do dia antes de gerar (`limparAgrupamentos`); nos outros dois essa chamada está comentada.
- **Pagamento único** (`pagamentoUnico`): usa o pagador `CETT`, pula o agrupamento em `geradorRemessaExec` e seleciona as ordens por `getOrdensUnicas`.
- **Agrupamento de ordens.** Agrupa por favorecido e `TransacaoAgrupado`; a data da ordem do BigQuery é ignorada e usa-se o dia de pagamento (ou da tentativa); o valor é somado (diagrama `cct dados conceitual`). Serve para não repetir no extrato as inúmeras transações dos vanzeiros.
- **Sincronismo de transações com ordens.** Cada transação é associada à primeira ordem: ordem de D1, depois D2, depois D3 a D6; havendo duplicidade, vale a criada mais recentemente (`ItemTransacao.id` maior); ordens canceladas (status 5) são ignoradas (`docs/bilhetagem/sincronismo`).
- **Desconto de consórcio** (ADR 0025, 2026-12-16). `PagamentoConsorcioService.prepararPagamentos` grava o pagamento já líquido: `valorLancamento` é o bruto menos todos os descontos, `valorRealEfetivado` é o bruto menos os retidos, e `desconto_consorcio_aplicado` guarda quanto cada um retirou. O desconto em R$ sai uma vez por ciclo; cada preparo retira só o que falta dele. Se os descontos de um ciclo alcançam as ordens desse ciclo, ficam limitados a elas e o resto do pagamento é pago, com aviso; só um pagamento que ficaria zerado deixa o consórcio fora da remessa. Com os 5% da Intersul cadastrados como `debito_a_parte`, não se edita mais o Valor BI para 95%.
- **Transferência Arrecadação** (ADR 0026, 2026-12-17). Valor a transferir = necessário do ciclo − já transferido + pendência dos 8 ciclos anteriores. Situações: `aguardandoAprovacao`, `cancelado`, `enviando`, `enviado`, `erroEnvio`, `efetivado`, `rejeitado`; `enviando`, `enviado` e `efetivado` contam como já transferido. O job só prepara; enviar exige aprovação de Admin Master ou Admin Master TI, que recalcula e cancela o preparo se o valor mudou. O retorno trata as linhas de transferência antes do casamento por CPF/CNPJ e não as liga a favorecidos.
- **Pagamento indevido.** Ao surgir nova ordem, o valor primeiro é abatido do saldo em `pagamento_indevido`; só o que sobrar sai dos fundos da Prefeitura; o favorecido vê a mensagem "T1 - Pagamento indevido" (`docs/bilhetagem/pagamentos-indevidos`; a remessa consulta o saldo por nome do favorecido em `PagamentoIndevidoService.findByNome`).
- **Retorno e extrato** são lidos do SFTP a cada 30 minutos (`*/30 * * * *`). O retorno é casado com o `DetalheA` pelo CPF/CNPJ do `DetalheB` e pelo valor do lançamento, e não por id. Pelos comentários do código, não devem rodar enquanto a remessa é gerada.

### Próximo pagamento (Dashboard de Pagamentos)

Decisões de 2026-12-03 (Rayanne), validadas no banco local restaurado do dump de produção de 23/11/2026. Spec: claude.ai/artifact/51Dbuwk8Gp9saHcQfcJ58Z.

- **O que a tela responde:** quanto cada conta pagadora precisa ter no próximo pagamento, por consórcio/modal. Só **Bilhetagem** (consórcios e modais) e **CETT** (gratuidade dos modais). Rotativo (guardador) e pagamento único ficam fora.
- **Sem saldo na v1.** O sistema não tem saldo das contas pagadoras: a conta Bilhetagem (`000600071084`) nunca recebeu extrato; o extrato da CETT chega gravado como `006000071083` (o `PagadorContaEnum.CETT` é `000600071083`) e parou em 01/01/2026; o único extrato recente é da conta `000575278026` (Secretaria Municipal de Transportes), com saldo sempre 0,00. Saldo e folga ficam para quando a Caixa enviar o extrato das contas.
- **O valor vem da soma das ordens do ciclo, não das OPAs.** Na véspera só os modais estão agrupados (cerca de 18% da Bilhetagem): os consórcios são agrupados no dia do pagamento. A soma de `ordem_pagamento.valor` por `dataOrdem` bate com as OPAs do dia seguinte (consórcios de 13 a 16/11: R$ 19.900.653 em ordens × R$ 19.900.654 em OPAs). Para a CETT, soma de `valorGratuidade` dos modais (a gratuidade só é agrupada no dia da remessa); ficou de 0,04% a 0,07% acima do remetido.
- **O valor da véspera é final.** As ordens vêm da Jaé e só mudam depois se houver erro de processamento lá (confirmado por Rayanne, 2026-12-03).
- **Data de pagamento vem da OPA.** Usa a data mais frequente em `ordem_pagamento_agrupado.dataPagamento` das OPAs da Bilhetagem das ordens do ciclo; os modais são agrupados ao longo do ciclo, então ela existe desde o primeiro dia. Só sem nenhuma OPA usa a data de `calcularPeriodoPagamento`, como "prevista". Motivo: em feriado elas diferem. O ciclo de 17 a 19/11/2026 seria pago na sexta 20/11 (Consciência Negra) e foi gravado para a segunda 23/11, e a terça 24/11 manteve o próprio ciclo.
- **Qual pagamento mostrar por padrão:** o primeiro ainda pendente entre o ciclo anterior e o atual. O do ciclo anterior vale se a data de pagamento dele é depois de hoje, ou é hoje e nenhuma OPA dele foi enviada ao banco (`statusRemessa` ≥ 1). Sem isso, em 21 e 22/11/2026 a tela mostraria o pagamento de 24/11 e esconderia o de 23/11. "Hoje" é a data de Brasília.
- **O remetido pode ser menor que a previsão.** Em 17/11/2026 a remessa da Bilhetagem saiu 1,8% abaixo das OPAs, só em Santa Cruz, Internorte e Transcarioca (abatimentos). Nenhuma pendência de outro ciclo entrou nos pagamentos de 10, 13 e 17/11.
- **Descontos dos consórcios** (ADR 0025): mesmo cálculo do preparo, só para consulta. Ordens já preparadas usam o que foi aplicado; as demais, o cadastro atual. O necessário na conta abate só os `retido`.
- **Nunca houve rejeição por saldo insuficiente** (`HF`) em nenhuma conta; as rejeições são `02`, `AL`, `HO`, `AM` e `AR`.

### Lançamento financeiro

- **Datas padrão:** dia 05 (1ª quinzena) e dia 20 (2ª quinzena) (`docs/lancamento/requisito`).
- **Status** (`LancamentoStatus`): gerado → autorizado parcial (1ª aprovação) → autorizado (2ª aprovação) → remessa enviado → pago; ou erro; ou cancelado. Ler retorno decide entre pago e erro (`docs/lancamento/estado`).
- **Papéis:** lançador financeiro cria e edita/deleta lançamentos em `gerado`; aprovador financeiro autoriza (1ª e 2ª vez) e edita/deleta os `autorizado parcial` e `autorizado`; admin master tem tudo (`docs/lancamento/caso-de-uso`, sem os nomes).
- **Envio:** o cron de remessa na data do lançamento envia; hoje esse cron não está ativo (ver "A geração de remessa não é automática").

### Usuários

- **Ciclo do usuário:** register → upload de planilha → concluir cadastro → ativo/inativo. **Histórico de email (convite):** queued → sent → used; reenvio pelo cron `bulkResendInvites` todo dia 15 às 11:45 BRT; `bulkSendInvites` usa a cron das settings e `bulkSendInvitesFixedTime` roda todo dia às 10:30 GMT (`docs/bilhetagem/estado-usuario-historico-email.drawio`).
- **Upload de planilha (`POST /users/upload`) mitigado, não corrigido, contra as CVEs do `xlsx`** (ADR 0003, 2026-10-08). `xlsx.read`/`sheet_to_json` (`users.service.ts`) parseiam um arquivo controlado por quem faz upload; o pacote `xlsx` tem CVEs de Prototype Pollution/ReDoS sem fix no npm (TD-11). Mitigação: limite de 10 MB no `FileInterceptor`, sniff real de conteúdo (não só o `mimetype` do client, hoje falsificável) antes do parse, e isolamento do parse em `worker_thread` com timeout de 10s (necessário porque `xlsx.read` é síncrono e bloqueia a thread única do Node — um timeout sem worker não interrompe o bloqueio). O endpoint exige JWT mas não tem `@Roles`; se deveria restringir a admin ficou como pergunta em aberto, não resolvida aqui.
- **Data dos dados bancários** (`user.bankDataUpdatedAt`, issue #1192): gravada sempre que o valor de `bankCode`, `bankAgency`, `bankAccount` ou `bankAccountDigit` muda de fato, inclusive no primeiro preenchimento; reenviar o mesmo valor não conta. `previousBankCode` continua sendo preenchido só na troca de banco. Na tela de Dados Bancários: sem `previousBankCode` → "Primeiro cadastro realizado em: `bankDataUpdatedAt`"; com `previousBankCode` → "Banco anterior" + "Última atualização em: `bankDataUpdatedAt`"; coluna `null` (nunca preencheu) → nenhuma data.

## Arquitetura em camadas

A `main` é organizada por feature (`src/users`, `src/cnab`, `src/cron-jobs`...). A direção dos imports vale pelo **papel do arquivo**, dado pelo sufixo: `controller → service → repository`, e `utils` não depende dos três. Proibido:

- `*.controller.ts` importar `*.repository`
- `*.service.ts` ou `*.repository.ts` importar `*.controller`
- `*.repository.ts` importar `*.service` (12 imports em 9 arquivos hoje, aceitos como legado na baseline: TD-8)
- `src/utils/**` importar controller, service ou repository

Não são impostos: acesso direto ao banco (`InjectRepository`, `DataSource`, `createQueryBuilder`) fora de repositories e imports entre features.

## Áreas frágeis

- **Relatórios v2 em períodos largos** (ADR 0023, medido em produção em 2026-11-12). O Consolidado v2 e a Movimentação Financeira v2 levaram 9 s e 17 s em 3 meses, 17 s e 32 s em 6 meses, e o de 1 ano não respondeu em 3,5 min. Causas: `findGroupedRows` traz todas as linhas para o Node; `findPage` recalcula o resumo em cada página; o cast `::date` dos filtros (ADR 0005) impede índice comum; e não há timeout em nenhuma camada. Se não há `statement_timeout`, a consulta continua no banco depois que o usuário desiste.
- **`relatorio-analitico`/`relatorio-sintetico` não funcionam hoje — e `relatorio-extrato-bancario` é o único dos três de fato em uso** (achado em 2026-11-03, na entrevista de RN desta tela). `RelatorioAnaliticoRepository.findAnalitico` não tem nenhum endpoint (nem comentado) — código morto desde sempre. `GET /cnab/relatorio/sintetico` existe, mas a chamada a `findSintetico` está comentada em `relatorio-novo-remessa.controller.ts:130-132`; o endpoint sempre retorna `''`. Antes de investir em corrigir ou documentar regra de negócio dessas duas, confirmar com produto se ainda são necessárias. `relatorio-extrato-bancario.repository.ts` (endpoint `GET /cnab/relatorio/extrato`) é o único vivo — ver "Regras de negócio" abaixo.
- **SQL cru concatenado em `relatorio-analitico`/`relatorio-sintetico`/`relatorio-extrato-bancario` foi parametrizado** (2026-10-27, branch `refactor/relatorio-parametrizar-queries`, commits `be915393`/`3de2f328`/`a377bae7`, já mesclada em `stag`). As três queries usam bind (`$1, $2...`) hoje; cada uma ganhou um spec de integração de caracterização (`*.repository.integration.spec.ts`, roda só com `RUN_RETORNO_DB_TESTS=1` contra um Postgres descartável) que documenta o comportamento atual, não regra de negócio validada. Um bug pré-existente de interpolação sem aspas ficou de propósito (`RelatorioSinteticoRepository.getQueryApagar`, combo `favorecidoNome=['Todos']` + `consorcioNome` definido) — registrado em TD-16, não corrigido no refactor.
- **Testes.** Em 2026-09-30, dos 42 specs do app 25 passam, 13 falham (TD-1) e 4 estão ignorados. Cobertos: agentes, antifraude, mail, relatórios do novo-remessa e `retorno.service`. Sem teste funcionando: `cron-jobs.service`, cliente SFTP, extrato bancário e receitas de bilhetagem. Mudanças em pagamento pedem testes antes e cuidado extra na revisão.
- **Specs desabilitados de propósito.** `cron-jobs.service.spec.ts` (ignorado) e o cliente SFTP (8 blocos em `xdescribe`): SFTP e cron jobs nunca terão testes automatizados (TD-6, descartado). O gate também não enxerga testes pulados dentro de suítes que passam (TD-7).
- **Código de pagamento em desenvolvimento ativo** (commits de 2026-09-29): o sincronismo de guardadores usa data fixa (`new Date('2026-09-29')`); o job `sincronizarEAgruparOrdensPagamentoGuardador` chama o método dos modais; em `submitCnabRemessa` o `return` está num `finally` e o caminho é definido antes do upload, então uma falha de upload pode deixar o header como `remessaEnviado`. São observações do código, não decisões.
- **Lógica antiga de "sexta de pagamento" semanal é legado** (confirmado por Matthew em 2026-09-30: ninguém mais usa). A regra vigente é terça e sexta (`calcularPeriodoPagamento`). O código antigo ainda existe (`nextFriday` em `src/utils/payment-date-utils.ts`, DTOs, entidades, extrato e receitas): não o use como referência nem o estenda em código novo.
- **`RemessaService.prepararRemessa` não aguardava `atualizaStatusRemessa`** (ADR 0006, 2026-10-19), nem este aguardava `saveStatusHistorico` — 4 floating promises num loop sequencial. Já era contornado em `remessa-retorno.integration.spec.ts` por um helper de polling (`esperarStatusPai`) com comentário explícito sobre a causa. Corrigido com `await` nos 4 pontos; nenhuma mudança de assinatura ou regra de negócio. Não havia nenhum spec para `remessa.service.ts` antes desta correção.
- **Trigger `user_update_trigger` em `"user"`** (fora das migrations; capturado em `local_dev_example/sql/prod-routines.sql`): grava cada UPDATE em `user_changes_log`. A função `user_update_function` usa `OLD.permitCode` sem aspas e quebra com `record "old" has no field "permitcode"`; no banco local, com essa versão, todo UPDATE em `"user"` falha (visto em 2026-10-09). Não confirmado se produção tem a mesma função ou o trigger desativado. Migrations que fazem UPDATE em massa em `"user"` devem desativar o trigger e restaurar o estado (ex.: `1791300000000-AddBankDataUpdatedAtToUser`).

## Decisões

- **Validação por ratchet, não por limpeza** (2026-09-30, Matthew). A base tem falhas (13 suítes, 276 erros de eslint); o gate impede que piore, sem exigir consertar tudo antes. O custo dessa escolha está em TD-4.
- **Base do trabalho:** a `main` é a branch principal e a `homol` a secundária (2026-09-30, Matthew). O CI de validação cobre `main`, `homol` e `hmg`.
- **Sem testes para SFTP e cron jobs, nunca** (2026-09-29, Matthew). Cobertura futura do fluxo de pagamento deve mirar os serviços de `src/cnab/novo-remessa/`.
- **Política de testes:** lógica de negócio nova ou alterada exige spec ao lado, com TDD; depois rode `npm run validate:update-baseline` para o gate proteger o teste novo (2026-09-30, Matthew).
- **Fronteiras de arquitetura com `no-restricted-imports` do ESLint, por sufixo de arquivo** (2026-09-30, Matthew), não `dependency-cruiser` nem teste próprio: zero dependências novas e as violações existentes entram na baseline de eslint. Limite conhecido: o casamento é pelo texto do import, e um erro novo pode ser compensado se o mesmo arquivo corrigir outro erro de eslint no mesmo commit.
- **Limites do agente: bloquear o destrutivo, pedir confirmação para o arriscado** (2026-09-30, Matthew), em `.claude/settings.json` versionado. Não é sandbox: a negação de leitura vale só para a ferramenta de arquivos, não para `cat`/`grep` no shell. Node fixado em 18.16.0. `env-example` mantém o nome porque `docker-compose.ci.yaml` e o CI e2e o usam.
- **Hook local** roda só build e specs relacionados aos arquivos staged; prettier não é imposto e eslint fica no CI.
- **Documentos de trabalho do fluxo de IA** (`docs/PRD.md`, `docs/TASKS.md`, `docs/tasks/`, `docs/task-runs/`, `docs/archive/`) ficam fora do git. `CONTEXT.md`, `docs/adr/` e `docs/TECH-DEBT.md` são versionados.
- **Trabalho refeito sobre a `main`** (2026-09-30): uma primeira versão foi feita sobre a `master`, que tem outra estrutura de pastas; foi descartada e refeita a partir da `main`.
- **Uma única coluna de data bancária** (2026-10-09, Matthew, #1192). Rejeitado: duas colunas (`bankDataCreatedAt` + `bankDataUpdatedAt`). Limitação aceita: quem altera só agência/conta/dígito, sem trocar o banco, continua vendo "Primeiro cadastro realizado em", agora com a data dessa alteração. Backfill: `updatedAt` para quem tem `previousBankCode` e `createdAt` para quem tem dados bancários sem `previousBankCode` (as datas que a tela já mostrava), então a data de quem tinha `previousBankCode` é aproximada.
- **Escopo da parametrização de SQL em relatório restrito a 3 arquivos sem parâmetro algum** (2026-10-27, Rayanne). `relatorio-analitico.repository.ts`, `relatorio-sintetico.repository.ts` e `relatorio-extrato-bancario.repository.ts` são os únicos com concatenação crua; o resto de `relatorio/` já é parametrizado e não entra neste refactor. Sem mudança de índice, paginação, cache ou regra de negócio — só a forma de montar o SQL (texto fixo + `$1, $2...` via `queryRunner.query(sql, params)`, mesmo estilo de `novo-remessa-query-builder.ts`).
- **Specs de integração contra Postgres local antes do refactor de parametrização** (2026-10-27, Rayanne). Dado o histórico de bugs sutis de `DISTINCT`/contagem na mesma área de relatórios (ADRs 0007/0011/0012), specs unitárias comparando só o texto do SQL gerado não bastam — não provam que o Postgres interpreta os parâmetros do jeito certo. Specs de integração (padrão de `relatorio-guardador-financial-movement.integration.spec.ts`, gate `RUN_RETORNO_DB_TESTS=1`) capturam o resultado real antes e depois da mudança para os 3 repositórios.
- **Reescrita unificada da Movimentação Financeira (Permissionário + Guardador), re-derivada da regra de negócio, não um port do SQL atual** (ADR 0021, 2026-11-06, Rayanne). Rollout em paralelo com testes de paridade obrigatórios contra a implementação atual antes de qualquer cutover; primeiro corte cobre todas as sub-queries (base, Pendência Paga, Pendência de Pagamento, Pendentes, Eleição, STUC-Gratuidade) dos dois perfis de uma vez, sem cortes incrementais por categoria. Checklist de aceite: cada regra dos ADRs 0001–0020 precisa de teste de paridade próprio. O bug conhecido de tie-breakers do cursor do Permissionário (ADR 0002) é corrigido, não reproduzido — divergência intencional. Export (CSV/XLSX/PDF) entra no escopo. Mudanças de DTO vêm com o ajuste correspondente em `app-cct/src/app/store/reportSlice.js` na mesma entrega. **Atualização de 2026-11-09**: a implementação nova expõe rotas HTTP próprias em produção (`.../v2/report/...`, `.../v2/guardador/report/...`), não só um teste isolado, para comparação lado a lado com dados reais antes do cutover; destino final das rotas `v2` fica para o momento do cutover.
- **Desempenho dos relatórios v2** (ADR 0023, 2026-11-12, Rayanne): timeout de 120 s nas queries dos relatórios (504 com mensagem) e de 130 s mais cancelamento na tela; Consolidado agregado no banco; resumo da Movimentação Financeira calculado só na primeira página e em SQL; índices de expressão (`col::date`) e nas chaves de join, com `CONCURRENTLY`. Limite de período descartado.

### Visualização de valores sem agrupamento

- **Ordens nunca agrupadas por falta de cadastro bancário ficam "órfãs" para sempre** (2026-10-28, ADR 0013). `P_AGRUPAR_ORDENS` roda numa janela de tempo fixa (`sincronizarEAgruparOrdensPagamento`, de hora em hora); se o favorecido não tinha dados bancários nesse momento, a captura em `ordem_pagamento` fica com `ordemPagamentoAgrupadoId IS NULL` e nunca é reprocessada (a janela daquela semana não roda de novo). Isso é diferente de uma ordem agrupada que falhou no banco (`statusRemessa = 4`): essa tem `ordemPagamentoAgrupadoId` preenchido e segue pelo caminho normal de `semanal`.
- **"Valores da semana" sem agrupamento usa uma rota própria** (`GET ordem-pagamento/semanal-sem-agrupamento`, ADR 0013): consulta `ordem_pagamento` direto por `userId` + janela de pagamento (mesmo cálculo de `findOrdensPagamentoAgrupadasByOrdemPagamentoAgrupadoId`), sem o `INNER JOIN` em `ordem_pagamento_agrupado`. Front-end (`Table.js`/`extractSlice`) usa esse caminho quando `ordemPagamentoAgrupadoIds` vem nulo no mês, e mostra um aviso fixo de pendência por cadastro bancário — não tenta adivinhar outros motivos.

## Perguntas em aberto

- Significado de negócio de guardador, agente e antifraude _(a confirmar)_.
- O workflow `validate.yaml` ainda não rodou no GitHub; falta um PR de teste e configurar o check como obrigatório na proteção de branch.
- **Relatório Analítico/Sintético ainda são necessários?** (2026-11-03). Nenhum dos dois responde chamada real hoje (ver "Áreas frágeis"); antes de corrigir bugs ([issue #1277](https://github.com/RJ-SMTR/api-cct/issues/1277)) ou escrever RN pra eles, confirmar com produto se devem ser reativados, mantidos mortos ou removidos.
- **TEC nunca aparece no Analítico** (2026-11-03, achado em código morto): nem agregado por consórcio nem por favorecido, diferente de STPC/STPL. Sem confirmação se é lacuna ou intencional.
- **Datas de pagamento projetadas no Sintético "A Pagar" divergem de `calcularPeriodoPagamento`** (2026-11-03): o `CASE` inline de `getQueryApagar` soma deltas diferentes por dia da semana (para terça/quarta/quinta, uma janela inteira depois do esperado pela regra central). Pode ser intencional (projeção da próxima janela, já que a atual ainda não fechou) ou lógica duplicada desatualizada — não mexer sem confirmar, já que afeta data de pagamento exibida.
- **`datatransacao` no Sintético "Não a Pagar" só é calculado para VLT** (2026-11-03): o `CASE` não tem `ELSE`, então todo outro consórcio/entidade mostra essa coluna `NULL`. Não confirmado se é esperado.
- **A exportação v2 reexecuta a CTE inteira a cada lote de 500 linhas** (`FinancialMovementV2ExportService.streamBaseRows`, 2026-11-12). Um período largo custa cerca de (linhas / 500) execuções da consulta pesada. Ficou fora do ADR 0023; decidir se a exportação passa a usar um cursor de servidor (`DECLARE CURSOR`) ou uma tabela temporária.
