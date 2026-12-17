# Descontos por consórcio - Design

**Spec**: `docs/specs/descontos-consorcios/spec.md`
**Contexto**: `docs/specs/descontos-consorcios/context.md`
**Status**: Approved (2026-12-17)

---

## Architecture Overview

Abordagem escolhida pelo usuário (2026-12-17): **plano de desconto**.

Um módulo puro (`desconto-consorcio.utils.ts`) recebe três entradas:
- os pagamentos agrupados do preparo, com as ordens de cada um;
- as versões de desconto vigentes;
- o que já foi retirado no ciclo.

E devolve, por pagamento (OPA), o líquido, o valor efetivado, as parcelas de cada desconto e os pagamentos bloqueados. `RemessaService.prepararRemessa` recebe o plano só no caminho de consórcios. `gerarDetalheAB` grava o líquido em `valorLancamento` e, na mesma transação, as linhas de `desconto_consorcio_aplicado`. O "Próximo pagamento" usa o mesmo módulo puro.

```mermaid
graph TD
    subgraph Entradas de preparo
      M[POST pagamentos/consorcios/preparar] --> PCS
      AG[Agendamento tipo consorcios] --> PCS[PagamentoConsorcioService.prepararPagamentos]
      CR[cron geradorRemessaExec - desligado] --> RS
    end
    PCS --> RS[RemessaService.prepararRemessa]
    RS -->|opcoesDesconto - só consórcios| DCS[DescontoConsorcioService.planejar]
    DCS --> DCR[(desconto_consorcio_versao)]
    DCS --> DAR[(desconto_consorcio_aplicado)]
    DCS --> U[desconto-consorcio.utils - plano puro]
    RS -->|plano por OPA| DA[gerarDetalheAB]
    DA -->|transação| DET[(detalhe_a + desconto_consorcio_aplicado)]
    RET[RetornoService.aplicarAcrescimoIntersul] -->|valorRealEfetivado = bruto - retidos| DET
    CON[Conciliação do extrato] -->|débito à parte gravado| DAR
    PP[Próximo pagamento] --> U
    PP --> DAR
    UI[app-cct: Pagamentos > Descontos] --> CTRL[DescontoConsorcioController]
    CTRL --> DCS
```

### Ordem dentro de `prepararRemessa` (caminho de consórcios)

1. `getOrdens` seleciona as OPAs (como hoje).
2. `resolverOrdem` resolve cada OPA e descarta as que têm cadastro incompleto (como hoje).
3. **Novo:** `descontoService.planejar(opasResolvidas)`:
   - lê o cadastro uma vez (DESC-23: se falhar, lança o erro e nada é preparado);
   - lê as ordens de cada OPA (`dataOrdem`, `valor`, `nomeConsorcio`);
   - lê o que já foi retirado em cada (consórcio, ciclo);
   - devolve `PlanoDesconto`.
   - O plano é calculado **depois** dos descartes de `resolverOrdem`. Os descartes tardios (`:251-259`, lote ou DetalheB) não gravam o DetalheA, então não gravam linhas aplicadas (DESC-24). O R$ que ficou na parte deles volta no preparo seguinte, porque "já retirado" só conta linhas gravadas.
4. OPAs bloqueadas não chegam a `gerarDetalheAB`: ficam em `statusRemessa = 0` (como um descarte) e entram no `Map` de descartes com o motivo (DESC-19, DESC-20).
5. `gerarDetalheAB` usa `plano.porOpa.get(opa.id)`:
   - `valorLancamento = liquido`;
   - `valorRealEfetivado = efetivado` (bruto − retidos);
   - salva o DetalheA e as linhas aplicadas numa transação.
6. **Re-preparo** de um DetalheA já existente (`:503-505`): mantém o `valorLancamento` gravado e as linhas aplicadas, sem replanejar. O `valorRealEfetivado` passa a vir de `bruto − retidos gravados`, e não do `valorLancamento`. Sem isso o DESC-29 falha no re-preparo.

---

## Code Reuse Analysis

### Existing Components to Leverage

