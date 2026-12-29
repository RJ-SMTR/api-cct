# Consórcio Metrorio Specification

Origem: issue RJ-SMTR/app-cct#715 — "Criação e inserção de novo consorcio Metrorio".

> **Nota de implementação (atualizada 2026-12-29):** o P1 (MVP) já está implementado em `stag`, mas com nomenclatura e desenho de endpoint diferentes do previsto nesta spec:
> - A constante usada no código é **`'Metrô'`** (export `METRO`), não `'Metrorio'`/`METRORIO`. O header de arquivo é `HeaderName.METRO`, o tipo de agendamento é `'metro'`.
> - Não existe rota dedicada `pagamentos/metrorio/*`. O Metrô reusa os endpoints `pagamentos/consorcios/{preparar,gerar-remessa,enviar-banco,preparo}` com `consorcio=Metrô` no corpo/query — o mesmo mecanismo de "pagamento individual" que já existia para TUSE/GTU.
> - O sincronismo do BigQuery do Metrô **não** é feito dentro do preparo (como dizia METRO-07); ele entra pela lista `CONSORCIOS_E_MODAIS_SINCRONIZADOS` do job horário já existente (`ordem-pagamento.service.ts`), e o preparo do Metrô só agrupa o que já foi sincronizado.
> - Há tratamento de feriado (`periodoDoMetro`, tabela `feriado`), apesar de esta spec listar "Calendário de feriados" como Out of Scope — foi adicionado durante a implementação.
> - P2 (telas do app-cct) e P2/P3 de relatórios e documentação (`CONTEXT.md`, `docs/rn/`) **continuam pendentes**: `Metrô` ainda não está na lista de `consorcio-resolver.ts` nem em `CONTEXT.md`.
> - Ver tabela de rastreabilidade abaixo para o status por requisito.

## Problem Statement

O Metrorio passa a receber pela CCT, mas o sistema só conhece os 9 consórcios atuais, todos pagos em janelas de terça/sexta. Falta sincronizar as ordens do Metrorio do BigQuery, pagá-las num ciclo D+1 (dia útil seguinte) com remessa própria e permitir que o financeiro agende e opere esse pagamento como já faz com os consórcios.

## Goals

- [x] Ordens do Metrô sincronizadas do BigQuery para `ordem_pagamento` e pagas em D+1 útil, numa remessa CNAB separada da remessa dos consórcios.
- [x] Zero mudança no conjunto de favorecidos e no período do pagamento terça/sexta dos 9 consórcios atuais e dos modais.
- [ ] Financeiro consegue agendar (seg–sex) o preparo do Metrô e gerar/enviar a remessa **pela tela** — backend pronto (reusando `pagamentos/consorcios/*` com `consorcio=Metrô`); tela do app-cct não verificada nesta revisão.

## Out of Scope

| Feature | Reason |
| --- | --- |
| Inserir o usuário Metrorio por migration/seed | Decisão (2026-12-17): o usuário é cadastrado pelo sistema (`POST users` / upload), como TUSE e GTU; CNPJ e conta bancária não vão para o git. A spec só fixa os campos obrigatórios e um SQL de conferência. |
| Geração e envio automáticos da remessa | TD-9 / `src/cron-jobs/CLAUDE.md`: gerar e enviar continuam manuais. O agendamento só prepara. |
| Calendário de feriados | O sistema não tem calendário de feriados. Em feriado o financeiro pausa o agendamento e prepara manualmente o intervalo no próximo dia útil (tela aceita intervalo livre). |
| Dashboard "Próximo pagamento" | Assume ciclo terça/sexta para todos; adaptar a um ciclo diário é outra feature. |
| Pendências/retentativas do Metrorio (telas de pendentes) | v1 cobre o primeiro pagamento; retentativa entra depois, se houver rejeição. |
| Gratuidade do Metrorio | Gratuidade (CETT) existe só para modais. |
| Antifraude, listas só de modais, `FavorecidoEmpresa*Enum`, lançamentos | Não se aplicam a um consórcio novo pago pela Bilhetagem. |
| CNPJ institucional em `INSTITUTIONAL_CPF_CNPJ`/`NOT_CPF_FILTER` | Depende do CNPJ real, desconhecido; entra quando o cadastro existir. |

