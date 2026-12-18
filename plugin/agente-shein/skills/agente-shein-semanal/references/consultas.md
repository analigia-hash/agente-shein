# Consultas do semanal

Todas pelo `execute_sql` do Supabase, `project_id = nhhagrnemdhoollkhbma`.
`loja` é `'bilhan'` ou `'bubli'`.

## 1. Margem — visão geral

```sql
select public.shein_margem_resumo('bilhan');
```

| Campo | O que é |
|---|---|
| `produtos`, `com_custo`, `sem_custo` | produtos no catálogo; sem custo = tecido/DTF zerado ou sem custo calculado |
| `ja_em_promocao` | já têm preço especial abaixo do preço cheio |
| `aguentam` | quantos aguentam 5/10/15/20/30/40/50% de desconto sobre o preço atual |
| `abaixo_do_minimo` | produtos vendendo hoje abaixo do mínimo (alerta!) |
| `aviso` | loja sem catálogo/custo no motor (Bubli por enquanto) |

## 2. Uma ferramenta que pede X% de desconto

```sql
select public.shein_cabe_no_desconto(20, 'bilhan');          -- sobre o preço atual (padrão)
select public.shein_cabe_no_desconto(20, 'bilhan', 'base');  -- sobre o preço cheio
```

Use `'base'` só se a ferramenta disser que o desconto é sobre o preço original.

| Campo | O que é |
|---|---|
| `cabe` / `nao_cabe` / `sem_custo` | contagem de produtos |
| `cabe_e_vende` | cabem e venderam nos últimos 30 dias |
| `cabe_mas_travado` | cabem, mas o preço está travado por outra campanha |
| `melhores` | até 15 que cabem, dos que mais vendem: `preco_atual`, `preco_promo`, `minimo`, `pecas_30d`, `travado_em_campanha` |
| `nao_inscrever` | os que vendem e **não** aguentam: não inscrever |

## 3. Margem por produto

```sql
select produto, cores, preco_base, preco_atual, custo, minimo, desconto_max_pct,
       pecas_30d, custo_ok, custo_estimado, trava_preco
  from public.shein_margem_produtos('bilhan')
 where produto ilike '%urso%'
 order by pecas_30d desc;
```

`desconto_max_pct` = maior desconto (inteiro) sobre o preço atual que ainda
fica acima do mínimo.

## 4. O que já foi gravado na semana (e a semana anterior)

```sql
select public.shein_semana_ler('bilhan');
```

`itens` (com `id`, para decidir) e `semana_anterior` (campanhas, tendências e
promoções da semana passada, para comparar).

## 5. Gravar o que foi lido

```sql
select id from public.shein_semana_gravar('bilhan', 'promocao', 'Flash sale dez/26',
  '{"tipo":"flash sale","periodo":"22/12 a 24/12","inscricao_ate":"20/12",
    "desconto_pct":15,"regras":"estoque mínimo 10","margem":{"cabe":80,"nao_cabe":30}}'::jsonb);
```

`secao`: `promocao`, `tendencia`, `campanha`, `whatsapp` ou `resumo`. Rodar de
novo com a mesma `chave` na mesma semana atualiza (não duplica). Aspas simples
dentro do texto: dobre (`''`).

## 6. Decisão da Ana

```sql
select id, chave, decisao from public.shein_semana_decidir(array[41, 43]::bigint[], 'postar');
```

Decisões: `postar`, `nao_postar`, `usar`, `nao_usar`, `depois`. Terceiro
parâmetro opcional: observação dela.
