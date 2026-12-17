# Descontos por consórcio - Tasks

## Execution Protocol (MANDATORY -- do not skip)

Implement these tasks with the `tlc-spec-driven` skill: **activate it by name and follow its Execute flow and Critical Rules.** Do not search for skill files by filesystem path. The skill is the source of truth for the full flow (per-task cycle, sub-agent delegation, adequacy review, Verifier, discrimination sensor).

**If the skill cannot be activated, STOP and tell the user - do not proceed without it.**

---

**Design**: `docs/specs/descontos-consorcios/design.md`
**Status**: Approved (2026-12-17)

Repositórios e worktrees:
- API: `api-cct/.claude/worktrees/descontos-v2`, branch `feat/descontos-consorcios-api-v2`.
- Front: `app-cct/.claude/worktrees/descontos-v2`, branch `feat/descontos-consorcios-v2`.

As tarefas T22 a T26 fazem commit no front. A marcação delas neste arquivo vai num commit logo em seguida, na API (AD-002).

---

## Test Coverage Matrix

> Generated from codebase, project guidelines, and spec - confirm before Execute. Guidelines found: `CLAUDE.md` (spec para toda lógica de negócio nova; nunca testar cron; baseline), `PROJECT.md` ("Testing", "Validation ladder", "Ratchet gate"), `src/cnab/CLAUDE.md`, `package.json` (jest `testRegex .*\.spec\.ts$`), app-cct `package.json` (`react-app-rewired test --env=node`). Amostras: `agendamento-pagamento.integration.spec.ts`, `agendamento-pagamento.utils.spec.ts`, `proximo-pagamento.utils.spec.ts`, `retorno.service.spec.ts`, `extrato-conciliacao.utils.spec.ts`, app-cct `agendamentoUtils.test.js`, `permissoesTelas.test.js`.

| Code Layer | Required Test Type | Coverage Expectation | Location Pattern | Run Command |
| --- | --- | --- | --- | --- |
| API utilitário puro (`*.utils.ts`) | unit | Todos os ramos; 1:1 com os ACs da spec; todas as bordas listadas | `src/**/<arquivo>.spec.ts` ao lado | `npx jest <spec>` |
| API service | unit | ACs da camada com repositório mockado; caminhos de erro (400, 409, falha de leitura) | `src/**/<arquivo>.spec.ts` | `npx jest <spec>` |
| API controller | unit (Nest testing + supertest, `RolesGuard` real) | Todas as rotas: sucesso, 400, 403, 409 | `src/**/<arquivo>.controller.spec.ts` | `npx jest <spec>` |
| API repository e preparo com banco | integration (padrão `RUN_RETORNO_DB_TESTS` de `remessa-guardador-indevido.integration.spec.ts`: módulo Nest real, `.env` do worktree, só localhost:5432, ids altos próprios, SFTP e BigQuery mockados; sem a variável a suíte é pulada). O dashboard segue o padrão de tabelas temporárias de `proximo-pagamento.repository.integration.spec.ts` | Consultas principais, gravação e transação; cenários de preparo ponta a ponta | `src/**/<arquivo>.integration.spec.ts` | `RUN_RETORNO_DB_TESTS=1 npx jest <spec> --runInBand` |
| Migration | none | Build gate; exercitada pelas suítes de integração, que rodam as migrations no `beforeAll` | - | build gate |
| Cron (`cron-jobs.service.ts`) | none | Proibido pela política (`CLAUDE.md`); conferência por leitura registrada no commit | - | build gate |
| Front utilitário puro (`*Utils.js`) | unit | Todas as regras e ramos; 1:1 com os ACs de tela | `src/**/<arquivo>.test.js` ao lado | `CI=true npx react-app-rewired test --env=node --watchAll=false <arquivo>` |
| Front tela (componente) | none | Convenção do projeto: tela sem teste automatizado; lógica vai para o utilitário; conferência no navegador no fim | - | build gate |
| Docs (ADR, CONTEXT.md) | none | - | - | - |

## Gate Check Commands

> Generated from codebase - confirm before Execute. Regras para todo gate: rodar com Node 18.16.0 (`.nvmrc`); **se a tarefa criou uma spec nova que passa, rodar `npm run validate:update-baseline` e incluir `scripts/validate/baseline.json` no commit da tarefa**; suítes de integração rodam sempre localmente com banco, porque o `validate` as pula.

| Gate Level | When to Use | Command |
| --- | --- | --- |
| Quick | Tarefas só com unit | API: `npx jest <spec da tarefa> && npx tsc --noEmit -p tsconfig.build.json && npx eslint <arquivos alterados>`. Front: `CI=true npx react-app-rewired test --env=node --watchAll=false <teste> && npx eslint <arquivos alterados>` |
| Full | Tarefas com integration | Quick + `RUN_RETORNO_DB_TESTS=1 npx jest <spec de integração> --runInBand` contra o banco `api_teste_descontos` (T0; nunca o banco `api`, que é o dump de produção). Dashboard: `PROXIMO_PAGAMENTO_TEST_PORT=5432 PROXIMO_PAGAMENTO_TEST_PASSWORD=<senha do .env> npx jest proximo-pagamento.repository.integration --runInBand` |
| Build | Fim de cada fase, migration, cron, tela e docs | API: `npm run validate`, e `npm run validate:update-baseline` depois de uma spec nova que passa. Front: `CI=true npx react-app-rewired test --env=node --watchAll=false && npx eslint src/app/main/pages/pagamentos src/app/main/pages/dashboardPagamentos` |

