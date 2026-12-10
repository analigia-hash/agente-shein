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
| `propostas` | lista do dia: `numero`, `produto`, `cores`, `skus`, `dias_no_ar`, `ultima_venda`, `estoque` |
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
