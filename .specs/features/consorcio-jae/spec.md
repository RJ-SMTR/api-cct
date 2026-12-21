# Consórcio JAÉ - Especificação

**Issue:** [RJ-SMTR/app-cct#714](https://github.com/RJ-SMTR/app-cct/issues/714) · **Repositório:** `api-cct` · **Data:** 2026-12-17 · **Status:** rascunho, aguardando dados e decisões (ver premissas)

## Problem Statement

A JAÉ passa a ser um consórcio que recebe pagamento pela CCT. Hoje a API só sincroniza, agrupa e remete ordens dos consórcios cujo nome está em listas fixas no código (`CronJobsService.CONSORCIOS`, `CONSORCIOS_E_MODAIS_SINCRONIZADOS`, `CONSORCIOS` de `pagamento-consorcio.service.ts`), e só atribui uma ordem a quem tem um `user` com `permitCode` igual ao `idConsorcio` do BigQuery. Sem esses dois cadastros, as ordens da JAÉ não entram na CCT ou entram sem dono e nunca são pagas.

## Goals

- [ ] As ordens da JAÉ no BigQuery são copiadas para `ordem_pagamento` pelo sincronismo, com `userId` do usuário JAÉ.
- [ ] O pagamento de consórcios (`pagamentos/consorcios`: preparar, gerar remessa, enviar ao banco) inclui a JAÉ, no mesmo arquivo `HeaderName.CONSORCIO` dos demais consórcios.
- [ ] Existe exatamente um `user` JAÉ com CNPJ, `permitCode` e dados bancários corretos em hml e prod.

## Levantamento (2026-12-17)

Fatos verificados antes da spec, para não depender de memória:

- **BigQuery `rj-smtr.cadastro.consorcios`:** não existe consórcio JAÉ. Existem, entre outros, `METRÔ` (id 14, issue #715), `Barcas` (12), `Belford Roxo` (11), `Condomínio` (10), `Consórcio BRT` (221000050).
- **BigQuery `ordem_pagamento_consorcio_operador_dia`** desde 2026-10-01: nenhuma ordem de consórcio JAÉ. `cadastro.operadoras` também não tem a JAÉ como operadora.
- **Usuários de consórcio** (dump de prod de 23/11): `roleId` 1, `permitCode` = `idConsorcio` do BigQuery, CNPJ e dados bancários do consórcio. Ex.: VLT `permitCode` 2, GTU 17, TUSE 18, Internorte 221000032.
- **Nenhum consórcio foi inserido por migration**; todos foram cadastrados fora do repositório. Adições anteriores (MOBI-Rio BUM `af130393`, GTU `07f70dd4`, TUSE `48467f65`) só acrescentaram o nome às listas.
- **Casamento por nome exato:** o filtro do BigQuery (`bigquery-ordem-pagamento.repository.ts`, `c.consorcio IN (...)`) e o da remessa (`pagamento-consorcio.repository.ts`, `op."nomeConsorcio" = ANY($2)`) comparam o nome com maiúsculas e acentos exatos.
- **Listas com o nome de cada consórcio** (estado de `stag`):
  - sincronismo: `src/cron-jobs/cron-jobs.service.ts:87`, `src/cnab/novo-remessa/service/ordem-pagamento.service.ts:24`;
  - remessa: `src/cnab/novo-remessa/service/pagamento-consorcio.service.ts:20`;
  - dashboard/Próximo pagamento: `dashboard-pagamentos.utils.ts:19` (`CONSORCIOS_BILHETAGEM`, `sqlNormalizarGrupo`), `proximo-pagamento.repository.ts`;
  - relatórios: `relatorio-novo-remessa-consolidado.repository.ts:23`, `relatorio-novo-remessa-movimentacao.repository.ts:26`, `relatorio-novo-remessa-financial-movement.service.ts:104`, `movimentacao-financeira-v2/status/consorcio-resolver.ts`.
- **Spec que amarra listas:** `consorcio-resolver.spec.ts` exige que `CronJobsService.CONSORCIOS` + `MODAIS` seja igual ao `CONSORCIOS` do resolver. Incluir a JAÉ no cron obriga a incluí-la no resolver.

## Out of Scope

| Item | Motivo |
| --- | --- |
| Consórcio Metrorio | Issue #715. |
| Descontos por consórcio | Issue #713, branch `feat/descontos-consorcios-api`; a JAÉ entra no cadastro de descontos quando estiver nas listas. |
| Transferência da conta Arrecadação | Issue #716. |
| Remessa automática de consórcios | Issue #717; o job legado `remessaConsorciosExec` continua desligado. |
| Unificar as listas de consórcios numa fonte única | Refatoração útil, mas não pedida; mudaria pagamento de todos os consórcios. |
| Telas do app-cct | A seleção de consórcio nos filtros vem da API; nenhuma mudança de front prevista. |

---

## Assumptions & Open Questions

| Assumption / decision | Chosen default | Rationale | Confirmed? |
| --- | --- | --- | --- |
| Nome do consórcio no BigQuery (`cadastro.consorcios.consorcio`) | Pendente; usar exatamente o nome que a JAÉ tiver no BigQuery | O casamento é por nome exato; um nome errado faz o sincronismo ignorar as ordens sem erro | n |
| `id_consorcio` da JAÉ (vira `user.permitCode`) | Pendente; usar o `id_consorcio` do BigQuery | É a chave que liga a ordem ao usuário (`ordem-pagamento.service.ts`, `getOne({ permitCode })`) | n |
| CNPJ, razão social e dados bancários (banco, agência, conta, dígito, tipo) | Pendente; fornecidos pela área de pagamentos | Vão para o CNAB; não podem ser inventados | n |
| Forma de inserir o usuário JAÉ | Migration idempotente: insere só se não houver `user` com o mesmo `permitCode` ou CNPJ de consórcio; `roleId` 1, `bankAccountType` `corrente` | Rastreável e repetível em hml e prod; até hoje os consórcios foram cadastrados à mão | n |
| E-mail e senha do usuário JAÉ | Sem login: e-mail nulo e senha nula, como GTU e TUSE | O usuário de consórcio só serve de favorecido no pagamento | n |
| Conta e janela de pagamento | Igual aos demais consórcios: `ContaBilhetagem`, fluxo `pagamentos/consorcios`, ciclos de terça e sexta | A issue pede incluir a JAÉ "na geração do remessa consórcios" | n |
| Relatórios e dashboard | Incluir a JAÉ nas listas de relatórios, no `consorcio-resolver` e em `CONSORCIOS_BILHETAGEM` | Sem isso o valor pago aparece no CNAB mas some do Consolidado, da Movimentação e do Próximo pagamento | n |
| Ordens da JAÉ com valor líquido 0 ou sem CNPJ de operadora | Seguem a regra atual do sincronismo (ignoradas e contadas) | Mesmo tratamento dos outros consórcios | y |

**Open questions:** nome exato no BigQuery, `id_consorcio`, CNPJ e dados bancários da JAÉ; confirmação da forma de inserção, do escopo de relatórios/dashboard e da regra de pagamento. A spec não segue para implementação enquanto estes itens estiverem com `n`.

---

## User Stories

### P1: Cadastrar o consórcio JAÉ ⭐ MVP

**User Story**: Como responsável pelos pagamentos, quero que a JAÉ exista como consórcio na tabela `user`, para que suas ordens tenham um favorecido com dados bancários.

**Why P1**: Sem o usuário, as ordens sincronizam com `userId` nulo e o agrupamento (`P_AGRUPAR_ORDENS`) as descarta.

**Acceptance Criteria**:

1. WHEN a migration do consórcio JAÉ roda THEN the system SHALL criar um único `user` com o CNPJ, a razão social, o `permitCode` igual ao `id_consorcio` da JAÉ, `roleId` 1 e os dados bancários informados. (JAE-01)
2. IF já existe um `user` com o `permitCode` da JAÉ THEN the migration SHALL terminar sem inserir nem alterar nenhuma linha. (JAE-02)
3. WHEN a migration é revertida THEN the system SHALL remover apenas o `user` que ela criou. (JAE-03)

**Independent Test**: Rodar a migration no Postgres local duas vezes e ver uma única linha JAÉ; reverter e ver zero.

---

### P1: Sincronizar as ordens da JAÉ ⭐ MVP

**User Story**: Como CCT, quero copiar as ordens da JAÉ do BigQuery para o Postgres, para que elas possam ser pagas.

**Why P1**: É o pré-requisito da remessa.

**Acceptance Criteria**:

1. The list `CONSORCIOS_E_MODAIS_SINCRONIZADOS` SHALL conter o nome da JAÉ exatamente como em `cadastro.consorcios`. (JAE-04)
2. The list `CronJobsService.CONSORCIOS` SHALL conter o nome da JAÉ, para o job `sincronizarEAgruparOrdensPagamento` buscá-la. (JAE-05)
3. WHEN o sincronismo recebe uma ordem da JAÉ THEN the system SHALL gravá-la em `ordem_pagamento` com o `userId` do usuário JAÉ. (JAE-06)
4. WHILE as ordens da JAÉ estão apenas sincronizadas the system SHALL não agrupá-las no job horário, como os demais consórcios (o agrupamento acontece no preparo). (JAE-07)

**Independent Test**: `POST` de sincronização manual por período com `consorcios: [<nome JAÉ>]` e conferir as ordens com `userId` preenchido.

---

### P1: Incluir a JAÉ na remessa de consórcios ⭐ MVP

**User Story**: Como responsável pelos pagamentos, quero que preparar, gerar e enviar a remessa de consórcios inclua a JAÉ, para pagá-la no mesmo ciclo dos demais.

**Why P1**: É o objetivo da issue.

**Acceptance Criteria**:

1. WHEN o preparo de pagamento de consórcios roda para um ciclo com ordens da JAÉ THEN the system SHALL criar o agrupamento e o detalhe de remessa da JAÉ em `contaBilhetagem`. (JAE-08)
2. WHEN a remessa de consórcios é gerada THEN the system SHALL incluir o pagamento da JAÉ no mesmo arquivo `HeaderName.CONSORCIO`, com o CNPJ e a conta do usuário JAÉ. (JAE-09)
3. IF o usuário JAÉ está `bloqueado` ou sem dados bancários THEN the system SHALL deixar a JAÉ fora da remessa com o motivo registrado, como já faz para os outros consórcios. (JAE-10)

**Independent Test**: Preparar e gerar a remessa de consórcios em hml para um ciclo com ordens da JAÉ e encontrar a linha da JAÉ no CNAB.

---

### P2: Mostrar a JAÉ nos relatórios e no Próximo pagamento

**User Story**: Como usuário dos relatórios, quero ver os valores da JAÉ no Consolidado, na Movimentação Financeira e no Próximo pagamento, para que os totais batam com o que foi remetido.

**Why P2**: Não bloqueia o pagamento, mas sem ela os relatórios ficam menores que o remetido.

**Acceptance Criteria**:

1. The lists `CONSORCIOS` dos relatórios (Consolidado, Movimentação, Movimentação Financeira) and `consorcio-resolver.ts` SHALL conter o nome da JAÉ. (JAE-11)
2. WHEN o filtro "Consórcio = JAÉ" é usado no Consolidado THEN the system SHALL retornar apenas os valores das ordens da JAÉ. (JAE-12)
3. The list `CONSORCIOS_BILHETAGEM` SHALL conter a JAÉ e `sqlNormalizarGrupo` SHALL mapeá-la para o próprio nome. (JAE-13)

**Independent Test**: Specs de `consorcio-resolver`, `dashboard-pagamentos.utils` e `proximo-pagamento.utils` atualizadas e verdes.

---

## Edge Cases

- IF o nome da JAÉ nas listas difere do nome no BigQuery (acento, maiúscula) THEN the sync SHALL não trazer nenhuma ordem; por isso o nome vem de uma constante única e é testado contra o valor confirmado. (JAE-14)
- IF uma ordem da JAÉ chega antes do usuário existir THEN the system SHALL gravá-la com `userId` nulo e associá-la ao usuário na próxima sincronização, como faz hoje. (JAE-15)
- WHEN o CNPJ da JAÉ coincide com o de outro usuário THEN the migration SHALL inserir mesmo assim, pois a chave do consórcio é o `permitCode` (como CMTC e MOBI-Rio BUM, que compartilham o CNPJ). (JAE-16)

---

## Requirement Traceability

| Requirement ID | Story | Phase | Status |
| --- | --- | --- | --- |
| JAE-01 | P1: Cadastrar o consórcio JAÉ | - | Pending |
| JAE-02 | P1: Cadastrar o consórcio JAÉ | - | Pending |
| JAE-03 | P1: Cadastrar o consórcio JAÉ | - | Pending |
| JAE-04 | P1: Sincronizar as ordens | - | Pending |
| JAE-05 | P1: Sincronizar as ordens | - | Pending |
| JAE-06 | P1: Sincronizar as ordens | - | Pending |
| JAE-07 | P1: Sincronizar as ordens | - | Pending |
| JAE-08 | P1: Remessa de consórcios | - | Pending |
| JAE-09 | P1: Remessa de consórcios | - | Pending |
| JAE-10 | P1: Remessa de consórcios | - | Pending |
| JAE-11 | P2: Relatórios e Próximo pagamento | - | Pending |
| JAE-12 | P2: Relatórios e Próximo pagamento | - | Pending |
| JAE-13 | P2: Relatórios e Próximo pagamento | - | Pending |
| JAE-14 | Edge case | - | Pending |
| JAE-15 | Edge case | - | Pending |
| JAE-16 | Edge case | - | Pending |

**Coverage:** 16 total, 0 mapped to tasks, 16 unmapped ⚠️ (tasks só depois das premissas confirmadas)

---

## Success Criteria

- [ ] No primeiro ciclo após o deploy, a JAÉ aparece no CNAB de consórcios com o valor igual à soma das suas ordens do ciclo.
- [ ] Zero ordens da JAÉ com `userId` nulo após a sincronização.
- [ ] Consolidado e Próximo pagamento mostram o mesmo valor da JAÉ que a remessa.