---

## Execution Plan

Phases are ordered and run sequentially - each phase completes before the next begins, and tasks within a phase execute in order.

### Phase 1: Dados e cálculo (API)

```
T0 → T1 → T5
T2 → T3 → T4
```

### Phase 2: Cadastro (API)

```
T6 → T7 → T8
```

### Phase 3: Preparo com desconto (API)

```
T9 → T10 → T11 → T12
T10 → T13
T11 → T14
T10 → T15
```

### Phase 4: Retorno e conciliação (API)

```
T16
T17 → T18
```

### Phase 5: Dashboard (API)

```
T19 → T20 → T21
```

### Phase 6: Telas (app-cct)

```
T22 → T23 → T24
T25
T26
```

### Phase 7: Documentação

```
T27
```

---

## Task Breakdown

### T0: Ambiente de teste local

**What**: Preparar o ambiente local, que fica fora do git:
- criar no container `api-cct-postgres` o banco descartável `api_teste_descontos`, com o esquema do banco `api` (`pg_dump --schema-only api | psql api_teste_descontos`; sem dados);
- aplicar as migrations pendentes da branch;
- copiar o `.env` do checkout principal para o worktree, com `DATABASE_NAME=api_teste_descontos`;
- conferir que uma suíte existente com `RUN_RETORNO_DB_TESTS` passa nesse banco.

Nada disso é commitado; o `.env` é ignorado pelo git.
**Where**: `.env` (worktree, fora do git)
**Depends on**: None
**Reuses**: `remessa-guardador-indevido.integration.spec.ts`
**Requirement**: DESC-13

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] `RUN_RETORNO_DB_TESTS=1 npx jest remessa-guardador-indevido.integration --runInBand` passa contra `api_teste_descontos`
- [ ] O banco `api` não foi alterado

**Tests**: none
**Gate**: build

**Commit**: nenhum (só ambiente). A marcação vai no commit de T1.

---

### T1: Migration das tabelas de desconto

**What**: Criar `desconto_consorcio`, `desconto_consorcio_versao` e `desconto_consorcio_aplicado` (com FK `ON DELETE CASCADE` para `detalhe_a` e índices), conforme o design, com `down` que as remove.
**Where**: `src/database/migrations/3-cnab-refactor/1792700000000-CreateDescontoConsorcio.ts`
**Depends on**: T0
**Reuses**: `1792500000000-CreateAgendamentoPagamento.ts` (SQL cru, snake_case)
**Requirement**: DESC-03, DESC-21, DESC-37

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] `up` e `down` rodam no banco `api_teste_descontos` sem erro
- [ ] Gate check passes: `npx tsc --noEmit -p tsconfig.build.json` e `npm run validate`

**Tests**: none
**Gate**: build

**Commit**: `feat(descontos): create consortium discount tables`

---

### T2: Vigência e situação de um desconto

**What**: Funções puras `versaoVigente(versoes, dia)` e `situacao(versao, hoje)`.
**Where**: `src/cnab/novo-remessa/service/desconto-consorcio.utils.ts`
**Depends on**: None
**Reuses**: `getCicloPagamento` (`src/antifraud/ciclo-pagamento.ts`)
**Requirement**: DESC-11, DESC-14, DESC-37, DESC-38

**Tools**:

- MCP: NONE
- Skill: `tdd` (do repositório)

**Done when**:

- [ ] Testes cobrem: maior (`inicio`, `versao`) vence; `fim` nulo e `fim` igual ao dia; encerrada por versão de cópia; Programado, Vigente e Encerrado nas bordas de hoje
- [ ] Gate check passes (quick) e `npm run validate:update-baseline`
- [ ] Test count: ≥ 8 tests pass (no silent deletions)

**Tests**: unit
**Gate**: quick

**Commit**: `feat(descontos): resolve discount version and status`

---

### T3: Validação do cadastro

**What**: Função pura `validarDesconto(dto)` com as regras de DESC-04 a DESC-09 e a lista `CONSORCIOS_DESCONTO`.
**Where**: `src/cnab/novo-remessa/service/desconto-consorcio.utils.ts` (modify)
**Depends on**: T2
**Reuses**: `CONSORCIOS_BILHETAGEM` (`dashboard-pagamentos.utils.ts:19`)
**Requirement**: DESC-04, DESC-05, DESC-06, DESC-07, DESC-08, DESC-09

**Tools**:

- MCP: NONE
- Skill: `tdd`

**Done when**:

- [ ] Um teste por AC, com os limites: 0; 0,01; 99,99; 100; 3 casas; descritivo de 200 e 201 caracteres e só espaços; fim < início; Débito à parte fora da Intersul; `MOBI-Rio BUM` recusado no cadastro
- [ ] Gate check passes (quick)
- [ ] Test count: ≥ 14 tests pass

