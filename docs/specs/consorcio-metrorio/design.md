# Consórcio Metrorio Design

Spec: `docs/specs/consorcio-metrorio/spec.md`

## Decisões

1. **Listas de consórcio numa constante única** (`src/cnab/const/consorcios.const.ts`):
   - `METRORIO = 'Metrorio'`
   - `CONSORCIOS_TERCA_SEXTA`: os 9 atuais, na ordem atual.
   - `CONSORCIOS_DIARIOS = [METRORIO]`
   - `CONSORCIOS_SINCRONIZADOS = [...CONSORCIOS_TERCA_SEXTA, ...CONSORCIOS_DIARIOS]`

   `CronJobsService.CONSORCIOS` e o `CONSORCIOS` de `PagamentoConsorcioService` passam a ser `CONSORCIOS_TERCA_SEXTA`. O sincronismo (job horário e `CONSORCIOS_E_MODAIS_SINCRONIZADOS`) usa `CONSORCIOS_SINCRONIZADOS`. O Metrorio é sincronizado e nunca entra no ciclo terça/sexta (METRO-01..03).

2. **Fluxo de pagamento parametrizado, sem serviço novo.** `PagamentoConsorcioService` ganha um parâmetro opcional `fluxo: FluxoPagamentoConsorcio` (`{ consorcios, headerName, sincronizarAntes }`). O padrão é `FLUXO_CONSORCIOS` (9 consórcios, `HeaderName.CONSORCIO`, sem sincronismo), o que mantém o comportamento atual (METRO-12). O Metrorio usa `FLUXO_METRORIO` (`[METRORIO]`, `HeaderName.METRORIO`, `sincronizarAntes: true`).
   - `prepararPagamentos`: se `sincronizarAntes`, chama `OrdemPagamentoService.sincronizarOrdensPagamento(inicio, fim, consorcios, true, { origem: 'manual' })` antes de agrupar. O erro propaga e nada é agrupado (METRO-07, METRO-11).
   - `prepararRemessa(..., headerNameOverride = fluxo.headerName)`: o header separado garante que `gerarHeaderArquivo` não reaproveita o header aberto do outro fluxo (METRO-09).
   - `gerarRemessa`, `enviarParaBanco` e `limparPreparoAtual` usam `fluxo.headerName` e `fluxo.consorcios` (METRO-10).

3. **`HeaderName.METRORIO = 'METRORIO'`.** `remessaName` é varchar, então não precisa de migration. Precedente: `GRATUIDADE_PENDENTE`.

4. **Controller `pagamentos/metrorio`** (`PagamentoMetrorioController`): `POST preparar`, `DELETE preparo`, `POST gerar-remessa`, `POST enviar-banco`. Mesmos DTOs, guards e papéis do `PagamentoConsorcioController`. Delega com `FLUXO_METRORIO`. Sem edição de valor BI (fora do escopo).

5. **Agendamento.** Em `agendamento-pagamento.utils`:
   - `TIPOS_AGENDAMENTO` ganha `metrorio`.
   - `periodoMetrorio(data)` implementa o ciclo útil: ter–sex → D-1; seg → sex..dom; sáb/dom → `null` (METRO-04..06).
   - `diasPermitidos(tipo)`: `metrorio` → seg–sex; demais → ter/sex.
   - `periodoDoAgendamento(tipo, data)`: `metrorio` → `periodoMetrorio`; demais → `periodoDoPagamento`.

   No `AgendamentoPagamentoService`:
   - `criar` valida com `diasPermitidos(tipo)` e usa a mensagem própria do Metrorio (METRO-14..16).
   - `executarDevidos` usa `periodoDoAgendamento`.
   - `preparar` despacha `metrorio` para `consorcios.prepararPagamentos(inicio, fim, FLUXO_METRORIO)` (METRO-17).

6. **Cron.** Só troca de constantes (`CONSORCIOS` → `CONSORCIOS_TERCA_SEXTA`; lista do sincronismo → `CONSORCIOS_SINCRONIZADOS`). Nenhum `remessa*Exec` é ligado; nada em `onModuleLoad`.

7. **Relatórios.** O nome `'Metrorio'` entra nas listas de relatório onde TUSE/GTU estão (precedente: commit `48467f65`). `consorcio-resolver` importa `METRORIO`.

8. **app-cct.**
   - `agendamentoUtils` ganha o tipo `metrorio` e os dias seg–sex para ele.
   - Tela `PagamentoMetrorioApp` reaproveita `PagamentoRemessaPage` com `apiBasePath="/pagamentos/metrorio"`: rota, catálogo de telas (masterTi) e menu.
   - `consorcioOptions` ganha `Metrorio`.

## Riscos verificados

- `p_agrupar_ordens` (Postgres local) filtra `"nomeConsorcio" = ANY(consorcios)`, `dataCaptura` no intervalo e ordens não agrupadas. Também exige dados bancários completos e usuário não bloqueado. Funciona com `['Metrorio']`.
- `sincronizarOrdensPagamento` só faz upsert das ordens vindas do BigQuery. A reconciliação diária é só auditoria. Rodar com `['Metrorio']` não altera ordens de outros consórcios.
- As consultas de listar e limpar preparo filtram por `nomeConsorcio = ANY($consorcios)`, então ficam isoladas por fluxo.