| Component | Location | How to Use |
| --- | --- | --- |
| `getCicloPagamento` | `src/antifraud/ciclo-pagamento.ts:20` | Ciclo de uma `dataOrdem` (`dataInicio` = primeiro dia), em UTC. Usado no preparo e no dashboard (Goal 2). |
| `OpcoesDescontoIndevido` e o idempotente de `gerarDetalheAB` | `remessa.service.ts:55-64, 503-517` | Precedente: parâmetro opcional de `prepararRemessa` e re-preparo que não abate de novo. `OpcoesDescontoConsorcio` segue o mesmo formato. |
| `Map` de descartes de `prepararRemessa` | `remessa.service.ts:89-93, 291` | Leva o motivo do bloqueio. |
| `limparPreparo` (transação) | `pagamento-consorcio.repository.ts:241-315` | Apaga também `desconto_consorcio_aplicado` na mesma transação (DESC-25). A FK com `ON DELETE CASCADE` garante o mesmo efeito. |
| `semPagamentoEnviado` | `repository/sem-pagamento-enviado.sql.ts` | Padrão SQL para "ciclo enviado ao banco" (`header_arquivo.status = 'remessaEnviado'`). |
| `sqlNormalizarGrupo`, `CONSORCIOS_BILHETAGEM` | `dashboard-pagamentos.utils.ts:19-57` | Lista dos consórcios do cadastro e regra MOBI-Rio BUM → MobiRio. |
| `@Telas`, `RolesGuard`, `TELAS_EDITAVEIS` | `roles/telas.decorator.ts`, `permissao-telas/telas.ts` | Chave `pagamentos-descontos`. |
| `aplicarAcrescimoIntersul` | `retorno.service.ts:130-146` | Sem mudança: já grava `valorRealEfetivado` ao efetivar. Basta o preparo gravar bruto − retidos ali (DESC-29, DESC-30). |
| `PagamentoConfiguracoesApp.js` + `agendamentoUtils.js` | app-cct `pages/pagamentos/` | Modelo da tela Descontos (formulário, tabela e utilitário puro com teste). |
| Integração com Postgres descartável | `agendamento-pagamento.integration.spec.ts:8-9` | Padrão para os testes de repositório e preparo (variável de ambiente; sem ela a suíte é pulada). |

### Integration Points

| System | Integration Method |
| --- | --- |
| Preparo de consórcios | Novo parâmetro opcional `opcoesDesconto` em `prepararRemessa`, passado só por `PagamentoConsorcioService.prepararPagamentos` e `geradorRemessaExec` (cron). Modais, guardadores, pendentes, gratuidade e único não mudam. |
| Banco | Migrations novas em `src/database/migrations/3-cnab-refactor/`, SQL cru, snake_case. `desconto_grupo_pagamento` fica intacta, só leitura. |
| Retorno | Nenhuma mudança de código; depende do `valorRealEfetivado` gravado no preparo. |
| Conciliação do extrato | `findPagamentos` passa a trazer a soma do débito à parte por `detalhe_a`. `montarBlocos` usa esse valor quando ele existe (DESC-47). |
| Dashboard | `proximo-pagamento.repository/service/utils` trocam `desconto_grupo_pagamento` pelo novo cadastro, e o `PUT .../desconto` sai (DESC-35). |
| app-cct | Página nova, colunas novas nos preparados de consórcios, dashboard só leitura e o contrato novo da resposta do preparo (DESC-20). |

---

## Components

### API

#### `desconto-consorcio.utils.ts` (puro)

- **Purpose**: regras de cálculo, sem I/O.
- **Location**: `src/cnab/novo-remessa/service/desconto-consorcio.utils.ts`
- **Interfaces**:
  - `versaoVigente(versoes: DescontoVersao[], dia: string): DescontoVersao | null`: escolhe a versão de maior (`inicio`, `versao`) com `inicio ≤ dia`, e só vale se `fim` for nulo ou `≥ dia` (DESC-14).
  - `planejarDescontos(entrada: EntradaPlano): PlanoDesconto`:
    - agrupa as ordens de cada OPA por (consórcio normalizado, `getCicloPagamento(dataOrdem).dataInicio`);
    - percentual: arredondado meio para cima sobre o bruto do consórcio no preparo e no ciclo;
    - R$: o restante do ciclo (`valor − jáRetirado`);
    - bloqueio quando `soma ≥ bruto` (DESC-19), e aí todas as OPAs do consórcio com ordens desse ciclo ficam bloqueadas;
    - rateio pelos brutos das OPAs, com piso e a sobra no maior (DESC-18);
    - por OPA: `liquido = bruto − todos`, `efetivado = bruto − retidos`.
  - `validarDesconto(dto, hoje): ErroCampo[]`: DESC-04 a DESC-09, compartilhada com o controller.
  - `situacao(versao, hoje): 'Programado' | 'Vigente' | 'Encerrado'` (DESC-11).
- **Dependencies**: `getCicloPagamento`, `sqlNormalizarGrupo` (só a regra de nome, em TS).
- **Reuses**: o arredondamento em centavos de `proximo-pagamento.utils.ts` (`descontoEmCentavos`).