**Tests**: unit
**Gate**: quick

**Commit**: `feat(descontos): validate discount registration`

---

### T4: Plano de desconto

**What**: Função pura `planejarDescontos(entrada)`:
- agrupa as ordens de cada OPA por (consórcio normalizado, ciclo da `dataOrdem`);
- calcula percentuais (meio para cima, sobre o bruto do consórcio no ciclo) e o R$ restante;
- bloqueia o que for ≥ bruto;
- rateia com piso e sobra no maior;
- devolve líquido e efetivado (bruto − retidos) por OPA.

**Where**: `src/cnab/novo-remessa/service/desconto-consorcio.utils.ts` (modify)
**Depends on**: T3
**Reuses**: `descontoEmCentavos` (`proximo-pagamento.utils.ts`), `getCicloPagamento`
**Requirement**: DESC-15, DESC-16, DESC-17, DESC-18, DESC-19, DESC-22, DESC-28, DESC-44, DESC-45, DESC-46

**Tools**:

- MCP: NONE
- Skill: `tdd`

**Done when**:

- [ ] Testes com os valores da spec: 100.000 com 5% dá 95.000; 5% + 1.000 dá 94.000 nas duas ordens; rateio 0,99 sobre 25/50/25 dá 0,24/0,51/0,24; R$ já retirado em parte ou no todo; bloqueio ≥ bruto (igual e maior) com Retido e Débito à parte; ordem atrasada de ciclo já retirado não bloqueia; `dataOrdem` e `dataCaptura` em ciclos diferentes; OPA com dois ciclos; MOBI-Rio BUM usa MobiRio; sem desconto o valor não muda; sem ordens não consome o R$; efetivado da Intersul = bruto − retidos
- [ ] Gate check passes (quick)
- [ ] Test count: ≥ 16 tests pass

**Tests**: unit
**Gate**: quick

**Commit**: `feat(descontos): plan consortium discounts per payment`

---

### T5: Repositório de descontos

**What**: `DescontoConsorcioRepository` com consultas SQL cruas:
- `inserirVersao`, `listar`, `historico` e `versoesDosConsorcios`;
- `jaRetiradoNosCiclos`, `ciclosEnviados` (`header_arquivo.status = 'remessaEnviado'`) e `gravarAplicados(linhas, manager)`;
- `aplicadosDoDetalheA`.

**Where**: `src/cnab/novo-remessa/repository/desconto-consorcio.repository.ts`
**Depends on**: T1
**Reuses**: `sem-pagamento-enviado.sql.ts`, padrão de `proximo-pagamento.repository.ts`
**Requirement**: DESC-03, DESC-10, DESC-17, DESC-21, DESC-24, DESC-39, DESC-40

**Tools**:

- MCP: NONE
- Skill: `tdd`

**Done when**:

- [ ] Suíte `desconto-consorcio.repository.integration.spec.ts` (pulada sem `RUN_RETORNO_DB_TESTS`) cobre:
  - versões em ordem decrescente;
  - `jaRetirado` só com DetalheA existente (apagar o DetalheA zera, por cascade);
  - ciclo enviado só com `remessaEnviado`, e não com `remessaGerado`;
  - `MOBI-Rio BUM` contado como MobiRio.
- [ ] Gate check passes (full)
- [ ] Test count: ≥ 8 tests pass com banco

**Tests**: integration
**Gate**: full

**Commit**: `feat(descontos): add discount repository`

---

### T6: Criar, listar e consultar o histórico

**What**: `DescontoConsorcioService.criar`, `listar` e `historico`:
- 400 com a lista de campos (usa `validarDesconto`);
- 409 se a vigência cobre um ciclo enviado;
- grava a versão 1 com autor;
- a lista traz a situação.

**Where**: `src/cnab/novo-remessa/service/desconto-consorcio.service.ts`
**Depends on**: T3, T5
**Reuses**: T3, T5 (mockado)
**Requirement**: DESC-03, DESC-04, DESC-05, DESC-06, DESC-07, DESC-08, DESC-09, DESC-10, DESC-11, DESC-40

**Tools**:

- MCP: NONE
- Skill: `tdd`

**Done when**:

- [ ] Testes: grava com todos os campos e `usuarioId`; 400 não chama `inserirVersao`; 409 quando o início ou qualquer ciclo da vigência está enviado; a lista devolve a situação
- [ ] Gate check passes (quick) e `npm run validate:update-baseline`
- [ ] Test count: ≥ 8 tests pass

**Tests**: unit
**Gate**: quick

**Commit**: `feat(descontos): create and list discounts`

---

### T7: Alterar e encerrar

**What**: `alterar(id, dto, usuarioId)`, que grava uma nova versão com `inicio = D`, e `encerrar(id, fim, usuarioId)`, que grava uma cópia da versão vigente com `fim`. Os dois respondem 409 se mudarem um ciclo enviado.
**Where**: `src/cnab/novo-remessa/service/desconto-consorcio.service.ts` (modify)
**Depends on**: T6
**Reuses**: `versaoVigente` (T2)
**Requirement**: DESC-37, DESC-38, DESC-39, DESC-41

