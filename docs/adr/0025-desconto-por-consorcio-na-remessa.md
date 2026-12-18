# ADR 0025: Desconto por consórcio aplicado no preparo da remessa

Data: 2026-12-16
Status: aceito ([app-cct#713](https://github.com/RJ-SMTR/app-cct/issues/713))

## Contexto

Descontos de consórcio, como os judiciais, não chegavam ao pagamento. O desconto do "Próximo pagamento"
(`desconto_grupo_pagamento`) só aceitava percentual, não tinha descritivo e mudava apenas a previsão. Para pagar menos,
alguém editava o "Valor BI" de cada pagamento depois do preparo.

A Intersul tem um caso próprio: o lote leva 95% do valor e o banco debita os outros 5% da mesma conta, como
`DEBITO AUTORIZADO` (ADR 0024). Esses 5% saem da remessa, mas não deixam de ser pagos.

## Decisão

**Dois efeitos.** Cada desconto do cadastro (Pagamentos > Descontos) tem um efeito:

| Efeito | Sai da remessa | Sai da conta | Quem aceita |
| --- | --- | --- | --- |
| `retido` | sim | não | qualquer consórcio da conta Bilhetagem |
| `debito_a_parte` | sim | sim, pelo débito separado do banco | só a Intersul |

Modais, gratuidade e guardadores não têm desconto por este cadastro.

**O desconto entra no preparo, antes de o pagamento ser gravado.** `PagamentoConsorcioService.prepararPagamentos`
calcula os valores e os entrega a `RemessaService.prepararRemessa`. O pagamento já nasce líquido. Exemplo: Intersul,
bruto de R$ 100.000,00, débito à parte de 5% e R$ 1.000,00 retidos:

| Campo | Conteúdo | Valor |
| --- | --- | --- |
| `ordem_pagamento_agrupado.valorTotal` | bruto | 100.000,00 |
| `detalhe_a.valorLancamento` | bruto menos todos os descontos; é o que vai no CNAB | 94.000,00 |
| `detalhe_a.valorRealEfetivado` | bruto menos os retidos; o retorno da Intersul o copia para `valorLancamento` ao efetivar | 99.000,00 |
| `desconto_consorcio_aplicado.valor` | quanto cada versão de desconto retirou de cada agrupamento no ciclo | 5.000,00 e 1.000,00 |

**Regras de cálculo** (`desconto-consorcio.utils.ts`, em centavos):

- Cada desconto incide sobre o bruto do consórcio no ciclo, e os descontos se somam. Com mais de um pagamento, o valor
  é rateado pelo bruto e a sobra de centavos fica no maior.
- O ciclo vem da `dataOrdem`. O desconto em R$ vale no máximo uma vez por ciclo: cada preparo retira só o que ainda falta
  dele, descontado o que os pagamentos do ciclo já retiraram. Se o valor for alterado, o ciclo retira o valor novo menos o
  que já foi retirado. Um pagamento descartado devolve o que tinha retirado.
- Se os descontos de um ciclo alcançam o bruto das ordens daquele ciclo no preparo, eles ficam limitados a esse bruto
  (primeiro os percentuais, depois os valores em R$). Essas ordens não recebem nada, os outros ciclos do pagamento são
  pagos e o que sobrar do desconto em R$ continua valendo no ciclo. O aviso vai para o log e para o pagamento na tela
  Pagamentos > Consórcios (2026-12-17).
- Se, com o limite, o pagamento ficaria zerado, o consórcio fica fora da remessa, as ordens são desagrupadas e o motivo
  vai para o log. Os demais consórcios seguem.
- Se o cadastro não puder ser lido, o preparo para antes de agrupar. Nada é preparado pelo bruto.

**O cadastro só recebe inserções.** Alterar ou encerrar cria uma versão nova do mesmo desconto, com autor e data. Um ciclo
já enviado ao banco não aceita mudança (409). O que já foi preparado só muda se o preparo for limpo e refeito.

**O "Próximo pagamento" usa o mesmo cálculo e não edita mais descontos.** Nas ordens já preparadas (histórico com
`statusRemessa` ≥ 1), usa o que foi aplicado no preparo; nas demais, o cadastro atual. O valor necessário na conta abate só
os retidos. Com parte do ciclo preparada, se os descontos alcançarem o resto, esse resto conta pelo bruto, para não faltar
saldo.

## Alternativas descartadas

- **Ajustar o valor depois do preparo.** Uma falha nesse passo deixaria o pagamento pronto pelo bruto.
- **Reduzir `ordem_pagamento_agrupado.valorTotal` no agrupamento.** Perderia o bruto, usado pelas telas e pelos relatórios.
- **Reaproveitar `desconto_grupo_pagamento`.** Descontos cadastrados só para a previsão passariam a reduzir pagamentos.

## Implantação

API (`api-cct`) e telas (`app-cct`) vão para produção juntas. Na ordem:

1. Rodar a migration `1792700000000-CreateDescontoConsorcio`.
2. Antes do primeiro preparo, cadastrar os 5% da Intersul como "Débito à parte".
3. Parar a edição manual do "Valor BI" da Intersul para 95%. Fazer os dois desconta em dobro.
4. Recadastrar os outros descontos que ainda valem. Os do dashboard antigo não são migrados nem lidos.

## Consequências

- A necessidade de saldo prevista para a Intersul sobe, porque o débito à parte também sai da conta.
- Ciclos anteriores à implantação aparecem no "Próximo pagamento" sem os descontos antigos.
- A tela Pagamentos > Consórcios não avisa quando um consórcio fica fora da remessa. O motivo está sempre no log, e o
  "Próximo pagamento" o mostra quando os descontos alcançam o bruto do ciclo exibido.
- O aviso de desconto limitado vem só na resposta do preparo; ao reabrir a tela, ele não aparece de novo.
- Editar o "Valor BI" da Intersul muda o arquivo, mas, ao efetivar, o retorno registra o bruto menos os retidos, e não o
  valor digitado. A regra do retorno é anterior a esta decisão.
- A conciliação do extrato (ADR 0024) estima a parte da Intersul sobre o valor efetivado. Com um desconto `retido` na
  Intersul, esse valor não é mais o bruto, e a saída pode aparecer como aproximada quando o `DEBITO AUTORIZADO` cai em
  outro dia. Não altera pagamento e ainda não foi testado com dados reais.
- Uma ordem que entra em um agrupamento já preparado não atualiza o `detalhe_a`, como antes. Limpar e preparar de novo
  recalcula tudo.