#### `DescontoConsorcioRepository`

- **Location**: `src/cnab/novo-remessa/repository/desconto-consorcio.repository.ts`
- **Interfaces**:
  - `inserirVersao(v: NovaVersao, manager?): Promise<DescontoVersao>`
  - `listar(): Promise<DescontoComVersoes[]>` e `historico(descontoId): Promise<DescontoVersao[]>` (mais nova primeiro, DESC-40)
  - `versoesDosConsorcios(consorcios: string[]): Promise<DescontoVersao[]>`
  - `jaRetiradoNosCiclos(chaves: {consorcio, cicloInicio}[]): Promise<Map<string, Map<versaoDescontoId, centavos>>>`: soma de `desconto_consorcio_aplicado` (só linhas com DetalheA existente).
  - `ciclosEnviados(consorcio, de: string, ate?: string): Promise<string[]>`: `cicloInicio` com pagamento em `header_arquivo.status = 'remessaEnviado'` (DESC-10, DESC-39).
  - `gravarAplicados(linhas: AplicadoNovo[], manager): Promise<void>`
  - `aplicadosDoDetalheA(ids: number[]): Promise<Map<number, Aplicado[]>>`: usado nos preparados, no dashboard, no Valor BI e na conciliação.

#### `DescontoConsorcioService`

- **Location**: `src/cnab/novo-remessa/service/desconto-consorcio.service.ts`
- **Interfaces**:
  - `criar(dto, usuarioId)`: valida e responde 400; responde 409 se a vigência cobrir um ciclo enviado; grava a versão 1 (DESC-03, DESC-10).
  - `alterar(id, dto, usuarioId)` e `encerrar(id, fim, usuarioId)`: gravam uma versão nova; 409 se mudarem um ciclo enviado (DESC-37 a DESC-39).
  - `listar()` e `historico(id)`.
  - `planejar(opas: OpaResolvida[]): Promise<PlanoDesconto>`: lê e chama o utilitário puro.
  - `temDesconto(detalheAId): Promise<boolean>` (DESC-26).

#### `DescontoConsorcioController`

- **Location**: `src/cnab/novo-remessa/controller/desconto-consorcio.controller.ts`
- **Rotas** (`pagamentos/descontos`, `@Telas('pagamentos-descontos')`, `@Roles(master_ti)`, `AuthGuard('jwt')` + `RolesGuard`):
  - `GET /` (lista com situação)
  - `POST /`
  - `GET /:id/historico`
  - `POST /:id/alterar`
  - `POST /:id/encerrar`
  - Também devolve a lista de consórcios aceitos, para o formulário.

#### Mudanças em código existente

| Arquivo | Mudança | Requisitos |
| --- | --- | --- |
| `remessa.service.ts` | Parâmetro `opcoesDesconto?: { planejar(opas) }`. Chamada a `planejar` depois de `resolverOrdem`. OPAs bloqueadas vão para o mapa de descartes. `gerarDetalheAB` usa o plano, grava numa transação e corrige o `valorRealEfetivado` no re-preparo. | DESC-13, 15-25, 28 |
| `pagamento-consorcio.service.ts` | Passa `opcoesDesconto`. Devolve `{ preparados, bloqueados: {consorcio, ciclo, motivo}[] }`. `atualizarValorBi` responde 409 quando há desconto. | DESC-13, 20, 26, 27 |
| `pagamento-consorcio.repository.ts` | `listarPreparados` acrescenta `bruto`, `desconto`, `liquido` e `descontos[]` (descritivos). `limparPreparo` apaga os aplicados. | DESC-25, 42 |
| `agendamento-pagamento.service.ts` | Grava os bloqueados na `execucao_agendamento_pagamento`, no campo de mensagem que já existe (confirmar o nome do campo na tarefa). | DESC-20 |
| `cron-jobs.service.ts` (`geradorRemessaExec`) | Passa `opcoesDesconto` no caminho de consórcios. Sem teste, por política; conferido por leitura. | DESC-13 |
| `proximo-pagamento.*` | Lê o novo cadastro. Para o já preparado, usa os aplicados gravados; para o resto, usa `planejarDescontos`. `montarContas` passa a ter `retido`, `debitoAParte`, `liquido`, `necessario = bruto − retidos` e `foraDaRemessa`. Modais sem desconto. | DESC-31 a 34, 36 |
| `dashboard-pagamentos.controller.ts` | Remove o `PUT proximo-pagamento/desconto`, que passa a responder 404. | DESC-35 |
| `extrato-conciliacao.repository.ts` e `.utils.ts` | Traz `debitoAParte` por `detalhe_a`. Quando ele é > 0, usa esse valor em vez de `valor × 0,05`. | DESC-47 |
| `permissao-telas/telas.ts` | Adiciona `pagamentos-descontos`. | DESC-01, 02 |