**Tools**:

- MCP: NONE
- Skill: `tdd`

**Done when**:

- [ ] Testes: a versão anterior é mantida; 409 em ciclo enviado, inclusive no último dia; encerrar exatamente no primeiro dia de um ciclo; desconto inexistente dá 404
- [ ] Gate check passes (quick)
- [ ] Test count: ≥ 6 tests pass

**Tests**: unit
**Gate**: quick

**Commit**: `feat(descontos): change and end discounts with history`

---

### T8: Rotas de descontos

**What**: `DescontoConsorcioController` em `pagamentos/descontos`, com `@Telas('pagamentos-descontos')`, `@Roles(master_ti)` e `RolesGuard`. Também registra o controller, o service e o repositório no módulo de `novo-remessa` e a chave em `permissao-telas/telas.ts`.
**Where**: `src/cnab/novo-remessa/controller/desconto-consorcio.controller.ts`
**Depends on**: T7
**Reuses**: `agendamento-pagamento.controller.ts:12-18`
**Requirement**: DESC-01, DESC-02, DESC-03, DESC-10, DESC-37, DESC-38, DESC-40

**Tools**:

- MCP: NONE
- Skill: `tdd`

**Done when**:

- [ ] `desconto-consorcio.controller.spec.ts` cobre:
  - 201, 200, 400 e 409 por rota;
  - 403 em todas as rotas para um perfil sem acesso, com o `RolesGuard` real;
  - a chave da tela é `pagamentos-descontos`.
- [ ] Gate check passes (quick), `npm run validate` e `validate:update-baseline`
- [ ] Test count: ≥ 10 tests pass

**Tests**: unit
**Gate**: build

**Commit**: `feat(descontos): expose discount endpoints`

---

### T9: Planejar no service

**What**: `DescontoConsorcioService.planejar(opasResolvidas)`:
- lê versões, ordens das OPAs e o que já foi retirado;
- chama `planejarDescontos`;
- propaga erro de leitura sem plano parcial.

**Where**: `src/cnab/novo-remessa/service/desconto-consorcio.service.ts` (modify)
**Depends on**: T4, T5, T7
**Reuses**: T4, T5
**Requirement**: DESC-14, DESC-17, DESC-23, DESC-24

**Tools**:

- MCP: NONE
- Skill: `tdd`

**Done when**:

- [ ] Testes: falha de leitura rejeita; OPA descartada (ausente da entrada) não consome o desconto; só consórcios da lista
- [ ] Gate check passes (quick)
- [ ] Test count: ≥ 4 tests pass

**Tests**: unit
**Gate**: quick

**Commit**: `feat(descontos): plan discounts for a preparation`

---

### T10: Desconto no `prepararRemessa`

**What**: Em `RemessaService`:
- parâmetro `opcoesDesconto`; plano depois de `resolverOrdem`;
- OPAs bloqueadas vão para o mapa de descartes com o motivo;
- `gerarDetalheAB` grava `valorLancamento = líquido`, `valorRealEfetivado = bruto − retidos` e os aplicados numa transação;
- re-preparo mantém o valor e usa bruto − retidos gravados.

**Where**: `src/cnab/novo-remessa/service/remessa.service.ts` (modify)
**Depends on**: T9
**Reuses**: `OpcoesDescontoIndevido` e o idempotente de `:503-517`
**Requirement**: DESC-15, DESC-16, DESC-19, DESC-21, DESC-22, DESC-23, DESC-24, DESC-25, DESC-28

**Tools**:

- MCP: NONE
- Skill: `tdd`

**Done when**:

- [ ] `pagamento-consorcio.descontos.integration.spec.ts` (Postgres, OPAs criadas direto, sem `P_AGRUPAR_ORDENS`) cobre:
  - líquido e efetivado gravados;
  - aplicados por desconto;
  - bloqueio deixa a OPA em status 0 e o motivo no mapa;
  - descarte não grava aplicados;
  - re-preparo não muda o valor e mantém o efetivado da Intersul;
  - desfazer e refazer dá o mesmo líquido;
  - falha de leitura não prepara nada;
  - sem desconto, o valor fica igual ao de hoje.
- [ ] Modais e guardadores não passam `opcoesDesconto` e não mudam: as specs existentes de `remessa.service` continuam passando
- [ ] Gate check passes (full)
- [ ] Test count: ≥ 10 tests pass com banco

**Tests**: integration
**Gate**: full

**Commit**: `feat(remessa): apply consortium discounts at preparation`

---

### T11: Preparo de consórcios devolve os bloqueados

**What**: `PagamentoConsorcioService.prepararPagamentos` passa `opcoesDesconto` e devolve `{ preparados, bloqueados: {consorcio, ciclo, motivo}[] }`. O controller acompanha.
**Where**: `src/cnab/novo-remessa/service/pagamento-consorcio.service.ts` (modify)
**Depends on**: T10
**Reuses**: mapa de descartes de `prepararRemessa`
**Requirement**: DESC-13, DESC-20

**Tools**:

- MCP: NONE
- Skill: `tdd`

**Done when**:

