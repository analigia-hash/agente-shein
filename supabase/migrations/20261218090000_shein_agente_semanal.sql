-- Agente SHEIN — semanal (segunda 9h30, pelo plugin no Cowork).
--
-- O que o banco faz: a conta de margem das promoções (quanto de desconto cada
-- produto aguenta sem passar do mínimo) e guarda o que o plugin leu no navegador
-- (ferramentas de promoção, tendências, campanhas, grupos de WhatsApp), para a
-- semana seguinte comparar e para as decisões da Ana ficarem registradas.
--
-- Mínimo = (custo real + R$ 8) / (1 − taxas SHEIN), a mesma regra do preço de
-- lançamento. Custo zerado (tecido ou DTF): produto fica "sem custo", nunca entra
-- como "cabe".
--
-- Loja: 'bilhan' tem catálogo e custo pelo motor. 'bubli' ainda não: o motor
-- diário só fotografa a Bilhan, então a margem da Bubli volta vazia com o aviso.

------------------------------------------------------------------ registro da semana
create table if not exists public.shein_semana_item (
  id          bigint generated always as identity primary key,
  loja        text not null check (loja in ('bilhan', 'bubli')),
  semana      date not null,                       -- segunda-feira da semana
  secao       text not null check (secao in ('promocao', 'tendencia', 'campanha', 'whatsapp', 'resumo')),
  chave       text not null,                       -- nome da ferramenta, id do produto da tendência, nome da campanha, grupo
  dados       jsonb not null default '{}'::jsonb,  -- o que foi lido (números, links, textos)
  decisao     text,                                -- da Ana: postar | nao_postar | usar | nao_usar | depois
  decisao_obs text,
  decidido_em timestamptz,
  criado_em   timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  unique (loja, semana, secao, chave)
);
alter table public.shein_semana_item enable row level security;
comment on table public.shein_semana_item is
  'Agente SHEIN semanal: o que o plugin leu no Seller Central e no WhatsApp Web, por loja e semana, e a decisão da Ana.';

-- Grava (ou atualiza) um item lido. Rodar de novo na mesma semana não duplica.
create or replace function public.shein_semana_gravar(p_loja text, p_secao text, p_chave text, p_dados jsonb,
                                                      p_semana date default null)
returns public.shein_semana_item
language sql
security definer
set search_path = public
as $$
  insert into shein_semana_item (loja, semana, secao, chave, dados)
  values (p_loja,
          coalesce(p_semana, date_trunc('week', (now() at time zone 'America/Sao_Paulo'))::date),
          p_secao, left(p_chave, 300), coalesce(p_dados, '{}'::jsonb))
  on conflict (loja, semana, secao, chave)
  do update set dados = excluded.dados, atualizado_em = now()
  returning *;
$$;

-- Decisão da Ana sobre itens da semana (tendência: postar / nao_postar; promoção: usar / nao_usar).
create or replace function public.shein_semana_decidir(p_ids bigint[], p_decisao text, p_obs text default null)
returns setof public.shein_semana_item
language sql
security definer
set search_path = public
as $$
  update shein_semana_item
     set decisao = p_decisao, decisao_obs = p_obs, decidido_em = now(), atualizado_em = now()
   where id = any(p_ids)
     and p_decisao in ('postar', 'nao_postar', 'usar', 'nao_usar', 'depois')
  returning *;
$$;