---

## Assumptions & Open Questions

| Assumption / decision | Chosen default | Rationale | Confirmed? |
| --- | --- | --- | --- |
| Nome do consórcio no BigQuery (`cadastro.consorcios.consorcio`) | `'Metrorio'`, numa constante única `METRORIO` | Usuária mandou assumir; não foi possível consultar o BigQuery (gcloud sem credencial). Trocar o nome = trocar uma constante. | y |
| `id_consorcio` do Metrorio | Desconhecido; vira o `permitCode` do usuário no cadastro | A ordem acha o usuário por `permitCode = idConsorcio` (`resolverUsuarioDaOrdem`). | y (pendência de cadastro) |
| Ciclo D+1 | Dias úteis: ter–sex paga D-1; segunda paga sex+sáb+dom; sáb/dom sem pagamento | Decisão da usuária (2026-12-17). | y |
| Execução | Novo tipo de agendamento `metrorio` (seg–sex) que sincroniza e prepara; gerar/enviar manuais em `pagamentos/metrorio` | Decisão da usuária (2026-12-17). | y |
| Feriado | Sem tratamento automático; agendamento roda mesmo em feriado | Não há calendário de feriados no sistema. | y (decorre da decisão de dias úteis + preparo manual) |
| Pagador | `contaBilhetagem`, igual aos consórcios | Consórcios pagos pela Bilhetagem (CONTEXT.md, Pagador). | n — padrão razoável |
| Data de pagamento | Dia da execução (início do dia de Brasília), igual a `PagamentoConsorcioService` | Mesmo comportamento do preparo dos consórcios. | n — padrão razoável |
| Remessa separada | `HeaderName.METRORIO` (`remessaName = 'METRORIO'`) | `gerarHeaderArquivo` reaproveita header aberto do mesmo nome: com `CONSORCIO`, numa terça/sexta o Metrorio entraria no arquivo dos consórcios. Precedente: `GRATUIDADE_PENDENTE`. | n — exigência técnica |
| Sincronismo antes do preparo | O preparo do Metrorio sincroniza o próprio período do BigQuery antes de agrupar | O job horário usa `calcularPeriodoPagamento`; numa terça/sexta de manhã a janela já virou e D-1 não é sincronizado. | n — exigência técnica |
| Documentação no git | `docs/specs/consorcio-metrorio/` | Pedido da usuária (2026-12-17); `docs/**` não dispara o deploy de produção (`cd.yaml`). | y |

**Open questions:** none - all resolved or logged above.

---

## User Stories

### P1: Metrorio sincronizado, fora do ciclo terça/sexta ⭐ MVP

**User Story**: Como financeiro, quero que as ordens do Metrorio cheguem do BigQuery sem que ele entre no pagamento de terça/sexta dos consórcios, para não pagá-lo duas vezes.

**Why P1**: Sem ordens não há pagamento; sem a separação há risco de pagamento em dobro.

**Acceptance Criteria**:

1. The system SHALL define the consortium name `Metrorio` in a single exported constant `METRORIO`, referenced by every consortium list that includes it. <!-- METRO-01 -->
2. The system SHALL include `Metrorio` in the list of consortia synchronized from BigQuery (hourly job and `CONSORCIOS_E_MODAIS_SINCRONIZADOS`), together with the 9 current consortia. <!-- METRO-02 -->
3. The system SHALL keep the Tuesday/Friday consortium list (`remessaConsorciosExec`, `PagamentoConsorcioService` for `pagamentos/consorcios`, agendamento tipo `consorcios`) equal to exactly `VLT, Intersul, Transcarioca, Internorte, MobiRio, Santa Cruz, MOBI-Rio BUM, TUSE, GTU`, without `Metrorio`. <!-- METRO-03 -->

**Independent Test**: spec das listas: `Metrorio` ∈ sincronizados, `Metrorio` ∉ ciclo terça/sexta, ciclo terça/sexta com os 9 nomes.

---