- [ ] Testes: `prepararRemessa` é chamado com `opcoesDesconto`; os bloqueados chegam na resposta com consórcio, ciclo e motivo
- [ ] Gate check passes (quick)
- [ ] Test count: ≥ 3 tests pass

**Tests**: unit
**Gate**: quick

**Commit**: `feat(pagamentos): report blocked consortiums on preparation`

---

### T12: Trava do "Valor BI" com desconto

**What**: `atualizarValorBi` responde 409 "Pagamento com desconto: altere o desconto e refaça o preparo" quando o DetalheA tem aplicados. Sem desconto, continua como hoje.
**Where**: `src/cnab/novo-remessa/service/pagamento-consorcio.service.ts` (modify)
**Depends on**: T11
**Reuses**: `aplicadosDoDetalheA` (T5)
**Requirement**: DESC-26, DESC-27

**Tools**:

- MCP: NONE
- Skill: `tdd`

**Done when**:

- [ ] Testes: 409 sem gravar nem auditar; sem desconto, grava e audita como hoje (mata o mutante A25 da v1)
- [ ] Gate check passes (quick)
- [ ] Test count: ≥ 3 tests pass

**Tests**: unit
**Gate**: quick

**Commit**: `feat(pagamentos): lock Valor BI of discounted payments`

---

### T13: Preparados com bruto e desconto; limpar apaga os aplicados

**What**: `listarPreparados` acrescenta `bruto`, `desconto`, `liquido` e `descontos[]` (descritivo, efeito e valor). `limparPreparo` apaga `desconto_consorcio_aplicado` na mesma transação.
**Where**: `src/cnab/novo-remessa/repository/pagamento-consorcio.repository.ts` (modify)
**Depends on**: T10
**Reuses**: `aplicadosDoDetalheA` (T5)
**Requirement**: DESC-25, DESC-42

**Tools**:

- MCP: NONE
- Skill: `tdd`

**Done when**:

- [ ] Integração: lista com os campos novos; limpar remove os aplicados e libera o R$ para o próximo preparo
- [ ] Gate check passes (full)
- [ ] Test count: ≥ 3 tests pass com banco

**Tests**: integration
**Gate**: full

**Commit**: `feat(pagamentos): list discounts of prepared consortium payments`

---

### T14: Bloqueados na execução do agendamento

**What**: O agendamento tipo `consorcios` registra os bloqueados (consórcio, ciclo e motivo) na execução, no campo de mensagem que já existe (nome a conferir).
**Where**: `src/cnab/novo-remessa/service/agendamento-pagamento.service.ts` (modify)
**Depends on**: T11
**Reuses**: `agendamento-pagamento.service.spec.ts`
**Requirement**: DESC-13, DESC-20

**Tools**:

- MCP: NONE
- Skill: `tdd`

**Done when**:

- [ ] Teste: execução com bloqueados grava a mensagem; sem bloqueados, nada muda
- [ ] Gate check passes (quick)
- [ ] Test count: ≥ 2 tests pass

**Tests**: unit
**Gate**: quick

**Commit**: `feat(agendamento): record blocked consortiums`

---

### T15: Cron de consórcios com desconto

**What**: `geradorRemessaExec` passa `opcoesDesconto` no caminho de consórcios. Sem teste, por política. O job continua desligado (`:234`).
**Where**: `src/cron-jobs/cron-jobs.service.ts` (modify)
**Depends on**: T10
**Reuses**: T10
**Requirement**: DESC-13

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] Conferência por leitura registrada no corpo do commit: só a chamada de consórcios muda; o job não é religado
- [ ] Gate check passes (build): `npm run validate`

**Tests**: none
**Gate**: build

**Commit**: `fix(cron): route consortium remittance through discounts`

---

### T16: Retorno da Intersul com desconto

**What**: Testes do retorno para pagamentos com desconto. O código não deve mudar; se mudar, a correção entra aqui. Cenários:
- 5% de débito à parte e R$ 1.000 retido efetivam 99.000;
- sem desconto, mantém a regra atual;
- retorno repetido não soma de novo.

**Where**: `src/cnab/novo-remessa/service/retorno.service.spec.ts` (modify)
**Depends on**: T10
**Reuses**: specs atuais de `aplicarAcrescimoIntersul`
**Requirement**: DESC-29, DESC-30

**Tools**:

- MCP: NONE
- Skill: `tdd`

**Done when**:

- [ ] Testes passam com o `valorRealEfetivado` gravado pelo preparo de T10
- [ ] Gate check passes (quick)
- [ ] Test count: ≥ 3 tests novos pass

**Tests**: unit
**Gate**: quick

**Commit**: `test(retorno): cover Intersul payments with discounts`

---

### T17: Conciliação usa o débito à parte gravado

**What**: `montarBlocos` usa `debitoAParte` do pagamento quando ele é > 0. Sem esse valor, mantém a estimativa de 5%.
**Where**: `src/cnab/service/extrato/extrato-conciliacao.utils.ts` (modify)
**Depends on**: None
**Reuses**: `extrato-conciliacao.utils.spec.ts`
**Requirement**: DESC-47

**Tools**:

- MCP: NONE
- Skill: `tdd`

**Done when**:

- [ ] Testes: Intersul com retido judicial e 5% gravados casa pelo valor gravado; sem gravado, o resultado é o de hoje
- [ ] Gate check passes (quick)
- [ ] Test count: ≥ 2 tests novos pass

**Tests**: unit
**Gate**: quick

**Commit**: `feat(extrato): use recorded Intersul separate debit`

---

### T18: Consulta da conciliação traz o débito à parte

**What**: `findPagamentos` soma `desconto_consorcio_aplicado.valor` com efeito `debito_a_parte` por `detalhe_a`. `paraConciliacao` mapeia o valor.
**Where**: `src/cnab/repository/extrato/extrato-conciliacao.repository.ts` (modify)
**Depends on**: T17, T5
**Reuses**: SELECT atual (`:80-123`)
**Requirement**: DESC-47

**Tools**:

- MCP: NONE
- Skill: `tdd`

**Done when**:

- [ ] Integração: pagamento com aplicado devolve o débito à parte; sem aplicado devolve 0
- [ ] Gate check passes (full)
- [ ] Test count: ≥ 2 tests pass com banco

**Tests**: integration
**Gate**: full

**Commit**: `feat(extrato): read separate debit per payment`

---

### T19: "Próximo pagamento" com o novo cálculo

**What**: `montarContas` passa a usar o plano:
- campos `retido`, `debitoAParte`, `liquido`, `necessario = bruto − retidos` e `foraDaRemessa`;
- valores já preparados vêm dos aplicados;
- modais sem desconto.

**Where**: `src/cnab/novo-remessa/service/proximo-pagamento.utils.ts` (modify)
**Depends on**: T4, T5
**Reuses**: `planejarDescontos` (T4)
**Requirement**: DESC-31, DESC-32, DESC-33, DESC-34, DESC-36

**Tools**:

- MCP: NONE
- Skill: `tdd`

**Done when**:

- [ ] Testes: mesmo líquido do preparo para as mesmas ordens; necessário ignora o débito à parte; preparado usa o gravado; fora da remessa; modal sem desconto
- [ ] Gate check passes (quick)
- [ ] Test count: ≥ 6 tests pass

**Tests**: unit
**Gate**: quick

**Commit**: `feat(proximo-pagamento): use consortium discounts`

---

### T20: Leitura do novo cadastro no dashboard

**What**: `proximo-pagamento.repository` deixa de ler `desconto_grupo_pagamento` e passa a ler as versões e os aplicados do ciclo.
**Where**: `src/cnab/novo-remessa/repository/proximo-pagamento.repository.ts` (modify)
**Depends on**: T19
**Reuses**: `proximo-pagamento.repository.integration.spec.ts`
**Requirement**: DESC-31, DESC-33

**Tools**:

- MCP: NONE
- Skill: `tdd`

**Done when**:

- [ ] Integração: versões vigentes no início do ciclo; aplicados do ciclo por consórcio
- [ ] Gate check passes (full)
- [ ] Test count: ≥ 3 tests pass com banco

**Tests**: integration
**Gate**: full

**Commit**: `feat(proximo-pagamento): read discounts from the new registry`

---

### T21: Remover a edição de desconto do dashboard

**What**: Remover `PUT dashboard/pagamentos/proximo-pagamento/desconto` e `salvarDesconto`. Os testes antigos da edição são substituídos pelo teste de 404.
**Where**: `src/cnab/novo-remessa/controller/dashboard-pagamentos.controller.ts` (modify)
**Depends on**: T20
**Reuses**: `dashboard-pagamentos.controller.spec.ts`
**Requirement**: DESC-35

**Tools**:

- MCP: NONE
- Skill: `tdd`

**Done when**:

- [ ] Teste: o `PUT` responde 404; o `GET` continua igual
- [ ] Gate check passes (quick), `npm run validate` e `validate:update-baseline` (a remoção de testes é justificada no commit)

**Tests**: unit
**Gate**: build

**Commit**: `refactor(dashboard): drop discount editing endpoint`

---

### T22: Regras do formulário de descontos (front)

**What**: `descontosUtils.js`:
- validação igual a DESC-04 a DESC-09;
- formatação de forma, efeito e valor;
- rótulo da situação.

**Where**: `src/app/main/pages/pagamentos/descontosUtils.js` (app-cct)
**Depends on**: T8
**Reuses**: `agendamentoUtils.js`
**Requirement**: DESC-11, DESC-12

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] `descontosUtils.test.js` com os mesmos limites de T3
- [ ] Gate check passes (quick, front)
- [ ] Test count: ≥ 12 tests pass

**Tests**: unit
**Gate**: quick

**Commit**: `feat(descontos): add discount form rules`

---

### T23: Menu, rota e tela de permissão

**What**: Tela `pagamentos-descontos` no `catalogo.js`, item "Descontos" no menu Pagamentos (`masterConfig.js`) e rota em `PagamentoConfig.js`.
**Where**: `src/app/auth/telas/catalogo.js` (app-cct, modify)
**Depends on**: T22
**Reuses**: entrada `pagamentos-configuracoes`
**Requirement**: DESC-01

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] `permissoesTelas.test.js`: a tela tem o perfil padrão Admin Master TI; o menu sem e com acesso
- [ ] Gate check passes (quick, front)

