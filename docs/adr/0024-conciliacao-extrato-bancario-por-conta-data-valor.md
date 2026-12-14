# ADR 0024: Conciliação do extrato bancário por conta, data e valor

Data: 2026-12-10
Status: aceito

## Contexto

Na tela `extrato-contas/detalhe` do `app-cct`, a área financeira quer clicar num lançamento de saída de pagamentos
(`PAGAMENTO A FORNECEDOR` / `PAG FORNEC`) ou de devolução (`DEVOLUCAO DE TED` / `EST PG FOR`) e ver quais pagamentos
(`detalhe_a`) ele contém.

Nada liga uma linha de `extrato_detalhe_e` a um `detalhe_a`:

- O `numeroDocumento` da saída é sempre `0444773…`.
- O `numeroDocumento` da devolução não bate com o `nsr`, o lote nem o banco do favorecido. Isso foi conferido nas
  devoluções de 11/2026.
- O retorno não grava `dataEfetivacao`, `valorRealEfetivado` nem `numeroDocumentoBanco` no `detalhe_a`.

O que liga os dois é a conta (pagador), a data e o valor. Esse vínculo foi medido no dump de produção de
23/11/2026, de 03/2025 a 11/2026.

**Saídas.** O banco lança uma linha por bloco, e um bloco é um `header_arquivo` × (TED, forma `41`, ou crédito em
conta, formas `01` e `05` somadas). A data é a de vencimento do `detalhe_a`. Mais de um bloco do mesmo dia pode virar
uma linha só. Exemplo: em 10/11/2026 a bilhetagem somou os arquivos NSA 1301 e 1302. O valor da linha inclui os
pagamentos devolvidos depois. Do bloco saem:

- os rejeitados antes do débito (status 4, ocorrência diferente de `02`);
- a parte da Intersul, que o banco debita à parte como `DEBITO AUTORIZADO`. De 09/2026 em diante ela é exatamente
  `round(valor × 0,05, 2)` do `detalhe_a` da Intersul, com o `valorLancamento` já cheio, e o débito às vezes cai dias
  depois. Exemplo: a saída de 22/09/2026 teve o débito em 25/09/2026. De 03 a 08/2026 o valor não era 5%, mas o
  `DEBITO AUTORIZADO` caía no mesmo dia e era exatamente a diferença. Exemplo: em 17/03/2026 foram R$ 263.361,93.

**Devoluções.** Cada linha corresponde a um `detalhe_a` de mesmo pagador, com vencimento no mesmo dia e mesmo valor.
O status do histórico é 4 com ocorrência diferente de `00`/`BD`, ou 5. O 5 vale porque a pendência paga sobrescreve o
motivo para `00`, e a tabela `ocorrencia` está vazia nesses casos.

## Decisão

- A conciliação é calculada na hora (`GET extrato/dashboard/conciliacao/:id`) e não é gravada.
- Ela é determinística e olha só o dia e a conta do lançamento, sem estado entre dias:
  - **Saídas:** todas as saídas do dia são casadas juntas com os blocos do dia. Cada bloco pode valer o bruto, o
    bruto sem os rejeitados, ou um desses menos a parte da Intersul. Só o bloco que tem pagamento da Intersul recebe
    esse desconto. A parte da Intersul pode ser 5%, `valor − valor/1,05` (retorno antigo) ou o valor de um
    `DEBITO AUTORIZADO` do mesmo dia. A busca é de subconjunto, dentro de um limite. Não procuramos débito em outros
    dias, porque ele pode cobrir várias saídas.
  - **Devoluções:** o casamento é pelo valor no mesmo dia. Se houver mais de um candidato com o mesmo valor, todos
    aparecem e a resposta é marcada como `ambiguo`. Sem candidato no dia, procuramos até 7 dias antes (`aproximado`).
