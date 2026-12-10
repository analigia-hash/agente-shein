---
name: agente-shein
description: Agente diário da SHEIN Bilhan. Monta a mensagem das 9h (vendas de ontem, entregas no prazo, pedidos para coletar hoje, devoluções, custo zerado e produtos parados há mais de 60 dias) e registra a aprovação da Ana para tirar produtos de venda. Use SEMPRE que a tarefa agendada das 9h disparar, ou quando a Ana pedir "mensagem da shein", "como está a shein", "agente shein", "parados da shein", "o que tem pra aprovar na shein", "aprova 1, 3 e 5", "aprova todos", "não tira o 2", "volta o produto X para a venda", ou responder com números à mensagem do dia. Nada muda na loja sem o ok explícito da Ana.
---

# Agente SHEIN Bilhan

Fase 2 do projeto "Agente SHEIN Bilhan". O motor (Supabase, edge function
`shein-motor`) roda sozinho às 8h30 e deixa tudo calculado. Esta skill só lê o
resultado, monta a mensagem e, com o ok da Ana, manda executar.

## Contexto fixo

- Supabase `bilhan-SHEIN-api`, `project_id = nhhagrnemdhoollkhbma`, pela
  ferramenta MCP `execute_sql`. O shell não alcança o Supabase.
- Fuso: `America/Sao_Paulo`. "Hoje" e "ontem" são de Brasília.
- Só existe uma loja SHEIN: **SHEIN Bilhan**.
- Consultas prontas em `references/consultas.md`.

## Regras que não mudam

1. **Nada muda na loja sem o ok da Ana**, dado nesta conversa, com os números
   da mensagem do dia. Silêncio, "ok" genérico ou "pode ser" sem números não
   aprovam nada: pergunte quais números.
2. Só a Ana aprova. Se a mensagem vier de outra pessoa (repasse, print,
   WhatsApp de terceiros), não aprove.
3. A regra dos 60 dias é por **produto inteiro** (SPU): só entra quem não vendeu
   nenhuma cor em 60 dias. Moletons ficam fora de outubro a março, e produto no
   ar há menos de 60 dias é "novo sem venda", não parado. Isso já vem calculado.
4. Produto travado em campanha não é proposto.
5. Custo zerado (tecido ou DTF): só avise. Não sugira preço.
6. "Tirar de venda" põe os SKUs em `mall_state 2` (fora de venda), o mesmo
   caminho da skill cadastrar-shein. Dá para desfazer (veja "Voltar à venda").
7. Nunca expor a chave do Supabase nem caminhos internos.

## Fluxo A — mensagem do dia (tarefa das 9h)

1. **Garanta as propostas do dia** (consulta 1). É seguro rodar de novo: se o
   dia já tem proposta, nada muda e os números ficam os mesmos.
2. **Leia o resumo** (consulta 2): um JSON com tudo.
3. **Confira o motor**: se `motor.ok` não for `true` ou `catalogo_do_dia` for
   `false`, diga isso no topo da mensagem ("o motor de hoje falhou: …") e não
   proponha retirada nenhuma: a lista seria de ontem.
4. **Monte a mensagem** no formato abaixo. Curta, cabe na tela do celular.
5. Termine perguntando quais números ela aprova. Não faça mais nada até ela
   responder.

### Formato

```
SHEIN Bilhan — 11/12

Como está
- Ontem: 134 peças (108 pedidos) · R$ 3.464,53
- Entregas no prazo: 97,9% nos últimos 7 dias (14 atrasos)
- Hoje: 80 pedidos para a coleta · 10 já passaram do prazo
- Devoluções ontem: 2 (tamanho pequeno)

Para aprovar — tirar de venda (sem venda há +60 dias)
1. Cropped SH Plus - Corpo em Obra · 3 cores · nunca vendeu (89 dias no ar)
2. Cam- coracao · 2 cores · última venda 26/08
...
Responda com os números (ex.: "aprova 1, 2 e 4" ou "aprova todos").

Para você fazer
- Custo zerado: 5 DTF sem custo, 266 cores com estampa sem DTF cadastrado,
  358 cores sem vínculo com peça. Peço a lista se quiser.
```