**Tests**: unit
**Gate**: quick

**Commit**: `feat(descontos): add discounts menu entry`

---

### T24: Tela Pagamentos > Descontos

**What**: `PagamentoDescontosApp.js`:
- formulário (consórcio, forma, valor, efeito, descritivo, início e fim), com efeito Débito à parte só para a Intersul;
- tabela com situação;
- diálogos de alterar, encerrar e histórico.

**Where**: `src/app/main/pages/pagamentos/PagamentoDescontosApp.js` (app-cct)
**Depends on**: T23
**Reuses**: `PagamentoConfiguracoesApp.js`, `descontosUtils.js`
**Requirement**: DESC-01, DESC-11, DESC-12, DESC-37, DESC-38, DESC-40

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] A tela usa só funções testadas de `descontosUtils.js` para as regras
- [ ] Gate check passes (build, front)

**Tests**: none
**Gate**: build

**Commit**: `feat(descontos): add discounts page`

---

### T25: Preparados de consórcios com desconto

**What**: Utilitário `preparadosUtils.js` com as regras da tela:
- normaliza a resposta do preparo, aceitando a lista antiga e `{ preparados, bloqueados }`;
- monta bruto, desconto, líquido e o tooltip dos descritivos;
- regra `podeEditarValorBi(linha)`: falso quando há desconto, com o motivo "Pagamento com desconto";
- texto do aviso de bloqueados.

`PagamentoRemessaPage.js` passa a usar o utilitário: colunas novas, edição escondida e aviso. Modais e guardadores, que usam a mesma página, não mudam.
**Where**: `src/app/main/pages/pagamentos/preparadosUtils.js` (app-cct)
**Depends on**: T11, T13
**Reuses**: colunas atuais de `PagamentoRemessaPage.js:660-710`
**Requirement**: DESC-20, DESC-42, DESC-43

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] `preparadosUtils.test.js`: os dois formatos de resposta; linha sem campos de desconto (modais) continua editável; com desconto não edita; texto dos bloqueados
- [ ] Gate check passes (quick e build, front)
- [ ] Test count: ≥ 6 tests pass

**Tests**: unit
**Gate**: quick

**Commit**: `feat(pagamentos): show applied discounts`

---

### T26: Dashboard só para leitura (front)

**What**: `proximoPagamentoUtils.js` passa a ter retido, débito à parte, líquido, necessário e "Fora da remessa". `ProximoPagamento.js` exibe sem editar. `DialogDescontoGrupo.js` é removido.
**Where**: `src/app/main/pages/dashboardPagamentos/proximoPagamentoUtils.js` (app-cct, modify)
**Depends on**: T19, T21
**Reuses**: `proximoPagamentoUtils.test.js`
**Requirement**: DESC-31, DESC-32, DESC-34, DESC-35

**Tools**:

- MCP: NONE
- Skill: NONE

**Done when**:

- [ ] Testes do utilitário para os campos novos; os testes de `previaDesconto` saem junto com a edição
- [ ] Gate check passes (quick e build, front)
- [ ] Test count: ≥ 5 tests novos pass

**Tests**: unit
**Gate**: quick

**Commit**: `refactor(dashboard): make discounts read-only`

---

### T27: ADR e domínio

**What**: `docs/adr/0025-descontos-por-consorcio.md` (tabelas, efeito, valor efetivado, bloqueio por OPA e o risco de `renovarNsaRemessa`), mais `CONTEXT.md` (termos Desconto, Retido, Débito à parte, ciclo enviado) e `docs/fluxo-pagamento.md` (passo do desconto no preparo).
**Where**: `docs/adr/0025-descontos-por-consorcio.md`
**Depends on**: T26
**Reuses**: formato do ADR 0024
**Requirement**: DESC-29, DESC-19

**Tools**:

- MCP: NONE
- Skill: `domain-modeling` (do repositório)

**Done when**:

- [ ] Os documentos conferem com o código das fases 1 a 6

**Tests**: none
**Gate**: build

**Commit**: `docs(adr): record consortium discount rules`

---

## Phase Execution Map

```
Phase 1 → Phase 2 → Phase 3 → Phase 4 → Phase 5 → Phase 6 → Phase 7

Phase 1:
  T0 → T1 → T5
  T2 → T3 → T4
Phase 2:
  T6 → T7 → T8
Phase 3:
  T9 → T10 → T11 → T12
  T10 → T13
  T11 → T14
  T10 → T15
Phase 4:
  T16
  T17 → T18
Phase 5:
  T19 → T20 → T21
Phase 6:
  T22 → T23 → T24
  T25
  T26
Phase 7:
  T27

Dependências entre fases:
  T3 → T6
  T5 → T6
  T4 → T9
  T5 → T9
  T7 → T9
  T10 → T16
  T5 → T18
  T4 → T19
  T5 → T19
  T8 → T22
  T11 → T25
  T13 → T25
  T19 → T26
  T21 → T26
  T26 → T27
```

Execution is strictly sequential, in task-number order.

---

## Task Granularity Check