- Quando nada fecha exato, a tela nunca vem vazia. Mostra o(s) bloco(s) de menor diferença como `aproximado`, com a
  diferença, ou os blocos do dia como `sem_correspondencia`.

## Consequências

- Cobertura no dump de 23/11/2026, de 03/2025 a 11/2026, com 1.301 lançamentos e resposta p50 de 158 ms:
  - saídas: 519 de 565 exatas (92%), 42 aproximadas e 4 sem correspondência;
  - devoluções: 642 de 736 exatas, 78 ambíguas (valores repetidos no dia) e 16 sem correspondência, quase todas de
    08/06/2026;
  - em 11/2026 foram 100% das saídas e das devoluções.
- Ficam como aproximadas as reclassificações do banco. Exemplo: em 23/10/2026 o banco moveu um favorecido de TED
  para crédito em conta, e as duas linhas ficaram ±R$ 3.645,00. Também ficam aproximados os dias em que o ajuste da
  Intersul não foi só os 5% (08/2026).
- Se a remessa mudar a forma de agrupar lotes, ou se a Intersul deixar de ter o débito à parte, a regra precisa ser
  revista. Ela está em `extrato-conciliacao.utils.ts`, com specs dos casos reais acima.

## Adendo (2026-12-14): conta CETT e fluxo antigo

A conta CETT usa a mesma regra (pagador 2) e já conciliava as saídas e devoluções de 09/2026 em diante. O que não
fechava era o **fluxo antigo** (até 02/2025, sobretudo 2024), nas duas contas. Nesse fluxo o `detalhe_a` não tem
`ordem_pagamento_agrupado_historico`, e a ocorrência do retorno fica só em `detalhe_a.ocorrenciasCnab`.

**Decisão.**

- Sem histórico, o status e o motivo vêm de `ocorrenciasCnab` (`situacaoLegada`): `00` é pago, `BD` é em aberto e
  qualquer outra (`02`, `AL`, `AE`, `AM`) é não pago, com a ocorrência como motivo. Assim `02` é devolvido e as demais
  são rejeitadas.
- Para candidato a devolução, no fluxo antigo vale só `02`. Exemplo: em 05/11/2024 a CETT tem 50 `EST PG FOR` e 50
  pagamentos com `02`.
- Quando mais de uma combinação de blocos fecha exato, a preferida é a que não supõe débito de pagamento rejeitado.
  Exemplo: em 06/12/2024 a linha de R$ 1.030,00 da CETT é o crédito em conta da NSA 547, e não um dos arquivos
  542–546, todo `AL`. O bruto com rejeitados continua valendo quando é a única explicação: no fluxo antigo da
  bilhetagem há arquivos todo `AL`/`AE`/`AM` que o banco debitou (21/01/2025, NSA 604, crédito em conta de R$ 741,86).

**Cobertura da CETT** (dump de 23/11/2026, 144 lançamentos, de 10/2024 a 11/2026, p50 de 164 ms):

- saídas: 45 de 45 exatas. Antes do adendo eram 43, com 1 aproximada (05/11/2024: NSA 461 TED sem os 13 `AL` +
  NSA 462) e 1 sem correspondência (22/11/2024: NSA 470 sem os 8 `AL`);
- devoluções: 18 conciliadas e 80 ambíguas. As ambíguas são os 75 `EST PG FOR` de R$ 1.030,00 de 2024 (antes, sem
  correspondência), 3 de 05/2025 e 2 de 11/2026, sempre de mesmo valor no dia. Resta 1 sem correspondência:
  29/09/2026, R$ 60,60. Os 3 candidatos são da NSA 1222, que está com status 1 porque o retorno não foi processado, e
  isso é falta de dado, não de regra;
- de 03/2025 em diante nada mudou na CETT. Na bilhetagem, com a leitura de `ocorrenciasCnab` e antes do desempate, o
  fluxo novo também não mudou: 0 de 1.239 lançamentos. Falta medir de novo com o desempate.
