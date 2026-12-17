# Descontos por consórcio - Contexto

**Gathered:** 2026-12-17
**Spec:** `docs/specs/descontos-consorcios/spec.md`
**Status:** Ready for design

---

## Feature Boundary

Tela Pagamentos > Descontos para cadastrar, por consórcio da Conta Bilhetagem, descontos em percentual ou em R$, com descritivo, efeito e vigência. O preparo de consórcios (manual, agendamento e cron) aplica esses descontos, e o "Próximo pagamento" mostra o mesmo cálculo. Transferência da Conta Arrecadação (#716) e remessa automática (#717) ficam fora.

---

## Implementation Decisions

### Relação com o desconto do dashboard

- O novo cadastro substitui `desconto_grupo_pagamento`. O dashboard só exibe, sem editar.
- Os registros antigos não são migrados.

### Intersul

- Cada desconto tem efeito "Retido" ou "Débito à parte". O segundo só é aceito para a Intersul.
- Os 5% da Intersul passam a ser um desconto cadastrado, e a edição manual de 95% acaba.
- No retorno, o valor efetivado de um pagamento com desconto é o bruto menos os "Retido".

### Desconto em R$

- É retirado uma vez por ciclo de pagamento (terça e sexta), enquanto vigente.

### Desconto maior ou igual ao bruto

- Bloqueia só o preparo desse consórcio nesse ciclo. Os outros consórcios seguem.
- A comparação é com o bruto deste preparo: o que falta retirar no ciclo contra o bruto das ordens sendo preparadas.
- O motivo aparece na resposta do preparo manual, na execução do agendamento e no "Próximo pagamento".

### "Valor BI"

- Pagamento que recebeu desconto não aceita edição do "Valor BI". Para mudar o valor, é preciso alterar o desconto e refazer o preparo.

### Agent's Discretion

- Consórcios do cadastro, acesso, ciclo pela `dataOrdem`, regra de vigência, soma de vários descontos, ciclo enviado, versões no alterar e no encerrar, preparado que não muda e pagamento descartado. Propostos pelo agente e aprovados pelo usuário em 2026-12-17.

### Declined / Undiscussed Gray Areas → Assumptions

- Arredondamento, precisão dos valores, tamanho do descritivo e comparação do bloqueio com o bruto do preparo foram decididos pelo agente. Estão na spec como "n - padrão razoável".

---

## Specific References

- A v1 (branches `feat/descontos-consorcios-api` e `feat/descontos-consorcios`, de 16/12/2026) serviu só como evidência. Os defeitos 1 (sobra pequena tirava o consórcio inteiro) e 2 (desconto em R$ perdido quando um pagamento era descartado) viraram DESC-45 e DESC-24.

---

## Deferred Ideas

- Integrar o cadastro na transferência da Conta Arrecadação para a Conta Bilhetagem (#716).
- Remover de vez a tabela `desconto_grupo_pagamento`, depois de um período só de consulta.