### P1: Período do ciclo D+1 útil ⭐ MVP

**User Story**: Como financeiro, quero que o pagamento do dia cubra o dia útil anterior (e a segunda cubra o fim de semana), para pagar o Metrorio em D+1.

**Why P1**: É a regra de negócio nova da issue.

**Acceptance Criteria**:

1. WHEN the execution date is Tuesday, Wednesday, Thursday or Friday THEN the system SHALL return the Metrorio period with `dataInicio` = `dataFim` = execution date minus 1 day. <!-- METRO-04 -->
2. WHEN the execution date is Monday THEN the system SHALL return the Metrorio period from the previous Friday to the previous Sunday (3 days). <!-- METRO-05 -->
3. IF the execution date is Saturday or Sunday THEN the system SHALL return no Metrorio period (`null`). <!-- METRO-06 -->

**Independent Test**: spec de `agendamento-pagamento.utils` com uma data de cada dia da semana (ex.: semana de 2026-12-14 a 2026-12-20).

---

### P1: Preparar, gerar e enviar a remessa do Metrorio ⭐ MVP

**User Story**: Como financeiro, quero preparar, gerar e enviar a remessa do Metrorio separada da dos consórcios.

**Why P1**: É o pagamento em si.

**Acceptance Criteria**:

1. WHEN `POST pagamentos/metrorio/preparar` is called with `dataInicio`/`dataFim` THEN the system SHALL synchronize from BigQuery the orders of `['Metrorio']` for that interval before grouping. <!-- METRO-07 -->
2. WHEN the Metrorio preparation runs THEN the system SHALL group only orders with `nomeConsorcio = 'Metrorio'` (pagador `contaBilhetagem`, `dataPagamento` = start of today in Brasília) and prepare the remessa with header name `METRORIO`. <!-- METRO-08 -->
3. The system SHALL keep Metrorio and consortium remessas in separate `header_arquivo` rows: preparing one SHALL NOT reuse an open header (`remessaGerado`) of the other. <!-- METRO-09 -->
4. WHEN `POST pagamentos/metrorio/gerar-remessa`, `POST pagamentos/metrorio/enviar-banco` or `DELETE pagamentos/metrorio/preparo` is called THEN the system SHALL act only on header `METRORIO` and orders of `Metrorio`, with the same password check and errors as the consortium endpoints. <!-- METRO-10 -->
5. IF the BigQuery synchronization fails during the Metrorio preparation THEN the system SHALL propagate the error and SHALL NOT group or prepare the remessa. <!-- METRO-11 -->
6. The system SHALL keep the consortium endpoints (`pagamentos/consorcios/*`) calling grouping, remessa and listing with the 9-consortium list and header `CONSORCIO`, as today. <!-- METRO-12 -->

**Independent Test**: spec de `PagamentoConsorcioService` com dependências simuladas: Metrorio sincroniza → agrupa `['Metrorio']` → prepara com `HeaderName.METRORIO`; consórcios inalterados; falha no sincronismo interrompe.

---

### P1: Agendar o preparo diário do Metrorio ⭐ MVP

**User Story**: Como financeiro, quero agendar o preparo do Metrorio de segunda a sexta.

**Why P1**: Decisão da usuária: execução por agendamento.

**Acceptance Criteria**:

1. The system SHALL accept `metrorio` as an agendamento `tipo`. <!-- METRO-13 -->
2. WHEN an agendamento of tipo `metrorio` is created THEN the system SHALL accept only Monday–Friday (recurring `diasSemana` ⊆ {1,2,3,4,5}, or a `data` that falls on one of them). <!-- METRO-14 -->
3. IF an agendamento of tipo `metrorio` is created with Saturday or Sunday THEN the system SHALL reject it with the message `Escolha dias úteis (segunda a sexta) para o Metrorio.` <!-- METRO-15 -->
4. The system SHALL keep the other tipos restricted to Tuesday and Friday with their current messages. <!-- METRO-16 -->
5. WHEN a `metrorio` agendamento is due THEN the system SHALL record the execution with the Metrorio period (METRO-04/05) and run the Metrorio preparation (METRO-07/08) for that period. <!-- METRO-17 -->

