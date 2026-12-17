# Descontos por consórcio - Especificação

**Issue:** [RJ-SMTR/app-cct#713](https://github.com/RJ-SMTR/app-cct/issues/713) · **Repositórios:** `api-cct` e `app-cct` · **Data:** 2026-12-17 · **Versão:** v2, refeita do zero (branches `feat/descontos-consorcios-api-v2` e `feat/descontos-consorcios-v2`)

## Problem Statement

Descontos de consórcio, como os judiciais e os 5% da Intersul, não têm cadastro que chegue ao pagamento. O desconto que existe no dashboard ("Próximo pagamento", tabela `desconto_grupo_pagamento`) só aceita percentual, não tem descritivo nem fim de vigência e muda apenas a previsão. Para pagar menos, alguém edita o "Valor BI" de cada pagamento à mão depois do preparo.

## Goals

- [ ] O pagamento de consórcio sai do preparo já com o desconto cadastrado, nas três entradas de preparo (manual, agendamento e cron), sem edição manual.
- [ ] "Próximo pagamento" e remessa usam o mesmo cadastro e chegam ao mesmo desconto, centavo a centavo, para as mesmas ordens.
- [ ] Todo desconto aplicado tem descritivo, autor e data rastreáveis, e cada pagamento guarda o bruto e os descontos que recebeu.

## Out of Scope

| Item | Motivo |
| --- | --- |
| Transferência da Conta Arrecadação para a Conta Bilhetagem | Issue app-cct#716; vai consumir este cadastro. Não existe código dela na `main`. |
| Gerar e enviar a remessa automaticamente | Issue app-cct#717; gerar e enviar continuam manuais (TD-9). |
| Consórcios JAÉ e Metrorio | Issues app-cct#714 e #715; entram na lista do cadastro quando existirem. |
| Desconto em modais (STPC, STPL, TEC) e gratuidade | A issue fala só de consórcios. |
| Migrar os registros de `desconto_grupo_pagamento` | Foram criados com o aviso de que não alteram a remessa; migrar reduziria pagamentos sem aprovação. A tabela fica só para consulta. |
| Desconto de pagamento indevido de guardadores | Fluxo próprio, já existente. |
| Reenvio de pagamento de consórcio rejeitado | Não existe hoje: o reenvio de pendentes só atende modais e guardadores (`pagamento-pendente.service.ts`). O desconto entra só pelo preparo de consórcios. |
| Novas colunas de desconto nos relatórios | Não pedido; os relatórios continuam lendo o valor lançado. |
| Outras regras da conciliação do extrato (ADR 0024) | Só muda a parte da Intersul (DESC-47); o resto continua como está. |

---

## Assumptions & Open Questions

| Assumption / decision | Chosen default | Rationale | Confirmed? |
| --- | --- | --- | --- |
| Relação com o desconto atual do dashboard | O novo cadastro substitui `desconto_grupo_pagamento`; o dashboard só exibe | Decisão do usuário, 2026-12-17 | y |
| Efeito de cada desconto | "Retido" (não é pago) ou "Débito à parte" (sai do arquivo, mas o banco ainda debita da conta); "Débito à parte" só para a Intersul | Decisão do usuário, 2026-12-17. Cobre os 5% da Intersul sem dupla contagem no retorno | y |
| Desconto em R$ | Retirado uma vez por ciclo de pagamento, enquanto vigente; parcela única = vigência de um ciclo | Decisão do usuário, 2026-12-17 | y |
| Descontos do preparo maiores ou iguais ao bruto do preparo | Bloqueia só o preparo desse consórcio nesse ciclo; os outros consórcios seguem; o motivo é mostrado | Decisão do usuário, 2026-12-17 | y |
| "Valor BI" de pagamento com desconto | Não pode ser editado; para mudar, altera o desconto e refaz o preparo | Decisão do usuário, 2026-12-17. Consequência: o "Valor BI" da Intersul deixa de ser editável quando os 5% estão cadastrados | y |
| Consórcios do cadastro | VLT, Intersul, Transcarioca, Internorte, MobiRio, Santa Cruz, TUSE, GTU. `MOBI-Rio BUM` usa o desconto de MobiRio | Mesma lista e agrupamento do dashboard (`CONSORCIOS_BILHETAGEM`, `sqlNormalizarGrupo`) | y - aprovado pelo usuário, 2026-12-17 |
| Acesso | Admin Master TI por padrão; liberável em "Permissão de Usuários" pela chave `pagamentos-descontos` | Mesmo padrão de Pagamentos > Configurações | y - aprovado pelo usuário, 2026-12-17 |
| Ciclo de uma ordem | Ciclo de pagamento da `dataOrdem`: ordens de sexta a segunda são pagas na terça e as de terça a quinta, na sexta. O primeiro dia do ciclo é a sexta ou a terça | Regra de `periodoDoPagamento`; o dashboard já usa `dataOrdem`. Preparo e dashboard precisam da mesma identidade | y - aprovado pelo usuário, 2026-12-17 |
| Vigência | Início obrigatório e fim opcional (datas). O desconto vale num ciclo se início ≤ primeiro dia do ciclo e (fim vazio ou fim ≥ primeiro dia do ciclo) | Mesma regra do desconto atual do dashboard | y - aprovado pelo usuário, 2026-12-17 |
| Vários descontos no mesmo consórcio | Permitidos; cada percentual incide sobre o bruto e os descontos se somam; o resultado não depende da ordem | Judicial e 5% da Intersul coexistem | y - aprovado pelo usuário, 2026-12-17 |
| Arredondamento | Cada desconto percentual é calculado sobre o bruto total do consórcio no preparo e arredondado para centavos (meio para cima); depois é rateado entre os pagamentos por DESC-18 | Dashboard e preparo calculam sobre o mesmo total e chegam ao mesmo centavo (Goal 2) | n - padrão razoável |
| Precisão dos valores | Percentual > 0 e < 100, até 2 casas decimais; valor em R$ > 0, até 2 casas | Casos reais (5%, judicial em R$) não pedem mais casas | n - padrão razoável |
| Descritivo | Obrigatório, 1 a 200 caracteres após remover espaços das pontas | Igual ao limite de `nomeConsorcio` | n - padrão razoável |
| Ciclo enviado ao banco | Um ciclo está enviado para o consórcio quando algum pagamento do consórcio nesse ciclo tem remessa enviada ao banco | Depois do envio, mudar o desconto não muda o que foi pago | y - aprovado pelo usuário, 2026-12-17 |
| Alterar ou encerrar | Cria uma nova versão; a anterior fica guardada no histórico. Nada é apagado | Rastreabilidade de quem mudou o quê | y - aprovado pelo usuário, 2026-12-17 |
| Pagamento já preparado quando o desconto muda | Mantém o valor; a mudança só vale depois de desfazer o preparo e preparar de novo | O preparo é o ponto em que o líquido é fixado | y - aprovado pelo usuário, 2026-12-17 |
| Pagamento descartado no preparo (cadastro incompleto) | A parte do desconto dele não conta como retirada; o preparo seguinte do ciclo retira o restante | Evita perder desconto em R$ (defeito 2 da v1) | y - aprovado pelo usuário, 2026-12-17 |
| Bloqueio: unidade parada | O pagamento agrupado inteiro do consórcio (OPA); uma ordem atrasada de outro ciclo no mesmo pagamento espera junto | Decisão do usuário, 2026-12-17 (Design). O agrupamento vem da procedure `P_AGRUPAR_ORDENS`, não versionada no repositório; desagrupar ordens seria arriscado | y |
| Bloqueio por desconto ≥ bruto: base de comparação | O que ainda falta retirar no ciclo (percentuais sobre o bruto deste preparo + R$ ainda não retirado) contra o bruto deste preparo, por consórcio e ciclo; o Dashboard usa a mesma regra | Decisão do usuário, 2026-12-17. Retido e Débito à parte entram na soma porque o arquivo não pode sair com valor zero ou negativo; com o R$ já retirado, ordem atrasada só leva percentual e não bloqueia | y |
| Valor efetivado da Intersul no retorno | Bruto menos os descontos "Retido" | O "Débito à parte" sai da conta pelo banco; o "Retido" não sai. Sem desconto gravado, vale a regra atual | n - padrão razoável |
| Conciliação do extrato da Intersul | Usa o débito à parte gravado no pagamento; sem desconto gravado, mantém 5% do valor lançado | Hoje estima 5% do valor lançado (`extrato-conciliacao.utils.ts:100-103`); com um retido na Intersul o valor lançado deixa de ser o bruto e o casamento erra | n - padrão razoável |
| Implantação | API e front sobem juntos; os 5% da Intersul são cadastrados como "Débito à parte" antes do primeiro preparo | Com DESC-26, um retido judicial sem os 5% cadastrados trava o "Valor BI" e a Intersul recebe a mais | n - padrão razoável |

**Open questions:** none - tudo está resolvido ou registrado acima. Spec aprovada pelo usuário em 2026-12-17.

---

## User Stories

### P1: Cadastrar descontos ⭐ MVP

**User Story**: Como financeiro, quero cadastrar por consórcio um desconto em percentual ou em R$, com descritivo e vigência, para que o pagamento saia com o desconto sem edição manual.

**Why P1**: Sem o cadastro nada mais funciona.

**Acceptance Criteria**:

1. WHERE o usuário tem acesso à tela `pagamentos-descontos` the system SHALL mostrar o item "Descontos" no menu Pagamentos, com a rota `pagamentos/descontos`. <!-- DESC-01 -->
2. IF um usuário sem acesso à tela `pagamentos-descontos` chama qualquer rota de `pagamentos/descontos` THEN the system SHALL responder 403. <!-- DESC-02 -->
3. WHEN um desconto válido é enviado THEN the system SHALL gravá-lo com consórcio, forma (percentual ou valor), valor, efeito, descritivo, início, fim, autor e data de criação, e responder 201 com o registro. <!-- DESC-03 -->
4. IF o consórcio não é um de VLT, Intersul, Transcarioca, Internorte, MobiRio, Santa Cruz, TUSE ou GTU THEN the system SHALL responder 400 e não gravar. <!-- DESC-04 -->
5. IF a forma é percentual e o valor é ≤ 0, ≥ 100 ou tem mais de 2 casas decimais THEN the system SHALL responder 400 e não gravar. <!-- DESC-05 -->
6. IF a forma é valor e o valor é ≤ 0 ou tem mais de 2 casas decimais THEN the system SHALL responder 400 e não gravar. <!-- DESC-06 -->
7. IF o descritivo, sem os espaços das pontas, está vazio ou tem mais de 200 caracteres THEN the system SHALL responder 400 e não gravar. <!-- DESC-07 -->
8. IF o fim é anterior ao início THEN the system SHALL responder 400 e não gravar. <!-- DESC-08 -->
9. IF o efeito é "Débito à parte" e o consórcio não é Intersul THEN the system SHALL responder 400 e não gravar. <!-- DESC-09 -->
10. IF a vigência cobre um ciclo já enviado ao banco para o consórcio THEN the system SHALL responder 409 e não gravar. <!-- DESC-10 -->
11. WHEN a tela Descontos é aberta THEN the system SHALL listar os descontos com consórcio, forma, valor, efeito, descritivo, vigência, autor e situação: "Programado" se o início é depois de hoje, "Encerrado" se o fim é antes de hoje, "Vigente" nos demais casos. <!-- DESC-11 -->
12. The system SHALL aplicar no formulário as mesmas regras de DESC-04 a DESC-09 antes de enviar, mostrando a mensagem no campo. <!-- DESC-12 -->

**Independent Test**: cadastrar 5% "Retido" para VLT e ver o registro na lista com autor e situação; tentar "Débito à parte" para VLT e receber 400.

---

### P1: Preparo com desconto ⭐ MVP

**User Story**: Como financeiro, quero que o preparo dos consórcios já saia com o valor líquido, para não editar o "Valor BI" à mão.

**Why P1**: É o efeito que a issue pede: o desconto chega ao pagamento.

**Acceptance Criteria**:

1. The system SHALL aplicar os descontos nas três entradas de preparo de consórcios: `POST pagamentos/consorcios/preparar`, agendamento tipo `consorcios` e `remessaConsorciosExec`. <!-- DESC-13 -->
2. The system SHALL considerar um desconto num ciclo quando início ≤ primeiro dia do ciclo da `dataOrdem` e (fim vazio ou fim ≥ esse primeiro dia). <!-- DESC-14 -->
3. WHEN o consórcio tem bruto de R$ 100.000,00 no preparo e um desconto vigente de 5% THEN the system SHALL gravar o pagamento com valor lançado de R$ 95.000,00. <!-- DESC-15 -->
4. WHEN o consórcio tem bruto de R$ 100.000,00, um desconto de 5% e outro de R$ 1.000,00 THEN the system SHALL gravar R$ 94.000,00, qualquer que seja a ordem de cadastro. <!-- DESC-16 -->
5. The system SHALL retirar exatamente o valor de cada desconto em R$ uma vez por ciclo e consórcio, somando todos os preparos do ciclo; um preparo seguinte do mesmo ciclo retira só o que ainda falta. <!-- DESC-17 -->
6. WHEN o consórcio tem mais de um pagamento no preparo THEN the system SHALL ratear cada desconto pelos brutos, arredondando cada parte para baixo em centavos e somando a diferença ao pagamento de maior bruto (desconto de R$ 0,99 sobre brutos 25, 50 e 25 dá 0,24, 0,51 e 0,24). <!-- DESC-18 -->
7. IF os descontos ainda a retirar do consórcio no ciclo (Retido e Débito à parte: percentuais sobre o bruto deste preparo mais o valor em R$ ainda não retirado) são maiores ou iguais ao bruto deste preparo desse consórcio e ciclo THEN the system SHALL não preparar os pagamentos agrupados desse consórcio que contêm ordens desse ciclo (ficam para o próximo preparo, como um pagamento descartado), preparar os demais consórcios e registrar o motivo "Descontos maiores ou iguais ao valor do ciclo". <!-- DESC-19 -->
8. WHEN um consórcio é bloqueado por DESC-19 THEN the system SHALL informar o consórcio, o ciclo e o motivo na resposta do preparo manual e na execução do agendamento. <!-- DESC-20 -->
9. WHEN um pagamento é preparado com desconto THEN the system SHALL guardar o bruto e, para cada desconto, a versão aplicada, o efeito e o valor retirado. <!-- DESC-21 -->
10. WHILE nenhum desconto está vigente para o consórcio no ciclo the system SHALL gravar o mesmo valor de hoje (soma das ordens). <!-- DESC-22 -->
11. IF a leitura do cadastro de descontos falha THEN the system SHALL parar o preparo dos consórcios com erro e não preparar nenhum pagamento pelo bruto. <!-- DESC-23 -->
12. IF um pagamento é descartado no preparo THEN the system SHALL não contar a parte do desconto dele como retirada. <!-- DESC-24 -->
13. WHEN o preparo é desfeito e feito de novo para as mesmas ordens THEN the system SHALL gravar o mesmo líquido, sem retirar o valor em R$ duas vezes. <!-- DESC-25 -->
14. IF alguém tenta editar o "Valor BI" de um pagamento que recebeu desconto THEN the system SHALL responder 409 com a mensagem "Pagamento com desconto: altere o desconto e refaça o preparo" e não gravar. <!-- DESC-26 -->
15. WHILE o pagamento não recebeu desconto the system SHALL manter a edição do "Valor BI" como hoje, com senha e auditoria. <!-- DESC-27 -->

**Independent Test**: com 5% vigente para VLT, preparar o ciclo e ver o pagamento com 95% do bruto, o bruto guardado e o desconto registrado; editar o "Valor BI" e receber 409.

---

### P1: Intersul com débito à parte ⭐ MVP

**User Story**: Como financeiro, quero cadastrar os 5% da Intersul como débito à parte, para parar a edição manual de 95% sem errar o valor efetivado.

**Why P1**: Hoje é a única edição manual recorrente; sem isso o desconto judicial da Intersul conta em dobro.

**Acceptance Criteria**:

1. WHEN a Intersul tem bruto de R$ 100.000,00 e um desconto de 5% "Débito à parte" THEN the system SHALL gravar o pagamento com valor lançado de R$ 95.000,00. <!-- DESC-28 -->
2. WHEN o retorno efetiva um pagamento da Intersul que recebeu desconto THEN the system SHALL registrar como valor efetivado o bruto menos os descontos "Retido" (bruto R$ 100.000,00, 5% débito à parte e R$ 1.000,00 retido: arquivo R$ 94.000,00, efetivado R$ 99.000,00). <!-- DESC-29 -->
3. WHILE o pagamento da Intersul não recebeu desconto the system SHALL manter a regra atual do retorno (valor cheio ou valor lançado ÷ 0,95). <!-- DESC-30 -->
4. WHEN a conciliação do extrato separa a parte da Intersul de um pagamento que recebeu desconto "Débito à parte" THEN the system SHALL usar o valor de débito à parte gravado no pagamento, e não 5% do valor lançado. <!-- DESC-47 -->

**Independent Test**: preparar a Intersul com 5% débito à parte e R$ 1.000 retido, processar um retorno efetivado e ver R$ 99.000,00.

---

### P1: Dashboard com o mesmo cadastro ⭐ MVP

**User Story**: Como financeiro, quero ver no "Próximo pagamento" o mesmo desconto que vai sair na remessa, para saber quanto a conta precisa ter.

**Why P1**: O desconto atual do dashboard é substituído; sem isto a previsão diverge da remessa.

**Acceptance Criteria**:

1. WHEN o "Próximo pagamento" é calculado THEN the system SHALL mostrar por consórcio o bruto, o total retido, o total de débito à parte e o líquido, com o mesmo cálculo do preparo. <!-- DESC-31 -->
2. The system SHALL calcular o valor necessário na conta como bruto menos retidos, porque o débito à parte também sai da conta. <!-- DESC-32 -->
3. WHILE o consórcio já tem pagamento preparado no ciclo the system SHALL mostrar os descontos gravados nesse pagamento, sem recalcular. <!-- DESC-33 -->
4. WHEN, pela mesma regra de DESC-19 aplicada às ordens ainda não preparadas do ciclo, os descontos de um consórcio seriam maiores ou iguais ao bruto dessas ordens THEN the system SHALL mostrar o consórcio como "Fora da remessa: descontos maiores ou iguais ao valor do ciclo". <!-- DESC-34 -->
5. The system SHALL remover a edição de desconto do dashboard: `PUT dashboard/pagamentos/proximo-pagamento/desconto` responde 404 e a tela não oferece edição. <!-- DESC-35 -->
6. The system SHALL mostrar modais e gratuidade sem desconto. <!-- DESC-36 -->

**Independent Test**: com 5% vigente para VLT, abrir o "Próximo pagamento" e ver o mesmo líquido que o preparo grava.

---

### P2: Alterar, encerrar e consultar o histórico

**User Story**: Como financeiro, quero alterar ou encerrar um desconto sem perder o histórico, para saber quem mudou o quê.

**Why P2**: O MVP funciona cadastrando um desconto novo com fim; a alteração com histórico é conveniência e rastreabilidade.

**Acceptance Criteria**:

1. WHEN um desconto é alterado a partir de uma data THEN the system SHALL encerrar a versão anterior no dia anterior a essa data e gravar a nova versão com autor e data, mantendo a anterior no histórico. <!-- DESC-37 -->
2. WHEN um desconto é encerrado com uma data de fim THEN the system SHALL gravar uma nova versão com esse fim, autor e data. <!-- DESC-38 -->
3. IF a alteração ou o encerramento mudaria um ciclo já enviado ao banco THEN the system SHALL responder 409 e não gravar. <!-- DESC-39 -->
4. WHEN o histórico de um desconto é aberto THEN the system SHALL listar as versões da mais nova para a mais antiga, com valores, vigência, autor e data. <!-- DESC-40 -->
5. WHILE um pagamento está preparado the system SHALL manter o valor dele quando o desconto é alterado ou encerrado. <!-- DESC-41 -->

**Independent Test**: alterar 5% para 6% a partir do próximo ciclo e ver as duas versões no histórico; tentar alterar um ciclo enviado e receber 409.

---

### P2: Desconto na tela de preparados

**User Story**: Como financeiro, quero ver nos preparados de consórcios o bruto, o desconto e o líquido de cada pagamento, para conferir antes de gerar a remessa.

**Why P2**: O valor certo já sai do preparo (P1); a tela ajuda a conferir.

**Acceptance Criteria**:

1. WHEN a tela de preparados de consórcios é aberta THEN the system SHALL mostrar por pagamento o bruto, o desconto total, o líquido e os descritivos dos descontos. <!-- DESC-42 -->
2. WHILE o pagamento recebeu desconto the system SHALL não oferecer a edição do "Valor BI" e SHALL mostrar o motivo "Pagamento com desconto". <!-- DESC-43 -->

**Independent Test**: abrir os preparados com um pagamento descontado e ver bruto, desconto e líquido, sem o botão de editar.

---

## Edge Cases

- WHEN o consórcio não tem ordens no ciclo THEN the system SHALL não gerar pagamento nem consumir o desconto em R$ do ciclo. <!-- DESC-44 -->
- WHEN uma ordem atrasada é preparada num ciclo cujo desconto em R$ já foi todo retirado THEN the system SHALL aplicar só os percentuais e não bloquear o consórcio. <!-- DESC-45 -->
- WHEN `MOBI-Rio BUM` é preparado THEN the system SHALL aplicar os descontos cadastrados para MobiRio. <!-- DESC-46 -->

### Dimensões implícitas

| Dimensão | Tratamento |
| --- | --- |
| Validação e limites | DESC-04 a DESC-09, DESC-12 |
| Falha e falha parcial | DESC-19, DESC-20, DESC-23, DESC-24 |
| Idempotência e repetição | DESC-17, DESC-25; retorno repetido já não soma de novo (regra atual de `aplicarAcrescimoIntersul`) |
| Acesso | DESC-01, DESC-02; edição de "Valor BI" bloqueada por DESC-26 |
| Concorrência e ordem | Gravação concorrente: N/A because cada desconto é uma linha própria e alterar cria versão nova, sem atualizar linha existente. Preparo concorrente do mesmo consórcio: N/A because o fluxo atual já o serializa e esta feature não o muda |
| Ciclo de vida dos dados | Nada é apagado; versões no histórico (DESC-37, DESC-38); `desconto_grupo_pagamento` fica só para consulta |
| Observabilidade | DESC-20 (motivo do bloqueio); auditoria de requisições existente cobre criar, alterar e encerrar; DESC-21 guarda o que foi aplicado |
| Falha de dependência externa | DESC-23 (leitura do cadastro). BigQuery e banco: N/A because a feature não adiciona chamada externa nova |
| Integridade de estados | Programado, Vigente e Encerrado (DESC-11); ciclo enviado é imutável (DESC-10, DESC-39); preparado não muda (DESC-41) |

---

## Requirement Traceability

| Requirement ID | Story | Phase | Status |
| --- | --- | --- | --- |
| DESC-01 | P1: Cadastrar descontos | Specify | Pending |
| DESC-02 | P1: Cadastrar descontos | Specify | Pending |
| DESC-03 | P1: Cadastrar descontos | Specify | Pending |
| DESC-04 | P1: Cadastrar descontos | Specify | Pending |
| DESC-05 | P1: Cadastrar descontos | Specify | Pending |
| DESC-06 | P1: Cadastrar descontos | Specify | Pending |
| DESC-07 | P1: Cadastrar descontos | Specify | Pending |
| DESC-08 | P1: Cadastrar descontos | Specify | Pending |
| DESC-09 | P1: Cadastrar descontos | Specify | Pending |
| DESC-10 | P1: Cadastrar descontos | Specify | Pending |
| DESC-11 | P1: Cadastrar descontos | Specify | Pending |
| DESC-12 | P1: Cadastrar descontos | Specify | Pending |
| DESC-13 | P1: Preparo com desconto | Specify | Pending |
| DESC-14 | P1: Preparo com desconto | Specify | Pending |
| DESC-15 | P1: Preparo com desconto | Specify | Pending |
| DESC-16 | P1: Preparo com desconto | Specify | Pending |
| DESC-17 | P1: Preparo com desconto | Specify | Pending |
| DESC-18 | P1: Preparo com desconto | Specify | Pending |
| DESC-19 | P1: Preparo com desconto | Specify | Pending |
| DESC-20 | P1: Preparo com desconto | Specify | Pending |
| DESC-21 | P1: Preparo com desconto | Specify | Pending |
| DESC-22 | P1: Preparo com desconto | Specify | Pending |
| DESC-23 | P1: Preparo com desconto | Specify | Pending |
| DESC-24 | P1: Preparo com desconto | Specify | Pending |
| DESC-25 | P1: Preparo com desconto | Specify | Pending |
| DESC-26 | P1: Preparo com desconto | Specify | Pending |
| DESC-27 | P1: Preparo com desconto | Specify | Pending |
| DESC-28 | P1: Intersul com débito à parte | Specify | Pending |
| DESC-29 | P1: Intersul com débito à parte | Specify | Pending |
| DESC-30 | P1: Intersul com débito à parte | Specify | Pending |
| DESC-31 | P1: Dashboard com o mesmo cadastro | Specify | Pending |
| DESC-32 | P1: Dashboard com o mesmo cadastro | Specify | Pending |
| DESC-33 | P1: Dashboard com o mesmo cadastro | Specify | Pending |
| DESC-34 | P1: Dashboard com o mesmo cadastro | Specify | Pending |
| DESC-35 | P1: Dashboard com o mesmo cadastro | Specify | Pending |
| DESC-36 | P1: Dashboard com o mesmo cadastro | Specify | Pending |
| DESC-37 | P2: Alterar, encerrar e histórico | Specify | Pending |
| DESC-38 | P2: Alterar, encerrar e histórico | Specify | Pending |
| DESC-39 | P2: Alterar, encerrar e histórico | Specify | Pending |
| DESC-40 | P2: Alterar, encerrar e histórico | Specify | Pending |
| DESC-41 | P2: Alterar, encerrar e histórico | Specify | Pending |
| DESC-42 | P2: Desconto na tela de preparados | Specify | Pending |
| DESC-43 | P2: Desconto na tela de preparados | Specify | Pending |
| DESC-44 | Edge Cases | Specify | Pending |
| DESC-45 | Edge Cases | Specify | Pending |
| DESC-46 | Edge Cases | Specify | Pending |
| DESC-47 | P1: Intersul com débito à parte | Specify | Pending |

**Coverage:** 47 total, 0 mapped to tasks, 47 unmapped ⚠️ (Tasks ainda não feitas)

---

## Success Criteria

- [ ] No primeiro ciclo após a implantação, nenhum "Valor BI" de consórcio é editado à mão.
- [ ] Para o mesmo ciclo, o líquido do "Próximo pagamento" e o da remessa preparada são iguais, centavo a centavo, em todos os consórcios.
- [ ] O valor efetivado da Intersul no retorno é igual ao bruto menos os retidos.