------------------------------------------------------------------ margem
-- Um produto (SPU) por linha: preço que a cliente paga hoje, custo, mínimo e o
-- maior desconto que ainda fica acima do mínimo.
create or replace function public.shein_margem_produtos(p_loja text default 'bilhan')
returns table (
  spu_name text, produto text, cores int, skus int,
  preco_base numeric, preco_atual numeric, em_promocao boolean, trava_preco boolean,
  custo numeric, custo_ok boolean, custo_estimado boolean, problemas text[],
  minimo numeric, desconto_max_pct numeric, pecas_30d numeric
)
language sql
stable
security definer
set search_path = public
as $$
  with cfg as (
    select coalesce((select valor::numeric from configuracao where chave = 'shein_agente.taxa_shein'), 0.20) taxa,
           coalesce((select valor::numeric from configuracao where chave = 'shein_agente.margem_minima'), 8) margem),
  cat_dia as (select max(dia) d from shein_catalogo_dia),
  cus_dia as (select max(dia) d from shein_custo_sku),
  cat as (
    select c.spu_name, max(c.supplier_code) produto,
           count(distinct c.skc_name)::int cores, count(*)::int skus,
           -- o menor preço entre os SKUs: é o que limita o desconto
           min(c.preco_base) preco_base,
           min(coalesce(nullif(c.preco_especial, 0), c.preco_base)) preco_atual,
           bool_or(c.preco_especial is not null and c.preco_especial > 0 and c.preco_especial < c.preco_base) em_promocao,
           bool_or(c.trava_preco) trava_preco
      from shein_catalogo_dia c, cat_dia
     where c.dia = cat_dia.d and p_loja = 'bilhan'
     group by c.spu_name),
  cus as (
    select k.spu_name, max(k.custo_total) custo,
           count(*) filter (where k.custo_total is null) sem,
           array(select distinct unnest(k2.problemas) from shein_custo_sku k2, cus_dia
                  where k2.dia = cus_dia.d and k2.spu_name = k.spu_name) problemas
      from shein_custo_sku k, cus_dia
     where k.dia = cus_dia.d
     group by k.spu_name),
  vend as (
    select x.spu_name, sum(vm.qtd) pecas
      from venda_marketplace vm
      join (select distinct sku_code, spu_name from shein_catalogo_dia, cat_dia where dia = cat_dia.d) x
        on x.sku_code = vm.sku_original
     where vm.plataforma = 'SHEIN' and vm.loja = 'bilhan' and vm.motivo_excl is null
       and vm.data_venda >= (now() at time zone 'America/Sao_Paulo')::date - 30
     group by 1)
  select cat.spu_name, cat.produto, cat.cores, cat.skus,
         cat.preco_base, cat.preco_atual, cat.em_promocao, cat.trava_preco,
         cus.custo,
         -- mesma regra do preço de lançamento: tecido/DTF zerado bloqueia;
         -- só "sem vínculo" usa o maior custo conhecido e avisa
         (cus.custo is not null and not (coalesce(cus.sem, 0) > 0
            and cus.problemas && array['tecido zerado', 'dtf zerado', 'estampa sem DTF'])) custo_ok,
         coalesce(cus.sem, 0) > 0 custo_estimado,
         cus.problemas,
         round((cus.custo + cfg.margem) / (1 - cfg.taxa), 2) minimo,
         case when cus.custo is null or cat.preco_atual is null or cat.preco_atual <= 0 then null
              else greatest(0, floor((1 - ((cus.custo + cfg.margem) / (1 - cfg.taxa)) / cat.preco_atual) * 100))
         end desconto_max_pct,
         coalesce(vend.pecas, 0) pecas_30d
    from cat cross join cfg
    left join cus using (spu_name)
    left join vend using (spu_name);
$$;

-- Para uma ferramenta ou campanha que pede X% de desconto: quem cabe, quem não
-- cabe e quem está sem custo. p_sobre = 'atual' (sobre o preço que a cliente paga
-- hoje, o padrão e o mais seguro) ou 'base' (sobre o preço cheio).
create or replace function public.shein_cabe_no_desconto(p_desconto_pct numeric, p_loja text default 'bilhan',
                                                         p_sobre text default 'atual')
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with m as (
    select *, case when p_sobre = 'base' then preco_base else preco_atual end ref
      from shein_margem_produtos(p_loja)),
  c as (
    select *, round(ref * (1 - p_desconto_pct / 100.0), 2) preco_promo,
           case when not custo_ok then 'sem_custo'
                when ref * (1 - p_desconto_pct / 100.0) >= minimo then 'cabe'
                else 'nao_cabe' end situacao
      from m)
  select jsonb_build_object(
    'loja', p_loja, 'desconto_pct', p_desconto_pct, 'sobre', p_sobre,
    'cabe', count(*) filter (where situacao = 'cabe'),
    'nao_cabe', count(*) filter (where situacao = 'nao_cabe'),
    'sem_custo', count(*) filter (where situacao = 'sem_custo'),
    'cabe_e_vende', count(*) filter (where situacao = 'cabe' and pecas_30d > 0),
    -- os que mais vendem e cabem: os melhores para inscrever
    'melhores', coalesce((select jsonb_agg(x) from (
        select produto, spu_name, preco_atual, preco_promo, minimo, pecas_30d, custo_estimado,
               trava_preco travado_em_campanha
          from c where situacao = 'cabe'
         order by pecas_30d desc, preco_promo - minimo desc limit 15) x), '[]'::jsonb),
    'cabe_mas_travado', count(*) filter (where situacao = 'cabe' and trava_preco),
    -- os que vendem mas não aguentam: não inscrever
    'nao_inscrever', coalesce((select jsonb_agg(x) from (
        select produto, spu_name, preco_atual, preco_promo, minimo, pecas_30d
          from c where situacao = 'nao_cabe' and pecas_30d > 0
         order by pecas_30d desc limit 10) x), '[]'::jsonb),
    'aviso', case when p_loja <> 'bilhan' then 'sem catálogo e custo desta loja no motor: margem não calculada' end)
  from c;