### app-cct

| Componente | Local | Função |
| --- | --- | --- |
| `descontosUtils.js` (+ teste) | `src/app/main/pages/pagamentos/` | Mesmas regras de validação de DESC-04 a DESC-09 e formatação (DESC-12). |
| `PagamentoDescontosApp.js` | idem | Formulário (consórcio, forma, valor, efeito, descritivo, início, fim) e tabela com situação, histórico, alterar e encerrar (DESC-11, 37-40). |
| `PagamentoConfig.js`, `masterConfig.js`, `auth/telas/catalogo.js` | existentes | Rota, item de menu e tela `pagamentos-descontos` (DESC-01). |
| `PagamentoRemessaPage.js` / `PagamentoConsorciosApp.js` | existentes | Colunas bruto, desconto e líquido; esconde a edição do Valor BI com "Pagamento com desconto"; aviso dos bloqueados da resposta nova do preparo (DESC-20, 42, 43). |
| `ProximoPagamento.js`, `proximoPagamentoUtils.js` (+ teste) | `dashboardPagamentos/` | Exibe retido, débito à parte, líquido e "Fora da remessa"; remove `DialogDescontoGrupo.js` e o botão de editar (DESC-31 a 35). |

---

## Data Models

### `desconto_consorcio`

Identidade do desconto, que não muda entre versões.

```sql
CREATE TABLE desconto_consorcio (
  id          serial PRIMARY KEY,
  consorcio   varchar(200) NOT NULL,      -- um de CONSORCIOS_BILHETAGEM
  criado_por  integer REFERENCES "user"(id) ON DELETE SET NULL,
  criado_em   timestamptz NOT NULL DEFAULT now()
);
```

### `desconto_consorcio_versao`

Só recebe inserções. Cada alteração ou encerramento é uma linha nova.

```sql
CREATE TABLE desconto_consorcio_versao (
  id                     serial PRIMARY KEY,
  desconto_consorcio_id  integer NOT NULL REFERENCES desconto_consorcio(id),
  versao                 integer NOT NULL,
  forma                  varchar(10) NOT NULL CHECK (forma IN ('percentual','valor')),
  valor                  numeric(14,2) NOT NULL CHECK (valor > 0),
  efeito                 varchar(15) NOT NULL CHECK (efeito IN ('retido','debito_a_parte')),
  descritivo             varchar(200) NOT NULL,
  inicio                 date NOT NULL,
  fim                    date NULL CHECK (fim IS NULL OR fim >= inicio),
  criado_por             integer REFERENCES "user"(id) ON DELETE SET NULL,
  criado_em              timestamptz NOT NULL DEFAULT now(),
  UNIQUE (desconto_consorcio_id, versao)
);
```

**Resolução** (DESC-14, DESC-37, DESC-38). Num dia `d`, vale a versão de maior (`inicio`, `versao`) com `inicio ≤ d`, desde que `fim` seja nulo ou `≥ d`.
- **Alterar a partir de D:** grava uma versão com `inicio = D`. Antes de D continua valendo a anterior, que na prática fica encerrada em D − 1.
- **Encerrar em F:** grava uma cópia da versão vigente em F com `fim = F`.

### `desconto_consorcio_aplicado`

```sql
CREATE TABLE desconto_consorcio_aplicado (
  id                            serial PRIMARY KEY,
  detalhe_a_id                  integer NOT NULL REFERENCES detalhe_a(id) ON DELETE CASCADE,
  desconto_consorcio_versao_id  integer NOT NULL REFERENCES desconto_consorcio_versao(id),
  consorcio                     varchar(200) NOT NULL,
  ciclo_inicio                  date NOT NULL,
  efeito                        varchar(15) NOT NULL,
  valor                         numeric(14,2) NOT NULL CHECK (valor > 0)
);
CREATE INDEX ON desconto_consorcio_aplicado (consorcio, ciclo_inicio);
CREATE INDEX ON desconto_consorcio_aplicado (detalhe_a_id);
```

O bruto do pagamento é `ordem_pagamento_agrupado."valorTotal"`, que não muda (DESC-21). Líquido = `detalhe_a."valorLancamento"`.

### Plano (TS)