**Independent Test**: spec do `AgendamentoPagamentoService` (já existe): criação com seg/sáb e execução devida numa segunda.

---

### P2: Telas do app-cct

**User Story**: Como financeiro, quero ver o Metrorio na tela de agendamento, numa tela própria de pagamento e nos filtros de relatório.

**Why P2**: O backend funciona pela API; a tela é a forma de uso no dia a dia.

**Acceptance Criteria**:

1. WHEN the user picks tipo `Metrorio` in the agendamento screen THEN the app SHALL offer Monday to Friday as days, and SHALL keep Tuesday/Friday for the other tipos. <!-- METRO-18 -->
2. The app SHALL offer a screen `Pagamentos - Metrorio` at route `pagamentos/metrorio`, using `apiBasePath="/pagamentos/metrorio"`, with the same role as `pagamentos/consorcios` (masterTi). <!-- METRO-19 -->
3. The app SHALL list `Metrorio` among the consortium options of the report filters. <!-- METRO-20 -->

**Independent Test**: testes de `agendamentoUtils` e `permissoesTelas` no app-cct.

---

### P2: Metrorio nos relatórios

**User Story**: Como financeiro, quero filtrar o Metrorio nos relatórios como os demais consórcios.

**Acceptance Criteria**:

1. The system SHALL include `Metrorio` in every backend report consortium list that TUSE/GTU belong to (`consorcio-resolver` `CONSORCIOS`, consolidado, movimentação, financial-movement and the sintético `IN` lists). <!-- METRO-21 -->

**Independent Test**: spec de `consorcio-resolver` (lista contém Metrorio).

---

### P3: Documentação e conferência do cadastro

**Acceptance Criteria**:

1. The system SHALL document in `docs/rn/` the D+1 rule and the Metrorio user requirements (`permitCode` = BigQuery `id_consorcio`, CNPJ, `bankCode`/`bankAgency`/`bankAccount`/`bankAccountDigit` filled, `bloqueado = false`) with a read-only SQL to check them, and SHALL list Metrorio in `CONTEXT.md` (Consórcio). <!-- METRO-22 -->

---

## Edge Cases

- IF the Metrorio user does not exist or lacks bank data THEN the system SHALL leave the orders ungrouped (current `p_agrupar_ordens` behavior) and the preparation SHALL return an empty list.
- WHEN the Metrorio and consortium preparations run on the same Tuesday/Friday THEN each SHALL produce its own `header_arquivo` (METRO-09).
- WHEN the Metrorio preparation runs twice on the same day THEN `p_agrupar_ordens` SHALL skip already grouped orders and the open `METRORIO` header SHALL be reused (current behavior).

---

## Implicit-requirement sweep

| Dimension | Resolution |
| --- | --- |
| Input validation & bounds | METRO-14/15 (dias permitidos); intervalo do preparo manual segue a validação atual do DTO. |
| Failure / partial-failure | METRO-11. |
| Idempotency / duplicates | Edge case "duas vezes no mesmo dia"; METRO-09; execução única por (agendamento, dia) já garantida por `uq_execucao_agendamento_dia`. |
| Auth boundaries | METRO-10 (senha no envio), METRO-19 (masterTi); controller usa os mesmos guards dos consórcios. |
| Concurrency / ordering | Agendamento já executa um preparo por vez (`emFila`); METRO-09 separa arquivos. |
| Data lifecycle | N/A because nada novo é guardado além do que o fluxo de consórcios já guarda. |
| Observability | Logs do preparo com tipo/período, como os consórcios; execução registrada em `execucao_agendamento_pagamento`. |
| External-dependency failure | METRO-11 (BigQuery). SFTP: comportamento atual de `enviarRemessa`. |
| State-transition integrity | Status do header (criado → remessaGerado → remessaEnviado) inalterado; METRO-09. |

---

## Requirement Traceability

