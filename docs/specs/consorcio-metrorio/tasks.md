# Consórcio Metrorio Tasks

## Execution Protocol (MANDATORY -- do not skip)

Implement these tasks with the `tlc-spec-driven` skill: **activate it by name and follow its Execute flow and Critical Rules.** Do not search for skill files by filesystem path. The skill is the source of truth for the full flow (per-task cycle, sub-agent delegation, adequacy review, Verifier, discrimination sensor).

**If the skill cannot be activated, STOP and tell the user - do not proceed without it.**

---

**Design**: `docs/specs/consorcio-metrorio/design.md`
**Status**: Phases 1–3 implemented in `stag` (constante `Metrô`, não `Metrorio` — ver nota em `spec.md`); Phase 4 (relatórios/docs) e Phase 5 (app-cct) pendentes.

> **Nota (2026-12-29):** a implementação real não seguiu exatamente este plano por task:
> - **T1–T3** (listas de consórcio): feito, mas sem os nomes `METRORIO`/`CONSORCIOS_TERCA_SEXTA`/`CONSORCIOS_DIARIOS`; a constante final é `METRO = 'Metrô'` em `pagamento-consorcio.service.ts`, e `CONSORCIOS_E_MODAIS_SINCRONIZADOS` em `ordem-pagamento.service.ts` já inclui `'Metrô'`.
> - **T4** (fluxo parametrizado): feito, mas sem sincronismo prévio dentro do preparo do Metrô (diferente do "Done when" original) — o preparo só agrupa o que o job horário já sincronizou.
> - **T5** (controller dedicado `pagamentos/metrorio`): **não feito** — o Metrô reusa `pagamentos/consorcios/*` com `consorcio=Metrô` (mecanismo de pagamento individual já existente).
> - **T6–T7** (agendamento D+1): feito — `periodoDoMetro`, `DIAS_METRO`, tipo `'metro'` em `TIPOS_AGENDAMENTO`, execução via `agendamento-pagamento.service.ts`. Além disso foi criado um calendário de feriados (`periodoDoMetro` considera feriados cadastrados), que esta spec listava como Out of Scope.
> - **T8–T9** (relatórios): **não feito** — `consorcio-resolver.ts` ainda não lista `'Metrô'`.
> - **T10** (RN/`CONTEXT.md`): **não feito**.
> - **T11–T13** (app-cct): não verificado neste repositório (api-cct); como T5 não foi feito, a tela do app-cct (se existir) precisaria chamar `pagamentos/consorcios` com `consorcio=Metrô`, não `pagamentos/metrorio`.

Repositórios:
- api-cct: worktree `api-cct/.claude/worktrees/consorcio-metrorio`, branch `feat/consorcio-metrorio`.
- app-cct: worktree `app-cct/.claude/worktrees/consorcio-metrorio`, branch `feat/consorcio-metrorio` (Phase 5).

---

## Test Coverage Matrix

> Generated from codebase, project guidelines, and spec - confirm before Execute. Guidelines found: `api-cct/PROJECT.md` (Testing, Validation ladder), `api-cct/CLAUDE.md`, `src/cron-jobs/CLAUDE.md` (cron jobs never get tests), `src/cnab/CLAUDE.md`; app-cct `package.json` (react-app-rewired test).

