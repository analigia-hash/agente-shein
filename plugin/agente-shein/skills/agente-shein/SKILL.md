---
name: agente-shein
description: Agente diário da SHEIN Bilhan. Monta a mensagem das 9h (vendas de ontem, entregas no prazo, pedidos para coletar hoje, devoluções, custo zerado, produtos parados há mais de 60 dias, recadastros com capa nova e sugestões de kit) e registra a aprovação da Ana para tirar de venda, recadastrar com capa nova e pôr o anúncio novo à venda. Use SEMPRE que a tarefa agendada das 9h disparar, ou quando a Ana pedir "mensagem da shein", "como está a shein", "agente shein", "parados da shein", "o que tem pra aprovar na shein", "aprova 1, 3 e 5", "aprova todos", "não tira o 2", "volta o produto X para a venda", "recadastra", "capa nova", "pode cadastrar", "põe à venda", ou responder com números à mensagem do dia. Nada muda na loja sem o ok explícito da Ana.
---

# Agente SHEIN Bilhan

Fases 2 e 3 do projeto "Agente SHEIN Bilhan". O motor (Supabase, edge function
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
8. Recadastro: o anúncio novo nasce **fora de venda**, com preço de cadastro um
   pouco acima e a Ana ativa a promoção no preço de venda. Preço nunca abaixo do
   mínimo (custo real + taxas SHEIN + R$ 8) — o banco já calcula e recusa.
9. Custo zerado (tecido ou DTF): o recadastro vem sem preço (`preco.ok = false`).
   Não sugira preço: diga o que falta cadastrar.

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

Para aprovar — recadastrar com capa nova (saíram de venda)
10. Cam- onca marrom · 2 cores · R$ 29,90 na promoção (cadastro R$ 35,90)
11. Cam-Surtos · sem preço: custo do DTF zerado
...

Pronto para pôr à venda
12. Cam- coracao (anúncio novo) · ativar promoção a R$ 29,90 depois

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
- **Recadastrar**: cada item de `recadastros`, com o `numero`. Preço de
  `preco.preco_venda` (promoção) e `preco.preco_cadastro`. Se
  `preco.custo_estimado` for `true`, escreva "(custo estimado)". Se
  `preco.ok` for `false`, escreva "sem preço:" e o motivo/`problemas` — ela
  pode aprovar mesmo assim só depois de corrigir o custo.
- **Pôr à venda**: cada item de `por_venda`, com o `numero` e o `preco_venda`
  da promoção.
- **Em andamento**: se `recadastros_em_andamento` tiver itens parados em
  `preparando` sem capa ou `rascunho` sem aprovação, uma linha lembrando.
- **Ideias de kit** (só sugestão, nada é feito na loja): até 3 itens de `kits`,
  "Kit: <parado> + <campeao> (o campeão vendeu N peças em 30 dias)". O
  cadastro do kit é com a skill cadastrar-shein, se ela quiser.
- **O que foi feito**: se `executadas_recentes` tiver algo, uma linha no fim
  ("Ontem saíram de venda: …", "Anúncio novo criado: …" ou o erro).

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
   Números de **recadastrar** não vão direto para a loja: a aprovação deixa o
   item em `preparando` e segue o Fluxo E. Números de **pôr à venda** e
   **tirar de venda** seguem abaixo.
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

## Fluxo E — recadastrar com capa nova

Para cada recadastro aprovado (status `preparando`, consulta 11):

1. **Fotos do anúncio antigo** (consulta 12): pega a capa atual de cada cor.
2. **Capa nova** no Higgsfield: importe a capa atual (`media_import_url`) e
   gere com `generate_image` usando-a como referência. Mesma peça, mesma
   estampa e cor, fiel à modelagem (como na skill gerar-mockup); muda a cena,
   a pose ou o enquadramento para parecer novidade. Quadrada (1:1), fundo
   limpo, sem texto, sem logo, sem emoji. Pegue a URL https do resultado.
3. **Título novo**: até 190 caracteres, sem emoji, palavras que a cliente
   busca (ex.: "Camiseta Feminina Coração Algodão Manga Curta Casual").
   Diferente do título antigo.
4. **Grave** (consulta 13) e **monte o rascunho** (consulta 14). O rascunho
   só lê na SHEIN; espere uns 20 segundos e leia (consulta 15).
5. **Mostre para a Ana**: a capa nova (imagem), o título, cores e SKUs, preço
   de cadastro e de promoção, cota que vai gastar (1 por cor) e os `avisos`
   (ex.: busto dobrado para circunferência, custo estimado). Se `ok` for
   `false`, diga o `erro` e não peça aprovação.
6. Ela aprova ("pode cadastrar") → consulta 16, depois consulta 5 e 6.
   Ela pede outra capa, outro título ou outro preço → volte ao passo 2/3 e
   grave de novo (consulta 13, com `p_preco_venda` se ela escolheu o preço;
   abaixo do mínimo o rascunho volta com erro).
7. Resultado: `executada` com `resposta.spu_novo` = anúncio criado **fora de
   venda**. No dia seguinte ele aparece em "Pronto para pôr à venda"; se ela
   quiser agora, consulta 17. Depois de pôr à venda, lembre: "ative a
   promoção a R$ X na Central" (o agente não mexe em promoção).
   `erro` "a SHEIN recusou o cadastro": mostre `resposta.pre_valid_result`
   em palavras simples.

O anúncio antigo continua fora de venda: o recadastro não mexe nele.

## Fluxo D — perguntas

- "Lista do custo zerado": consulta 9.
- "Quais cores estão paradas" (detalhe por cor, só informativo): consulta 10.
- "Por que o produto X está na lista": mostre `no_ar_desde`, `dias_no_ar`,
  `ultima_venda` e `estoque` da proposta.

Não proponha nada fora da lista do dia. Retirada por cor (SKC) não está ligada:
a regra escolhida pela Ana é por produto inteiro.