| Requirement ID | Story | Phase | Status |
| --- | --- | --- | --- |
| METRO-01 | P1: Sincronizado, fora do ciclo | Implemented | Done — constante é `METRO = 'Metrô'` (não `METRORIO`), em `pagamento-consorcio.service.ts` |
| METRO-02 | P1: Sincronizado, fora do ciclo | Implemented | Done — `CONSORCIOS_E_MODAIS_SINCRONIZADOS` em `ordem-pagamento.service.ts` inclui `'Metrô'` |
| METRO-03 | P1: Sincronizado, fora do ciclo | Implemented | Done — lista `CONSORCIOS` de terça/sexta não inclui `'Metrô'` |
| METRO-04 | P1: Período D+1 | Implemented | Done — `periodoDoMetro` em `agendamento-pagamento.utils.ts` |
| METRO-05 | P1: Período D+1 | Implemented | Done — mesmo utilitário cobre segunda (sex+sáb+dom) |
| METRO-06 | P1: Período D+1 | Implemented | Done — sáb/dom sem período |
| METRO-07 | P1: Preparar/gerar/enviar | Diverged | Parcial — o preparo do Metrô **não** sincroniza o próprio período antes de agrupar; depende do job horário (que já sincroniza Metrô via METRO-02) |
| METRO-08 | P1: Preparar/gerar/enviar | Implemented | Done — `prepararPagamentos(..., 'Metrô')` agrupa só `['Metrô']` |
| METRO-09 | P1: Preparar/gerar/enviar | Implemented | Done — header próprio `HeaderName.METRO`, nunca reaproveita o de `CONSORCIO` |
| METRO-10 | P1: Preparar/gerar/enviar | Diverged | Parcial — não há rota `pagamentos/metrorio/*`; reusa `pagamentos/consorcios/*` com `consorcio=Metrô` |
| METRO-11 | P1: Preparar/gerar/enviar | Not verified | Comportamento de falha do BigQuery não conferido nesta revisão |
| METRO-12 | P1: Preparar/gerar/enviar | Implemented | Done — consórcios de terça/sexta inalterados |
| METRO-13 | P1: Agendamento | Implemented | Done — `TIPOS_AGENDAMENTO` inclui `'metro'` |
| METRO-14 | P1: Agendamento | Implemented | Done, por outro caminho — agendamento `metro` força `diasSemana = DIAS_METRO` (seg–sex) em vez de validar a escolha do usuário |
| METRO-15 | P1: Agendamento | N/A | A implementação não deixa escolher dia para `metro` (vide METRO-14), então não há mensagem de rejeição de fim de semana para ele |
| METRO-16 | P1: Agendamento | Implemented | Done — mensagem de terça/sexta mantida para os demais tipos |
| METRO-17 | P1: Agendamento | Implemented | Done — execução do agendamento usa `periodoDoMetro` e chama o preparo do Metrô |
| METRO-18 | P2: Telas app-cct | Pending | Não verificado neste repo (app-cct é outro repositório) |
| METRO-19 | P2: Telas app-cct | Pending | Idem — sem rota dedicada no backend (vide METRO-10), a tela precisaria usar `pagamentos/consorcios` com `consorcio=Metrô` |
| METRO-20 | P2: Telas app-cct | Pending | Não verificado |
| METRO-21 | P2: Relatórios | Pending | Confirmado pendente — `consorcio-resolver.ts` ainda não lista `'Metrô'` |
| METRO-22 | P3: Documentação | Pending | Confirmado pendente — nada em `CONTEXT.md` ou `docs/rn/` sobre o Metrô |

**Coverage:** 22 total — 13 implementadas, 2 implementadas por caminho diferente do previsto, 1 não verificada, 6 pendentes (telas, relatórios, documentação). Ver nota de implementação no topo.

---

## Success Criteria

- [ ] Com o usuário Metrô cadastrado, um preparo no dia útil seguinte gera um `header_arquivo` `METRO` só com ordens do Metrô do dia útil anterior (código pronto; não confirmado com cadastro real/produção nesta revisão).
- [x] O preparo de consórcios de terça/sexta continua idêntico (mesma lista, mesmo header), coberto por `pagamento-consorcio.individual.spec.ts` e `pagamento-consorcio.metro-requisitos.spec.ts`.
