# ADR 0026: Transferência da conta Arrecadação para Bilhetagem e Rotativo

Data: 2026-12-17
Status: aceito ([app-cct#716](https://github.com/RJ-SMTR/app-cct/issues/716)); depende da ADR 0025

## Contexto

O dinheiro das passagens passa a entrar numa conta nova, a **Arrecadação**. A cada ciclo de pagamento ela precisa
abastecer as contas que pagam: a **Bilhetagem** (consórcios e modais) e a **Rotativo** (guardadores). A CETT fica de fora.
Até aqui esse dinheiro era movido fora do sistema.

O valor de cada conta já existe no sistema. Para a Bilhetagem, é o "valor necessário" do "Próximo pagamento", que já
desconta os retidos da ADR 0025. Para o Rotativo, é a soma das ordens de guardador do ciclo. A transferência é um crédito
em conta corrente da própria Caixa e vai no mesmo CNAB 240 das remessas, com o mesmo convênio e o mesmo contador de NSA.

## Decisão

**Módulo próprio dentro do `CnabModule`** (`src/cnab/transferencia-arrecadacao/`), com tabelas próprias. A transferência
não grava `header_arquivo`, `header_lote`, `detalhe_a` nem `detalhe_b`. Assim ela não aparece nos relatórios de
pagamento nem no casamento do retorno dos favorecidos. Do código existente, reusa só:

- os templates e conversores CNAB, para montar o arquivo em memória (`transferencia-cnab.utils.ts`);
- o contador de NSA (`getNextNSA`);
- o `Pagador`;
- o cálculo do "Próximo pagamento".

**A Arrecadação é um `Pagador` achado por `chave = 'arrecadacao'`.** A migration cria a linha com agência e conta zeradas.
Enquanto a conta for zerada, ou o CPF/CNPJ estiver vazio, preparar e aprovar respondem 422. O CPF/CNPJ vai no header do arquivo CNAB. A conta real entra depois, por update, sem deploy.

**Duas etapas, preparar e aprovar.**

| Etapa | Quem | O que faz |
| --- | --- | --- |
| Preparar | job (segunda e quinta, 19:00 BRT, setting `transferencia_arrecadacao_cronjob`) ou botão na tela | calcula e grava os valores em `aguardandoAprovacao`; um preparo novo cancela o que esperava |
| Aprovar | só Admin Master ou Admin Master TI, mesmo que a tela seja liberada a outro perfil | recalcula; se mudou, cancela e pede novo preparo (409 com as diferenças); senão pega o NSA, monta o arquivo e envia |

O job só prepara. Nenhuma transferência vai ao banco sem uma aprovação na tela. O job pode ser desligado pela setting
`transferencia_arrecadacao_job_habilitado`.

**Estados.** Preparo e transferência: `aguardandoAprovacao` → `cancelado`, ou `aguardandoAprovacao` → `enviando` →
`enviado` | `erroEnvio`. O retorno leva `enviado` a `efetivado` ou `rejeitado`. `enviando` é gravado, com o NSA e o
número do documento, antes do upload. Se o processo cair durante o upload, o caso fica visível e conta como já
transferido. Assim uma segunda aprovação não paga em dobro.

**Valor a transferir = necessário − já transferido + pendência.** Tudo é feito em centavos inteiros, do cálculo até o
arquivo.

- O Rotativo soma as ordens de guardador com 5 casas e arredonda, metade para cima, por guardador e por dia.
- Se o necessário de um ciclo sobe depois de uma transferência, o próximo preparo transfere só o complemento.
- Se sobe o de um ciclo já pago, a diferença entra como pendência no ciclo seguinte. Valem os 8 ciclos anteriores, a
  partir do primeiro ciclo com transferência.
- Cada parcela grava o ciclo de origem (`transferencia_arrecadacao_parcela`), para que a mesma diferença não entre duas vezes.
- Se o valor desce, o excedente só é mostrado; o sistema não devolve dinheiro.

**Concorrência.**

- Um índice parcial permite só um preparo `aguardandoAprovacao` por ciclo.
- `pg_advisory_xact_lock` por ciclo protege o preparo.
- `SELECT … FOR UPDATE` no preparo protege a aprovação.
- `pg_advisory_xact_lock('cnab-nsa')` envolve o `getNextNSA`.
- Os locks são de transação, porque o `DistributedLockService` pode adquirir e liberar em conexões diferentes do pool.

**Envio que falha alto.** `SftpService.enviarRemessaOuFalhar` lança erro quando a conexão ou o upload principal falham.
Ele não sobrescreve um arquivo de mesmo nome. Uma falha só no backup vira aviso. O `submitCnabRemessa` dos favorecidos não
muda.

**Retorno.** `RetornoService.processarRetorno` pergunta ao `TransferenciaRetornoService`, antes do casamento por CPF/CNPJ,
se a linha é de transferência. Se for, trata e pula a linha.

- **A linha é de transferência** quando a conta do lote é a Arrecadação, ou quando a conta de destino do `DetalheA` é a
  da Bilhetagem ou a do Rotativo. A Caixa devolve rejeições também em lotes de outra conta, por isso o destino entra no teste.
- **Chave.** A transferência é achada pelo número do documento, de uma sequência própria
  (`transferencia_arrecadacao_numero_documento_seq`). O NSA não é usado: não verificamos se a Caixa o devolve no retorno.
- **Resultado.** A ocorrência `00` ou `BD`, no lote e na linha, marca `efetivado`; qualquer outra, `rejeitado`.
- **Fora de `enviado`.** O retorno também casa transferências em `enviando` ou `erroEnvio`, com aviso no log, porque o
  arquivo pode ter chegado ao banco mesmo com falha no upload.

**Tela.** Pagamentos > Transferência Arrecadação (`pagamentos-transferencia-arrecadacao`). Por padrão é só do Admin
Master TI e pode ser liberada em Permissão de Usuários. Endpoints em `/v1/pagamentos/transferencia-arrecadacao`:

- `GET ?data=`: valores do ciclo e o preparo atual;
- `GET /historico`;
- `GET /detalhamento?data=`: o que soma o "necessário" de cada conta, em centavos. Para a Bilhetagem, cada consórcio
  e modal com os descontos aplicados; para o Rotativo, cada dia com a quantidade de guardadores;
- `POST /preparos`;
- `POST /preparos/:id/limpar`: o botão "Limpar preparo". Cancela um preparo em `aguardandoAprovacao` e grava no motivo
  quem limpou. Um preparo em outra situação responde 409;
- `POST /preparos/:id/aprovar`: o botão "Gerar remessa".

## Alternativas descartadas

- **Gravar a transferência como uma remessa comum** (`header_arquivo`/`detalhe_a`). Entraria nos relatórios de pagamento
  e no casamento por CPF/CNPJ do retorno. O casamento por sufixo de CPF/CNPJ (`detalhe-a.repository.ts`) poderia ligar a
  linha a um favorecido.
- **Enviar direto pelo job.** Dinheiro sairia sem ninguém conferir o valor.
- **Identificar a Arrecadação pelo número da conta.** O número ainda é placeholder e vai mudar.
- **Reusar `getNextNumeroDocumento`.** O contador é global e o filtro usa OR em vez de AND.
- **Pendência de todos os ciclos desde o início.** Cada ciclo custa um cálculo inteiro do "Próximo pagamento", e o custo
  cresceria para sempre. No dump de produção, o maior atraso de ordem foi de 7 dias.
- **Usar o `DistributedLockService`.** O acquire e o release podem cair em conexões diferentes.

## Implantação

API (`api-cct`) e tela (`app-cct`) vão para produção juntas. Esta mudança depende da ADR 0025 já implantada.

1. Rodar a migration `1797000000000-CreateTransferenciaArrecadacao`. Ela corrige a sequência de `pagador.id` antes de
   inserir a Arrecadação, porque em produção a sequência estava atrás do maior id.
2. Confirmar com a Caixa que a conta Arrecadação usa o mesmo convênio (`444773`) e pode debitar para Bilhetagem e Rotativo
   por crédito em conta corrente. Nenhum template foi alterado.
3. Gravar agência, conta e dígito reais da Arrecadação no `pagador` de `chave = 'arrecadacao'`. Até isso, preparar e
   aprovar respondem 422 e o job só registra aviso.
4. Conferir o horário do job (`transferencia_arrecadacao_cronjob`, padrão `0 22 * * 1,4`) e se ele deve ficar ligado.
5. Fazer a primeira transferência com o ambiente de remessa em teste (`remessaModoTeste`), se a Caixa aceitar.

## Consequências

- **Um NSA por transferência aprovada.** Ele sai do mesmo contador das remessas de favorecidos. Essas remessas não usam o
  lock `cnab-nsa`; o `getNextNSA` continua não atômico entre os dois fluxos.
- **`BD` conta como efetivado.** Para a Caixa, `BD` significa agendado. Se uma transferência for rejeitada depois do `BD`,
  hoje ela fica como `efetivado`.
- **Rotativo depende da sincronização de guardadores.** O valor lê `ordem_pagamento_guardador` como ela está; se a
  sincronização dos guardadores parar, o Rotativo sai menor.
- **O excedente não volta.** Quando o necessário de um ciclo cai depois de transferido, a diferença fica na conta de destino.
- **Ciclos anteriores à implantação não geram pendência.** Antes do primeiro ciclo com transferência não há nada gravado.