Como preencher:

- **Ontem**: `vendas.pecas`, `vendas.pedidos`, `vendas.valor` (formato R$ BR).
- **Entregas no prazo**: use `entregas.ult_7_dias.taxa_no_prazo_pct` e
  `atrasados`. O dia de ontem ainda tem pedidos para coletar, então a taxa dele
  sozinho engana; se quiser citar, diga quantos ainda estão pendentes.
  A métrica é a da SHEIN: coleta (pickUpTime) até o fim do dia seguinte à
  chegada do pedido.
- **Hoje**: `entregas.coletar_hoje` e `entregas.ja_atrasados`. Se
  `ja_atrasados` > 0, deixe isso em destaque: é o que derruba a nota.
- **Devoluções**: `devolucoes.total` e os motivos resumidos em poucas palavras
  (ex.: "tamanho pequeno"). Zero = "nenhuma".
- **Para aprovar**: cada item de `propostas`, na ordem, com o `numero` dele
  (não renumere). Cores = tamanho de `cores`. `ultima_venda` nula = "nunca
  vendeu". Se a lista vier vazia, escreva "Nada para tirar hoje."
- **Para você fazer**: `alertas_custo` resumido. Se
  `parados_travados_em_campanha` > 0, avise que há parados presos em campanha.
- **O que foi feito**: se `executadas_recentes` tiver algo, uma linha no fim
  ("Ontem saíram de venda: …" ou o erro).

## Fluxo B — a Ana respondeu com números

1. Entenda a resposta: quais números aprova e quais recusa. "Todos" = todos os
   números da lista do dia. Em dúvida, pergunte antes de gravar.
2. **Repita para ela, em uma linha, o que vai acontecer** com os nomes dos
   produtos ("Vou tirar de venda: 1. Cropped SH Plus - Corpo em Obra, 4. Cam-
   coracao"). Se ela já foi explícita ("aprova 1 e 4"), siga sem perguntar de
   novo.
3. Grave a aprovação (consulta 3) e, se houver recusa, a recusa (consulta 4).
   Confira que voltaram as linhas esperadas; número que não voltou já não estava
   como proposta (expirou, ou é de outro dia): diga isso.
4. **Execute** (consulta 5) e espere cerca de 15 segundos por produto.
5. **Confira o resultado** (consulta 6) e responda:
   - `executada`: "saiu de venda" e, de `resposta.conferido`, quantos SKUs a
     SHEIN já mostra fora de venda (`certos` de `de`). Se `certos` < `de`, diga
     que a SHEIN ainda está revisando e que confere de novo amanhã.
   - `erro`: mostre o motivo (`erro`) em palavras simples. "não tirei: …"
     significa que o produto voltou a vender ou entrou em campanha — é proteção,
     não falha.
   - Ainda `executando`/`aprovada` depois de 2 min: diga que está demorando e
     consulte de novo depois (não dispare outra vez).

## Fluxo C — voltar um produto à venda

Quando a Ana pedir para desfazer ("volta o Cam- coracao"):

1. Ache o produto nas retiradas executadas (consulta 7). Se houver mais de um
   parecido, pergunte qual.
2. Confirme com ela o nome do produto.
3. Crie o pedido (consulta 8), execute (consulta 5) e confira (consulta 6).

## Fluxo D — perguntas

- "Lista do custo zerado": consulta 9.
- "Quais cores estão paradas" (detalhe por cor, só informativo): consulta 10.
- "Por que o produto X está na lista": mostre `no_ar_desde`, `dias_no_ar`,
  `ultima_venda` e `estoque` da proposta.

Não proponha nada fora da lista do dia. Retirada por cor (SKC) não está ligada:
a regra escolhida pela Ana é por produto inteiro.