```typescript
interface PlanoDesconto {
  porOpa: Map<number, { bruto: number; liquido: number; efetivado: number; aplicados: AplicadoNovo[] }>; // centavos
  bloqueados: { opaIds: number[]; consorcio: string; cicloInicio: string; motivo: string }[];
}
```

---

## Error Handling Strategy

| Error Scenario | Handling | User Impact |
| --- | --- | --- |
| Cadastro inválido | 400 com a lista de campos | Mensagem no campo (o front valida antes) |
| Vigência cobre um ciclo enviado | 409 | "Ciclo já enviado ao banco: …" |
| Falha ao ler o cadastro no preparo | Exceção antes de qualquer `gerarDetalheAB`; nada preparado | Preparo manual com erro; agendamento com falha registrada |
| Descontos ≥ bruto | OPAs do consórcio no ciclo ficam em status 0; motivo no mapa de descartes | Aviso na tela de preparados, na execução do agendamento e "Fora da remessa" no dashboard |
| Falha entre o DetalheA e as linhas aplicadas | Os dois saves na mesma transação | Nenhum DetalheA com desconto sem registro |
| Editar o Valor BI de um pagamento com desconto | 409 | "Pagamento com desconto: altere o desconto e refaça o preparo" |

---

## Risks & Concerns

| Concern | Location (file:line) | Impact | Mitigation |
| --- | --- | --- | --- |
| `prepararRemessa` sem transação | `remessa.service.ts:84-291` | DetalheA gravado sem as linhas aplicadas: o R$ seria retirado de novo | Transação só no par DetalheA + aplicados dentro de `gerarDetalheAB` |
| Re-preparo sobrescreve `valorRealEfetivado` com o líquido | `remessa.service.ts:503-505` | O retorno da Intersul efetivaria pelo líquido (DESC-29 falha) | Usar bruto − retidos gravados; teste de integração de re-preparo da Intersul |
| `P_AGRUPAR_ORDENS` de 5 parâmetros não versionada | `ordem-pagamento.repository.ts:921-927` | Comportamento do agrupamento só documentado em `consorcio-metrorio/design.md:46` | Não mexer na procedure (bloqueio por OPA); testes de integração criam as OPAs direto |
| OPA mistura ciclos (seleção por `dataCaptura`) | `ordem-pagamento-agrupado.repository.ts:135-184` | Desconto calculado pelo ciclo errado | O plano separa as ordens de cada OPA por `dataOrdem`; teste com `dataOrdem` e `dataCaptura` em ciclos diferentes (mutante A22 da v1) |
| `renovarNsaRemessa` volta `remessaEnviado` para `remessaGerado` | `remessa.service.ts:425-450` | Um ciclo enviado volta a aceitar mudança de desconto | Anotar no ADR; a renovação é rara e manual |
| Cron sem teste, por política | `cron-jobs.service.ts:721-748` | Caminho esquecido (aconteceu na v1) | Uma tarefa só para ele, conferida por leitura; o cron hoje está desligado (`:234`) |
| `atualizarValorBi` não confere status | `pagamento-consorcio.service.ts:56-77` | Fora do escopo, exceto a trava de desconto | Só a trava do DESC-26 |
| Suítes de integração puladas no `validate` | `agendamento-pagamento.integration.spec.ts:8` | O CI não protege a gravação do líquido | Rodar as suítes com banco local em cada tarefa e registrar o resultado na validação |
| Front: a lista de preparados vem da resposta do POST | `PagamentoRemessaPage.js:479-488` | Mudar a resposta quebra a tela | API e front mudam juntos; o front aceita os dois formatos durante a tarefa |

---

## Tech Decisions

| Decision | Choice | Rationale |
| --- | --- | --- |
| Versões | Tabela de identidade + tabela de versões só com inserções | Histórico completo; "alterar" e "encerrar" sem apagar (DESC-37 a DESC-40) |
| Valor efetivado | `valorRealEfetivado = bruto − retidos` gravado no preparo | Vai zerado no arquivo (`remessa.service.ts:341`); o retorno da Intersul já o usa; para os outros consórcios é igual ao líquido, o mesmo significado de hoje |
| Unidade do bloqueio | A OPA inteira | Decisão do usuário; não mexe no agrupamento |
| Resposta do preparo manual | `{ preparados, bloqueados }` | DESC-20; o front muda junto |
| ADR | `docs/adr/0025-descontos-por-consorcio.md` | Tabela nova e mudança no valor remetido: decisão difícil de reverter (CLAUDE.md) |
| Testes | Utilitário puro primeiro; integração com Postgres descartável para repositório, preparo e retorno; `validate:update-baseline` a cada spec nova | Política do repositório (PROJECT.md, "Testing") |