| Task | Scope | Status |
| --- | --- | --- |
| T0 | ambiente local, fora do git | ✅ |
| T1 | 1 migration | ✅ |
| T2 | 2 funções puras coesas, 1 arquivo | ⚠️ OK (coeso) |
| T3 | 1 função | ✅ |
| T4 | 1 função | ✅ |
| T5 | 1 repositório | ✅ |
| T6 | 3 métodos coesos do service | ⚠️ OK (coeso) |
| T7 | 2 métodos coesos | ⚠️ OK (coeso) |
| T8 | 1 controller + registro no módulo e na chave | ⚠️ OK (registro necessário para o teste de rota) |
| T9 | 1 método | ✅ |
| T10 | 1 fluxo em 1 arquivo | ⚠️ OK (uma mudança coesa no preparo) |
| T11 | 1 método | ✅ |
| T12 | 1 método | ✅ |
| T13 | 2 consultas do mesmo repositório | ⚠️ OK (coeso) |
| T14 | 1 método | ✅ |
| T15 | 1 chamada | ✅ |
| T16 | testes de 1 método | ✅ |
| T17 | 1 função | ✅ |
| T18 | 1 consulta | ✅ |
| T19 | 1 função | ✅ |
| T20 | 1 repositório | ✅ |
| T21 | 1 rota removida | ✅ |
| T22 | 1 utilitário | ✅ |
| T23 | 1 entrada de tela (catálogo, menu, rota) | ⚠️ OK (a mesma tela em 3 registros) |
| T24 | 1 componente | ✅ |
| T25 | 1 utilitário + a tela que o usa | ⚠️ OK (coeso) |
| T26 | 1 utilitário + a tela que o usa | ⚠️ OK (coeso) |
| T27 | 1 ADR + 2 docs | ⚠️ OK (docs) |

## Diagram-Definition Cross-Check

| Task | Depends On (task body) | Diagram Shows | Status |
| --- | --- | --- | --- |
| T0 | None | início | ✅ |
| T1 | T0 | T0 → T1 | ✅ |
| T2 | None | início | ✅ |
| T3 | T2 | T2 → T3 | ✅ |
| T4 | T3 | T3 → T4 | ✅ |
| T5 | T1 | T1 → T5 | ✅ |
| T6 | T3, T5 (fase 1) | início da fase 2 | ✅ |
| T7 | T6 | T6 → T7 | ✅ |
| T8 | T7 | T7 → T8 | ✅ |
| T9 | T4, T5, T7 (fases 1 e 2) | início da fase 3 | ✅ |
| T10 | T9 | T9 → T10 | ✅ |
| T11 | T10 | T10 → T11 | ✅ |
| T12 | T11 | T11 → T12 | ✅ |
| T13 | T10 | T10 → T13 | ✅ |
| T14 | T11 | T11 → T14 | ✅ |
| T15 | T10 | T10 → T15 | ✅ |
| T16 | T10 (fase 3) | início da fase 4 | ✅ |
| T17 | None | início | ✅ |
| T18 | T17, T5 (fase 1) | T17 → T18 | ✅ |
| T19 | T4, T5 (fase 1) | início da fase 5 | ✅ |
| T20 | T19 | T19 → T20 | ✅ |
| T21 | T20 | T20 → T21 | ✅ |
| T22 | T8 (fase 2) | início da fase 6 | ✅ |
| T23 | T22 | T22 → T23 | ✅ |
| T24 | T23 | T23 → T24 | ✅ |
| T25 | T11, T13 (fase 3) | sem seta na fase 6 | ✅ |
| T26 | T19, T21 (fase 5) | sem seta na fase 6 | ✅ |
| T27 | T26 (fase 6) | início da fase 7 | ✅ |

Dependências de fases anteriores estão declaradas no `Depends on`; o worker de um lote recebe só o lote, então elas precisam estar explícitas.

## Test Co-location Validation

| Task | Code Layer Created/Modified | Matrix Requires | Task Says | Status |
| --- | --- | --- | --- | --- |
| T0 | Ambiente (fora do git) | none | none | ✅ |
| T1 | Migration | none | none | ✅ |
| T2-T4 | API utilitário puro | unit | unit | ✅ |
| T5 | API repository | integration | integration | ✅ |
| T6, T7, T9, T11, T12, T14 | API service | unit | unit | ✅ |
| T8 | API controller | unit | unit | ✅ |
| T10 | API preparo com banco | integration | integration | ✅ |
| T13 | API repository | integration | integration | ✅ |
| T15 | Cron | none | none | ✅ |
| T16 | API service (retorno) | unit | unit | ✅ |
| T17 | API utilitário puro | unit | unit | ✅ |
| T18 | API repository | integration | integration | ✅ |
| T19 | API utilitário puro | unit | unit | ✅ |
| T20 | API repository | integration | integration | ✅ |
| T21 | API controller | unit | unit | ✅ |
| T22, T25, T26 | Front utilitário puro | unit | unit | ✅ |
| T23 | Front catálogo de telas (lógica de permissão) | unit | unit | ✅ |
| T24 | Front tela | none | none | ✅ |
| T27 | Docs | none | none | ✅ |