| Code Layer | Required Test Type | Coverage Expectation | Location Pattern | Run Command |
| --- | --- | --- | --- | --- |
| api: constantes/utils puras (`src/cnab/const`, `*.utils.ts`) | unit | 1:1 com os ACs; todo edge case listado | `src/**/<arquivo>.spec.ts` ao lado | `npx jest <nome> --testPathIgnorePatterns=/node_modules/` |
| api: service de pagamento/agendamento (`src/cnab/novo-remessa/service`) | unit (boundaries simuladas) | 1:1 com os ACs; caminhos de erro do spec | `src/cnab/novo-remessa/service/*.spec.ts` | idem |
| api: controller | unit | cada rota nova delega com o fluxo certo | `src/cnab/novo-remessa/controller/*.spec.ts` | idem |
| api: cron jobs (`src/cron-jobs`) | none | proibido por política (TD-6); build gate | - | build gate only |
| api: listas SQL privadas dos repositórios de relatório | none | constantes privadas sem ponto de teste; build gate | - | build gate only |
| api: docs | none | - | - | - |
| app: utils e catálogo (`*.js` com `*.test.js`) | unit | 1:1 com os ACs | `src/**/<arquivo>.test.js` ao lado | `CI=true npx react-app-rewired test --env=node --watchAll=false <nome>` |
| app: componente de tela fino (wrapper) | none | build/lint | - | build gate only |

## Gate Check Commands

> Generated from codebase - confirm before Execute.

| Gate Level | When to Use | Command |
| --- | --- | --- |
| Quick | api: tasks com spec unitária | `npx jest <spec> --testPathIgnorePatterns=/node_modules/` + `npx eslint <arquivos>` |
| Full | api: fim de fase | Quick + `npx tsc --noEmit -p tsconfig.build.json` |
| Build | api: tasks sem teste e fim da feature | `npx tsc --noEmit -p tsconfig.build.json` + `npx eslint <arquivos>` + `npm run validate` (fim da feature) |
| Quick-app | app: tasks com teste | `CI=true npx react-app-rewired test --env=node --watchAll=false <arquivo>` + `npx eslint <arquivos>` |

---

## Execution Plan

### Phase 1: Listas de consórcio

```
T1 → T2 → T3
```

### Phase 2: Pagamento do Metrorio

```
T4 → T5
```

### Phase 3: Agendamento

```
T6 → T7
```

### Phase 4: Relatórios e documentação

```
T8 → T9 → T10
```

### Phase 5: app-cct

```
T11 → T12 → T13
```

---

## Task Breakdown

### T1: Constantes de consórcio com Metrorio

**What**: Criar `METRORIO`, `CONSORCIOS_TERCA_SEXTA`, `CONSORCIOS_DIARIOS` e `CONSORCIOS_SINCRONIZADOS`, com spec.
**Where**: `src/cnab/const/consorcios.const.ts`
**Depends on**: None
**Reuses**: lista atual de `CronJobsService.CONSORCIOS`
**Requirement**: METRO-01, METRO-02, METRO-03

**Tools**:
- MCP: NONE
- Skill: NONE

**Done when**:
- [ ] `METRORIO === 'Metrorio'`
- [ ] `CONSORCIOS_TERCA_SEXTA` igual aos 9 nomes atuais, sem Metrorio
- [ ] `CONSORCIOS_SINCRONIZADOS` contém os 9 + Metrorio
- [ ] Gate quick passa

**Tests**: unit
**Gate**: quick
**Commit**: `feat(consorcios): add Metrorio constant and split sync and Tue/Fri lists`

---

### T2: Sincronismo manual inclui Metrorio

**What**: `CONSORCIOS_E_MODAIS_SINCRONIZADOS` passa a ser `[...CONSORCIOS_SINCRONIZADOS, ...MODAIS]`, com asserção na spec existente.
**Where**: `src/cnab/novo-remessa/service/ordem-pagamento.service.ts`
**Depends on**: T1
**Reuses**: `ordem-pagamento.service.sincronizacao.spec.ts`
**Requirement**: METRO-02

**Tools**:
- MCP: NONE
- Skill: NONE

**Done when**:
- [ ] Lista padrão do sincronismo manual contém `Metrorio`, os 9 consórcios e STPC/STPL/TEC
- [ ] Gate quick passa sem perder testes da spec existente

**Tests**: unit
**Gate**: quick
**Commit**: `feat(sincronismo): sync Metrorio orders from BigQuery`

---

### T3: Cron usa as listas separadas

