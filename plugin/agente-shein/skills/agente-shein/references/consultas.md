# Consultas do agente SHEIN

Todas pelo `execute_sql` do Supabase, `project_id = nhhagrnemdhoollkhbma`.
Datas em Brasília. Sem data, as funções usam o dia de hoje em Brasília.

## 1. Propostas do dia

```sql
select public.shein_propor_acoes();
```

Devolve `{"propostas": n}` na primeira vez do dia ou `{"ja_proposto": true}`
depois. Não renumera. Também expira as propostas de dias anteriores que ficaram
sem resposta (o produto volta na lista de hoje se continuar parado).

## 2. Resumo para a mensagem

```sql
select public.shein_resumo_dia();
```

Campos:

| Campo | O que é |
|---|---|
| `motor` | rodada do motor de hoje: `ok`, `erro`, `concluido_em` |
| `catalogo_do_dia` | `true` se a foto do catálogo de hoje existe |
| `vendas` | ontem: `pedidos`, `pecas`, `valor` (sem os excluídos) |
| `entregas.ontem` | taxa do dia de ontem (com `pendentes`) |
| `entregas.ult_7_dias` | `no_prazo`, `atrasados`, `taxa_no_prazo_pct` dos 7 dias fechados |
| `entregas.coletar_hoje` | pedidos sem coleta com prazo hoje |
| `entregas.ja_atrasados` | pedidos sem coleta com prazo vencido |
| `devolucoes` | abertas ontem: `total`, `motivos`, `produtos` |
| `parados` | contagem por `nivel:situacao` (spu = produto, skc = cor) |
| `parados_travados_em_campanha` | produtos parados presos em campanha |
| `alertas_custo` | contagem por problema (`dtf zerado`, `tecido zerado`, `estampa sem DTF`, `sem vinculo com peca`) |
| `propostas` | tirar de venda: `numero`, `produto`, `cores`, `skus`, `dias_no_ar`, `ultima_venda`, `estoque` |
| `recadastros` | recadastrar com capa nova: `numero`, `id`, `produto`, `cores`, `saiu_de_venda`, `preco` (`ok`, `preco_venda`, `preco_cadastro`, `minimo`, `custo_estimado`, `motivo`, `problemas`) |
| `por_venda` | anúncio novo pronto: `numero`, `id`, `spu_novo`, `produto`, `preco_venda`, `preco_cadastro` |
| `recadastros_em_andamento` | `id`, `produto`, `status`, `tem_capa`, `rascunho_ok` |
| `kits` | sugestões: `parado`, `campeao`, `modelo`, `pecas_campeao_30d` |
| `executadas_recentes` | o que foi feito ou deu erro nas últimas 36 h |

Para um dia específico: `select public.shein_resumo_dia('2026-12-11');`

## 3. Aprovar

```sql
select numero, supplier_code, status
  from public.shein_aprovar('2026-12-11', array[1,4], true, 'Ana');
```

O dia é o `dia` do resumo que a Ana leu. Só muda linha que ainda está como
`proposta` naquele dia.

## 4. Recusar

```sql
select numero, supplier_code, status
  from public.shein_aprovar('2026-12-11', array[2], false, 'Ana');
```

## 5. Executar o que foi aprovado

```sql
select public.shein_executar_aprovadas();
```

Dispara a edge function `shein-acao` em segundo plano e devolve o id do pedido
HTTP. Ela só age em linha `aprovada`. Para só algumas:
`select public.shein_executar_aprovadas(array[12,13]::bigint[]);` (ids da tabela).

Resposta crua da função, se precisar (troque o id):

```sql
select status_code, content from net._http_response where id = 32720;
```

## 6. Resultado

```sql
select numero, supplier_code, tipo, status, erro,
       resposta->'conferido'->>'certos' as certos,
       resposta->'conferido'->>'de'     as de,
       executado_em
  from public.shein_acao
 where dia = '2026-12-11' and status not in ('proposta', 'expirada')
 order by numero;
```

## 7. Retiradas executadas (para desfazer)

```sql
select a.spu_name, a.supplier_code, a.executado_em
  from public.shein_spu_fora_de_venda f
  join public.shein_acao a on a.id = f.acao_id
 where f.tipo = 'tirar_venda'
   and a.supplier_code ilike '%coracao%';
```

## 8. Pedir a volta à venda

```sql
select id, numero, supplier_code, status from public.shein_pedir_volta('z2608040248464259', 'Ana');
```

Entra já como `aprovada` (é a Ana quem pede). Depois, consulta 5 e 6.

## 9. Lista do custo zerado

```sql
select problema, supplier_code, cor, array_length(skus, 1) skus, detalhe
  from public.shein_alerta_custo
 where dia = (now() at time zone 'America/Sao_Paulo')::date
 order by problema, supplier_code, cor;
```

## 10. Cores paradas (informativo)

```sql
select supplier_code, cor, dias_no_ar, ultima_venda, estoque
  from public.shein_parados
 where dia = (now() at time zone 'America/Sao_Paulo')::date
   and nivel = 'skc' and situacao = 'parado'
 order by ultima_venda nulls first, supplier_code;
```

## 11. Recadastros em preparo

```sql
select id, numero, supplier_code, spu_name, status, motivo->'cores' cores, motivo->'preco' preco,
       entrada, rascunho->>'ok' rascunho_ok, rascunho->>'erro' rascunho_erro
  from public.shein_acao
 where tipo = 'recadastrar' and status in ('preparando', 'rascunho', 'aprovada', 'executando')
 order by id;
```

## 12. Fotos do anúncio antigo

```sql
select public.shein_fotos_anuncio('z2608040248464259');
```

Devolve o id do pedido. Uns 5 segundos depois (troque o id):

```sql
select x->>'imageType' tipo, x->>'imageUrl' url
  from net._http_response r,
       jsonb_path_query(r.content::jsonb, '$.**.skcImageInfoList[*]') x
 where r.id = 32742
 order by (x->>'imageType') = 'MAIN' desc;
```

`MAIN` = capa de cada cor.

## 13. Gravar capa e título

```sql
select id, status, entrada
  from public.shein_preparar_recadastro(15, 'https://…/capa.png',
       'Camiseta Feminina Coração Algodão Manga Curta Casual');
```

Preço escolhido pela Ana (promoção), opcional: 4º parâmetro, ex. `29.90`.
A capa tem que ser https e o título ter pelo menos 20 caracteres.

## 14. Montar o rascunho (só leitura na SHEIN)

```sql
select public.shein_montar_rascunhos(array[15]::bigint[]);
```

## 15. Ver o rascunho

```sql
select id, supplier_code, status,
       rascunho->'ok' ok, rascunho->'erro' erro, rascunho->'resumo' resumo,
       rascunho->'preco' preco, rascunho->'cota' cota, rascunho->'avisos' avisos
  from public.shein_acao where id = 15;
```

## 16. Aprovar o rascunho ("pode cadastrar")

```sql
select id, status from public.shein_aprovar_rascunho(15, 'Ana');
```

Depois, consulta 5. Resultado:

```sql
select id, status, erro, resposta->>'spu_novo' spu_novo,
       resposta->'pre_valid_result' recusas
  from public.shein_acao where id = 15;
```

## 17. Pôr à venda agora (sem esperar a lista de amanhã)

```sql
select id, numero, supplier_code, status from public.shein_pedir_por_venda(15, 'Ana');
```

O id é o do recadastro executado. Entra como `aprovada`; depois consultas 5 e 6.