$$;

-- Visão geral para a mensagem: quantos produtos aguentam cada faixa de desconto.
create or replace function public.shein_margem_resumo(p_loja text default 'bilhan')
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with m as (select * from shein_margem_produtos(p_loja))
  select jsonb_build_object(
    'loja', p_loja,
    'produtos', count(*),
    'com_custo', count(*) filter (where custo_ok),
    'sem_custo', count(*) filter (where not custo_ok),
    'ja_em_promocao', count(*) filter (where em_promocao),
    'abaixo_do_minimo_hoje', count(*) filter (where custo_ok and preco_atual < minimo),
    'aguentam', jsonb_build_object(
       '5',  count(*) filter (where custo_ok and desconto_max_pct >= 5),
       '10', count(*) filter (where custo_ok and desconto_max_pct >= 10),
       '15', count(*) filter (where custo_ok and desconto_max_pct >= 15),
       '20', count(*) filter (where custo_ok and desconto_max_pct >= 20),
       '30', count(*) filter (where custo_ok and desconto_max_pct >= 30),
       '40', count(*) filter (where custo_ok and desconto_max_pct >= 40),
       '50', count(*) filter (where custo_ok and desconto_max_pct >= 50)),
    'abaixo_do_minimo', coalesce((select jsonb_agg(x) from (
        select produto, spu_name, preco_atual, minimo, pecas_30d from m
         where custo_ok and preco_atual < minimo order by pecas_30d desc limit 10) x), '[]'::jsonb),
    'aviso', case when p_loja <> 'bilhan' then 'sem catálogo e custo desta loja no motor: margem não calculada' end)
  from m;
$$;

-- O que foi gravado na semana (para montar o relatório) e o da semana anterior (para comparar).
create or replace function public.shein_semana_ler(p_loja text, p_semana date default null)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with s as (select coalesce(p_semana, date_trunc('week', (now() at time zone 'America/Sao_Paulo'))::date) d)
  select jsonb_build_object(
    'loja', p_loja, 'semana', s.d,
    'itens', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'secao', secao, 'chave', chave,
                                                          'dados', dados, 'decisao', decisao) order by secao, id)
                         from shein_semana_item where loja = p_loja and semana = s.d), '[]'::jsonb),
    'semana_anterior', coalesce((select jsonb_agg(jsonb_build_object('secao', secao, 'chave', chave,
                                                          'dados', dados, 'decisao', decisao) order by secao, id)
                         from shein_semana_item where loja = p_loja and semana = s.d - 7
                          and secao in ('campanha', 'tendencia', 'promocao')), '[]'::jsonb))
  from s;
$$;

revoke all on public.shein_semana_item from anon, authenticated;
revoke execute on function public.shein_semana_gravar(text, text, text, jsonb, date) from public, anon, authenticated;
revoke execute on function public.shein_semana_decidir(bigint[], text, text) from public, anon, authenticated;
revoke execute on function public.shein_margem_produtos(text) from public, anon, authenticated;
revoke execute on function public.shein_cabe_no_desconto(numeric, text, text) from public, anon, authenticated;
revoke execute on function public.shein_margem_resumo(text) from public, anon, authenticated;
revoke execute on function public.shein_semana_ler(text, date) from public, anon, authenticated;