**What**: `CronJobsService.CONSORCIOS` vira `CONSORCIOS_TERCA_SEXTA`; o job horário sincroniza `CONSORCIOS_SINCRONIZADOS` + modais.
**Where**: `src/cron-jobs/cron-jobs.service.ts`
**Depends on**: T2
**Reuses**: T1
**Requirement**: METRO-02, METRO-03

**Tools**:
- MCP: NONE
- Skill: NONE

**Done when**:
- [ ] `remessaConsorciosExec` continua com os 9 consórcios (via `CONSORCIOS_TERCA_SEXTA`)
- [ ] Sincronismo horário inclui Metrorio
- [ ] Nenhum `remessa*Exec` em `onModuleLoad`; nenhum job reativado
- [ ] Gate full passa (fim da fase)

**Tests**: none
**Gate**: full
**Commit**: `feat(cron-jobs): sync Metrorio hourly without adding it to the Tue/Fri remessa`

---

### T4: Fluxo de pagamento parametrizado (consórcios × Metrorio)

**What**: `HeaderName.METRORIO`, `FLUXO_CONSORCIOS`/`FLUXO_METRORIO` e o parâmetro `fluxo` em `PagamentoConsorcioService` (preparar com sincronismo prévio, limpar, gerar, enviar), com spec nova.
**Where**: `src/cnab/novo-remessa/service/pagamento-consorcio.service.ts`
**Depends on**: None (fase anterior concluída)
**Reuses**: `HeaderName.GRATUIDADE_PENDENTE` (header próprio), `OrdemPagamentoService.sincronizarOrdensPagamento`
**Requirement**: METRO-07, METRO-08, METRO-09, METRO-10, METRO-11, METRO-12

**Tools**:
- MCP: NONE
- Skill: NONE

**Done when**:
- [ ] Metrorio: sincroniza `['Metrorio']` no intervalo antes de agrupar; agrupa `['Metrorio']` com `contaBilhetagem`; `prepararRemessa` recebe `HeaderName.METRORIO`
- [ ] Falha no sincronismo propaga e não agrupa nem prepara
- [ ] Consórcios: sem sincronismo, 9 nomes, `HeaderName.CONSORCIO` como hoje
- [ ] Gerar/enviar/limpar usam header e lista do fluxo
- [ ] Gate quick passa

**Tests**: unit
**Gate**: quick
**Commit**: `feat(pagamento-consorcio): parameterize payment flow and add Metrorio flow`

---

### T5: Endpoints `pagamentos/metrorio`

**What**: `PagamentoMetrorioController` (preparar, limpar preparo, gerar remessa, enviar ao banco) registrado no `CnabModule`, com spec.
**Where**: `src/cnab/novo-remessa/controller/pagamento-metrorio.controller.ts`
**Depends on**: T4
**Reuses**: `pagamento-consorcio.controller.ts` (DTOs, guards, papéis)
**Requirement**: METRO-10

**Tools**:
- MCP: NONE
- Skill: NONE

**Done when**:
- [ ] Cada rota chama o serviço com `FLUXO_METRORIO`
- [ ] Mesmos papéis/guards do controller de consórcios
- [ ] Gate full passa (fim da fase)

**Tests**: unit
**Gate**: full
**Commit**: `feat(pagamento-metrorio): add pagamentos/metrorio endpoints`

---

### T6: Ciclo D+1 útil no utilitário de agendamento

**What**: Tipo `metrorio`, `periodoMetrorio`, `diasPermitidos(tipo)` e `periodoDoAgendamento(tipo, data)`, com spec.
**Where**: `src/cnab/novo-remessa/service/agendamento-pagamento.utils.ts`
**Depends on**: None (fase anterior concluída)
**Reuses**: `periodoDoPagamento`, helpers de data ISO do próprio arquivo
**Requirement**: METRO-04, METRO-05, METRO-06, METRO-13

**Tools**:
- MCP: NONE
- Skill: NONE

**Done when**:
- [ ] ter/qua/qui/sex → D-1..D-1; seg → sex..dom anteriores; sáb/dom → null
- [ ] `diasPermitidos('metrorio')` = [1,2,3,4,5]; demais = [2,5]
- [ ] `TIPOS_AGENDAMENTO` contém `metrorio`
- [ ] Gate quick passa

**Tests**: unit
**Gate**: quick
**Commit**: `feat(agendamento): add Metrorio business-day D+1 period`

---

### T7: Agendamento cria e executa o tipo Metrorio

**What**: `criar` valida dias por tipo; `executarDevidos` usa o período do tipo; `preparar` despacha `metrorio` com `FLUXO_METRORIO`.
**Where**: `src/cnab/novo-remessa/service/agendamento-pagamento.service.ts`
**Depends on**: T6
**Reuses**: `agendamento-pagamento.service.spec.ts`
**Requirement**: METRO-14, METRO-15, METRO-16, METRO-17

**Tools**:
- MCP: NONE
- Skill: NONE

**Done when**:
- [ ] Metrorio aceita seg–sex; sáb/dom rejeitados com `Escolha dias úteis (segunda a sexta) para o Metrorio.`
- [ ] Demais tipos mantêm terça/sexta e as mensagens atuais
- [ ] Execução devida numa segunda grava período sex..dom e prepara o Metrorio
- [ ] Gate full passa (fim da fase)

**Tests**: unit
**Gate**: full
**Commit**: `feat(agendamento): schedule Metrorio preparation on business days`

---

### T8: Metrorio no `consorcio-resolver`

**What**: `CONSORCIOS` do resolver de relatórios inclui `METRORIO`, com asserção na spec existente.
**Where**: `src/relatorio/movimentacao-financeira-v2/status/consorcio-resolver.ts`
**Depends on**: None (fase anterior concluída)
**Reuses**: `consorcio-resolver.spec.ts`
**Requirement**: METRO-21

**Tools**:
- MCP: NONE
- Skill: NONE

**Done when**:
- [ ] Lista do resolver contém `Metrorio`
- [ ] Gate quick passa

**Tests**: unit
**Gate**: quick
**Commit**: `feat(relatorio): include Metrorio in report consortium resolver`

---

### T9: Metrorio nas listas SQL dos relatórios

**What**: Incluir `'Metrorio'` nas listas de consórcio dos relatórios consolidado, movimentação, financial-movement e sintético (onde TUSE/GTU estão).
**Where**: `src/relatorio/` (listas de consórcio dos repositórios/serviço de relatório)
**Depends on**: T8
**Reuses**: commit `48467f65` (TUSE)
**Requirement**: METRO-21

**Tools**:
- MCP: NONE
- Skill: NONE

**Done when**:
- [ ] Toda lista de relatório que tem TUSE passa a ter Metrorio
- [ ] Specs de relatório que hoje passam continuam passando
- [ ] Gate build passa

**Tests**: none
**Gate**: build
**Commit**: `feat(relatorio): list Metrorio in report consortium filters`

---

### T10: Regra de negócio e glossário

**What**: `docs/rn/RN-00NN` com o ciclo D+1 útil, o fluxo separado e os requisitos/SQL de conferência do cadastro; `CONTEXT.md` (Consórcio + índice de RN).
**Where**: `docs/rn/`
**Depends on**: T9
**Reuses**: skill `regras-negocios`
**Requirement**: METRO-22

**Tools**:
- MCP: NONE
- Skill: `regras-negocios`

**Done when**:
- [ ] RN criada e indexada no `CONTEXT.md`
- [ ] Gate build (`npm run validate`) passa

**Tests**: none
**Gate**: build
**Commit**: `docs(rn): document Metrorio D+1 cycle and user registration`

---

### T11: Tipo Metrorio na tela de agendamento (app-cct)

**What**: `agendamentoUtils` ganha o tipo `metrorio` e os dias seg–sex só para ele; a tela usa os dias do tipo.
**Where**: `app-cct/src/app/main/pages/pagamentos/agendamentoUtils.js`
**Depends on**: None (fase anterior concluída)
**Reuses**: `agendamentoUtils.test.js`
**Requirement**: METRO-18

**Tools**:
- MCP: NONE
- Skill: NONE

**Done when**:
- [ ] `rotuloTipo('metrorio') === 'Metrorio'`
- [ ] Dias do Metrorio = seg–sex; demais tipos = ter/sex
- [ ] Gate quick-app passa

**Tests**: unit
**Gate**: quick
**Commit**: `feat(agendamento): add Metrorio type with business days`

---

### T12: Tela Pagamentos - Metrorio (app-cct)

**What**: `PagamentoMetrorioApp` com `apiBasePath="/pagamentos/metrorio"`, rota, entrada no catálogo de telas (masterTi) e no menu.
**Where**: `app-cct/src/app/auth/telas/catalogo.js`
**Depends on**: T11
**Reuses**: `PagamentoConsorciosApp.js`, `permissoesTelas.test.js`
**Requirement**: METRO-19

**Tools**:
- MCP: NONE
- Skill: NONE

**Done when**:
- [ ] Rota `pagamentos/metrorio` exige masterTi (teste de permissão)
- [ ] Gate quick-app passa

**Tests**: unit
**Gate**: quick
**Commit**: `feat(pagamentos): add Metrorio payment screen`

---

### T13: Metrorio no filtro de consórcio dos relatórios (app-cct)

**What**: `BASE_REPORT_CONSORCIOS` ganha `Metrorio`.
**Where**: `app-cct/src/app/main/pages/admin/Report/components/consorcioOptions.js`
**Depends on**: T12
**Reuses**: `consorcioOptions.test.js`
**Requirement**: METRO-20

**Tools**:
- MCP: NONE
- Skill: NONE

**Done when**:
- [ ] Opções de consórcio contêm `Metrorio`
- [ ] Gate quick-app passa

**Tests**: unit
**Gate**: quick
**Commit**: `feat(relatorios): add Metrorio to consortium filter options`

---

## Diagram-Definition Cross-Check

| Task | Depends On (task body) | Diagram Shows | Status |
| --- | --- | --- | --- |
| T1 | None | início da Phase 1 | ✅ Match |
| T2 | T1 | T1 → T2 | ✅ Match |
| T3 | T2 | T2 → T3 | ✅ Match |
| T4 | None (Phase 1 concluída) | início da Phase 2 | ✅ Match |
| T5 | T4 | T4 → T5 | ✅ Match |
| T6 | None (Phase 2 concluída) | início da Phase 3 | ✅ Match |
| T7 | T6 | T6 → T7 | ✅ Match |
| T8 | None (Phase 3 concluída) | início da Phase 4 | ✅ Match |
| T9 | T8 | T8 → T9 | ✅ Match |
| T10 | T9 | T9 → T10 | ✅ Match |
| T11 | None (Phase 4 concluída) | início da Phase 5 | ✅ Match |
| T12 | T11 | T11 → T12 | ✅ Match |
| T13 | T12 | T12 → T13 | ✅ Match |

## Test Co-location Validation

| Task | Code Layer Created/Modified | Matrix Requires | Task Says | Status |
| --- | --- | --- | --- | --- |
| T1 | constantes | unit | unit | ✅ OK |
| T2 | service | unit | unit | ✅ OK |
| T3 | cron job | none | none | ✅ OK |
| T4 | service | unit | unit | ✅ OK |
| T5 | controller | unit | unit | ✅ OK |
| T6 | utils | unit | unit | ✅ OK |
| T7 | service | unit | unit | ✅ OK |
| T8 | utils de relatório | unit | unit | ✅ OK |
| T9 | listas SQL privadas | none | none | ✅ OK |
| T10 | docs | none | none | ✅ OK |
| T11 | app utils | unit | unit | ✅ OK |
| T12 | app catálogo | unit | unit | ✅ OK |
| T13 | app utils | unit | unit | ✅ OK |
