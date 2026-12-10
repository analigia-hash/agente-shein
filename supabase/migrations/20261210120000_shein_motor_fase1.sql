-- Agente SHEIN Bilhan — Fase 1: tabelas e regras do motor (edge function shein-motor).
-- Nada aqui altera a loja na SHEIN. Só leitura da API e gravação no Supabase.
--
-- Tabelas:
--   shein_catalogo_dia   foto diária do catálogo, uma linha por SKU
--   shein_custo_sku      custo de cada SKU (tecido + costura + DTF), recalculado todo dia
--   shein_alerta_custo   tecido ou DTF zerado / sem vínculo, por cor (SKC)
--   shein_parados        regra dos 60 dias sem venda, por SKC e por SPU
--   shein_pedido_envio   hora de chegada, prazo e hora de envio de cada pedido
--   shein_motor_execucao log de cada rodada do motor
-- Funções:
--   shein_data_do_codigo(text, int)  data AAMMDD embutida no skcName/spuName
--   shein_calcular_parados(date)     aplica a regra dos 60 dias sobre a foto do dia
--   shein_envio_derivar()            tira prazo e hora de envio dos horários brutos
-- View:
--   shein_envio_taxa_dia             taxa de envio no prazo por dia de chegada

------------------------------------------------------------------ catálogo
create table if not exists public.shein_catalogo_dia (
  dia              date        not null,
  sku_code         text        not null,
  spu_name         text,
  skc_name         text,
  supplier_code    text,                 -- nome do produto como a Ana cadastra ("Cam- Urso Retro")
  supplier_sku     text,
  cor              text,                 -- skcSalesAttribute (em inglês)
  tamanho          text,                 -- atributo de venda do SKU
  skc_shelf_status integer,              -- 1 = na vitrine
  trava_vitrine    boolean     not null default false,  -- shelfLockType <> 0
  trava_preco      boolean     not null default false,  -- priceLockType <> 0
  travas           jsonb,                -- activityLockList bruto
  preco_base       numeric,
  preco_especial   numeric,
  moeda            text,
  estoque          integer,              -- estoque DECLARADO na SHEIN, não o real
  skc_criado_em    date,                 -- tirado do skcName (2 letras + AAMMDD)
  spu_criado_em    date,                 -- tirado do spuName (1 letra + AAMMDD)
  atributos        jsonb,                -- atributos brutos de SKC e SKU, para conferência
  capturado_em     timestamptz not null default now(),
  primary key (dia, sku_code)
);
create index if not exists shein_catalogo_dia_skc on public.shein_catalogo_dia (dia, skc_name);
create index if not exists shein_catalogo_dia_spu on public.shein_catalogo_dia (dia, spu_name);
comment on table public.shein_catalogo_dia is
  'Foto diária do catálogo da SHEIN Bilhan (searchProduct, skcShelfStatus=1), uma linha por SKU. Alimentada pela edge function shein-motor.';

------------------------------------------------------------------ custos
create table if not exists public.shein_custo_sku (
  dia            date    not null,
  sku_code       text    not null,
  skc_name       text,
  spu_name       text,
  supplier_code  text,
  cor            text,
  tamanho        text,
  vinculo        text,                   -- venda (sku_id já resolvido nas vendas) | traducao | null
  peca_sku_ids   bigint[],               -- uma por peça (kit tem mais de uma)
  custo_tecido   numeric,
  custo_costura  numeric,
  estampas       text[],                 -- texto da estampa lido do supplierCode
  sem_estampa    boolean not null default false,  -- peça lisa: não usa DTF
  dtf_sku_ids    bigint[],
  custo_dtf      numeric,
  custo_total    numeric,                -- só preenchido quando não há problema
  problemas      text[]  not null default '{}',
  calculado_em   timestamptz not null default now(),
  primary key (dia, sku_code)
);
comment on table public.shein_custo_sku is
  'Custo por SKU da SHEIN: tecido + costura (peca_custo) + DTF (dtf_custo). custo_total nulo = não recebe sugestão de preço.';

create table if not exists public.shein_alerta_custo (
  dia            date not null,
  skc_name       text not null,
  problema       text not null,          -- tecido zerado | dtf zerado | estampa sem DTF | sem vinculo com peca
  spu_name       text,
  supplier_code  text,
  cor            text,
  skus           text[],
  tamanhos       text[],
  detalhe        text,
  calculado_em   timestamptz not null default now(),
  primary key (dia, skc_name, problema)
);
comment on table public.shein_alerta_custo is
  'Alertas de custo para a Ana, por cor (SKC). Costura zerada NÃO é alerta (peça costurada internamente).';

------------------------------------------------------------------ 60 dias
create table if not exists public.shein_parados (
  dia            date not null,
  nivel          text not null check (nivel in ('skc', 'spu')),
  chave          text not null,          -- skc_name ou spu_name
  spu_name       text,
  skc_name       text,
  supplier_code  text,
  cor            text,
  no_ar_desde    date,
  dias_no_ar     integer,
  skus           integer,
  estoque        integer,
  trava_vitrine  boolean,
  trava_preco    boolean,
  vendas_60d     numeric not null default 0,
  ultima_venda   date,
  situacao       text not null check (situacao in ('parado', 'novo sem venda', 'vendendo', 'sazonal')),
  calculado_em   timestamptz not null default now(),
  primary key (dia, nivel, chave)
);
create index if not exists shein_parados_situacao on public.shein_parados (dia, nivel, situacao);
comment on table public.shein_parados is
  'Regra dos 60 dias sem venda, por SKC (cor) e por SPU (produto). parado = 0 peças em 60 dias e no ar há mais de 60 dias. Moletom (Mol.) fica sazonal de outubro a março.';

------------------------------------------------------------------ envio
create table if not exists public.shein_pedido_envio (
  n_pedido        text primary key,
  order_type      integer,
  status          integer,
  chegada_em      timestamptz,           -- addTime: hora que o pedido chega à loja
  prazo_envio_em  timestamptz,
  enviado_em      timestamptz,
  situacao        text,                  -- no prazo | atrasado | pendente | pendente atrasado | sem prazo
  tempos          jsonb,                 -- todos os horários que a SHEIN devolveu, já em UTC
  atualizado_em   timestamptz not null default now()
);
create index if not exists shein_pedido_envio_chegada on public.shein_pedido_envio (chegada_em);
comment on table public.shein_pedido_envio is
  'Pedidos SHEIN com hora de chegada, prazo e hora de envio (order-list + order-detail). Prazo e envio saem de tempos pelos campos configurados em configuracao (shein_motor.campos_*).';

------------------------------------------------------------------ log
create table if not exists public.shein_motor_execucao (
  id            bigserial primary key,
  acao          text not null,
  iniciado_em   timestamptz not null default now(),
  concluido_em  timestamptz,
  ok            boolean,
  resumo        jsonb,
  erro          text
);

alter table public.shein_catalogo_dia   enable row level security;
alter table public.shein_custo_sku      enable row level security;
alter table public.shein_alerta_custo   enable row level security;
alter table public.shein_parados        enable row level security;
alter table public.shein_pedido_envio   enable row level security;
alter table public.shein_motor_execucao enable row level security;
-- Sem policy: só o service role (edge function / agente) lê e grava.

------------------------------------------------------------------ configuração
-- Nomes de campo do order-detail onde estão o prazo e a hora de envio. Ficam no banco
-- para poder corrigir sem publicar código: depois é só rodar shein_envio_derivar().
insert into public.configuracao (chave, valor, obs, atualizado_em) values
  ('shein_motor.campos_envio',
   'deliveryTime,pkg.deliveryTime,sellerDeliveryTime,shipTime,actualDeliveryTime,sendTime',
   'Agente SHEIN: campos do order-detail (em ordem de preferência) com a hora em que o pedido foi enviado. pkg. = dentro de packageWaybillList.',
   now()),
  ('shein_motor.campos_prazo',
   'requestDeliveryTime,latestDeliveryTime,deliveryDeadline,lastDeliveryTime,latestShipTime,pkg.requestDeliveryTime',
   'Agente SHEIN: campos do order-detail (em ordem de preferência) com o prazo de envio.',
   now()),
  ('shein_motor.dias_parado', '60', 'Agente SHEIN: dias sem venda para marcar parado.', now()),
  ('shein_motor.meses_moletom_fora', '10,11,12,1,2,3', 'Agente SHEIN: meses em que moletom (Mol.) fica fora da regra.', now())
on conflict (chave) do nothing;

------------------------------------------------------------------ funções
-- "sz261130..." (letras=2) ou "s261130..." (letras=1) -> 2026-11-30. Nulo se não for data válida.
create or replace function public.shein_data_do_codigo(p_codigo text, p_letras int)
returns date
language plpgsql immutable
as $$
declare m text[];
begin
  m := regexp_match(coalesce(p_codigo, ''), '^[A-Za-z]{' || p_letras || '}(\d{2})(\d{2})(\d{2})');
  if m is null then return null; end if;
  return make_date(2000 + m[1]::int, m[2]::int, m[3]::int);
exception when others then
  return null;
end $$;

create or replace function public.shein_calcular_parados(p_dia date default null)
returns jsonb
language plpgsql security definer
set search_path to 'public'
as $$
declare
  v_dia    date := coalesce(p_dia, (select max(dia) from shein_catalogo_dia));
  v_janela int  := coalesce((select valor::int from configuracao where chave = 'shein_motor.dias_parado'), 60);
  v_meses  int[] := coalesce(
    (select string_to_array(replace(valor, ' ', ''), ',')::int[] from configuracao where chave = 'shein_motor.meses_moletom_fora'),
    array[10,11,12,1,2,3]);
  v_sazonal boolean;
  n_skc int; n_spu int;
begin
  if v_dia is null then return jsonb_build_object('ok', false, 'erro', 'sem foto do catálogo'); end if;
  v_sazonal := extract(month from v_dia)::int = any (v_meses);

  delete from shein_parados where dia = v_dia;

  drop table if exists _vendas, _cat;
  -- vendas por SKU: tudo que conta (motivo_excl nulo) da SHEIN Bilhan
  create temp table _vendas on commit drop as
  select sku_original as sku_code,
         sum(qtd) filter (where data_venda > v_dia - v_janela and data_venda <= v_dia) as vendas_janela,
         max(data_venda) filter (where data_venda <= v_dia) as ultima_venda
    from venda_marketplace
   where plataforma = 'SHEIN' and loja = 'bilhan' and motivo_excl is null
     and sku_original is not null
   group by 1;

  create temp table _cat on commit drop as
  select c.*, coalesce(v.vendas_janela, 0) as vendas_janela, v.ultima_venda,
         -- data de entrada no ar: a do código; sem código legível, a 1ª foto em que apareceu
         coalesce(c.skc_criado_em,
                  (select min(c2.dia) from shein_catalogo_dia c2 where c2.skc_name = c.skc_name)) as skc_desde,
         coalesce(c.spu_criado_em,
                  (select min(c2.dia) from shein_catalogo_dia c2 where c2.spu_name = c.spu_name)) as spu_desde_codigo
    from shein_catalogo_dia c
    left join _vendas v on v.sku_code = c.sku_code
   where c.dia = v_dia and c.skc_shelf_status = 1;

  -- por cor (SKC)
  insert into shein_parados (dia, nivel, chave, spu_name, skc_name, supplier_code, cor, no_ar_desde, dias_no_ar,
                             skus, estoque, trava_vitrine, trava_preco, vendas_60d, ultima_venda, situacao)
  select v_dia, 'skc', skc_name, min(spu_name), skc_name, min(supplier_code), min(cor),
         min(skc_desde), v_dia - min(skc_desde),
         count(*), sum(estoque), bool_or(trava_vitrine), bool_or(trava_preco),
         sum(vendas_janela), max(ultima_venda),
         case
           when v_sazonal and bool_or(supplier_code ilike 'Mol.%') then 'sazonal'
           when sum(vendas_janela) > 0 then 'vendendo'
           when min(skc_desde) is not null and v_dia - min(skc_desde) > v_janela then 'parado'
           else 'novo sem venda'
         end
    from _cat
   where skc_name is not null
   group by skc_name;
  get diagnostics n_skc = row_count;

  -- por produto (SPU): soma todas as cores que estão na vitrine
  insert into shein_parados (dia, nivel, chave, spu_name, skc_name, supplier_code, cor, no_ar_desde, dias_no_ar,
                             skus, estoque, trava_vitrine, trava_preco, vendas_60d, ultima_venda, situacao)
  select v_dia, 'spu', spu_name, spu_name, null, min(supplier_code), string_agg(distinct cor, ', '),
         least(min(spu_desde_codigo), min(skc_desde)),
         v_dia - least(min(spu_desde_codigo), min(skc_desde)),
         count(*), sum(estoque), bool_or(trava_vitrine), bool_or(trava_preco),
         sum(vendas_janela), max(ultima_venda),
         case
           when v_sazonal and bool_or(supplier_code ilike 'Mol.%') then 'sazonal'
           when sum(vendas_janela) > 0 then 'vendendo'
           when least(min(spu_desde_codigo), min(skc_desde)) is not null
                and v_dia - least(min(spu_desde_codigo), min(skc_desde)) > v_janela then 'parado'
           else 'novo sem venda'
         end
    from _cat
   where spu_name is not null
   group by spu_name;
  get diagnostics n_spu = row_count;

  return jsonb_build_object(
    'ok', true, 'dia', v_dia, 'janela_dias', v_janela, 'moletom_fora', v_sazonal,
    'skc', n_skc, 'spu', n_spu,
    'resumo', (select jsonb_object_agg(nivel || ':' || situacao, n)
                 from (select nivel, situacao, count(*) n from shein_parados where dia = v_dia group by 1, 2) x));
end $$;

-- Lê o primeiro campo configurado que existir em "tempos".
create or replace function public.shein_tempo_de(p_tempos jsonb, p_campos text)
returns timestamptz
language sql immutable
as $$
  select (p_tempos ->> trim(c))::timestamptz
    from unnest(string_to_array(p_campos, ',')) with ordinality as t(c, ord)
   where p_tempos ? trim(c) and nullif(p_tempos ->> trim(c), '') is not null
   order by ord
   limit 1
$$;

create or replace function public.shein_envio_derivar()
returns integer
language plpgsql security definer
set search_path to 'public'
as $$
declare
  v_envio text := coalesce((select valor from configuracao where chave = 'shein_motor.campos_envio'), 'deliveryTime');
  v_prazo text := coalesce((select valor from configuracao where chave = 'shein_motor.campos_prazo'), 'requestDeliveryTime');
  n int;
begin
  update shein_pedido_envio e
     set enviado_em     = shein_tempo_de(e.tempos, v_envio),
         prazo_envio_em = shein_tempo_de(e.tempos, v_prazo)
   where e.tempos is not null;

  update shein_pedido_envio e
     set situacao = case
       when e.prazo_envio_em is null                          then 'sem prazo'
       when e.enviado_em is not null and e.enviado_em <= e.prazo_envio_em then 'no prazo'
       when e.enviado_em is not null                          then 'atrasado'
       when now() > e.prazo_envio_em                          then 'pendente atrasado'
       else 'pendente'
     end
   where e.n_pedido is not null;  -- o projeto exige WHERE em todo UPDATE
  get diagnostics n = row_count;
  return n;
end $$;

-- Taxa de envio no prazo por dia de chegada (horário de Brasília).
-- Cancelado antes do envio (sem enviado_em e status 6) não entra na conta.
create or replace view public.shein_envio_taxa_dia
with (security_invoker = true) as
select (chegada_em at time zone 'America/Sao_Paulo')::date as dia,
       count(*)                                                 as pedidos,
       count(*) filter (where situacao = 'no prazo')            as no_prazo,
       count(*) filter (where situacao in ('atrasado', 'pendente atrasado')) as atrasados,
       count(*) filter (where situacao = 'pendente')            as pendentes,
       count(*) filter (where situacao = 'sem prazo')           as sem_prazo,
       round(100.0 * count(*) filter (where situacao = 'no prazo')
             / nullif(count(*) filter (where situacao in ('no prazo', 'atrasado', 'pendente atrasado')), 0), 1) as taxa_no_prazo_pct
  from public.shein_pedido_envio
 where chegada_em is not null
   and not (coalesce(status, 0) = 6 and enviado_em is null)
 group by 1;

revoke all on function public.shein_calcular_parados(date) from public, anon, authenticated;
revoke all on function public.shein_envio_derivar() from public, anon, authenticated;

-- Peça(s) do estoque de cada skuCode da SHEIN, pelo que o vendas-traduzir já resolveu.
-- Usa o pedido mais recente com tudo resolvido e, entre eles, o de menos linhas
-- (quem comprou 2 unidades do mesmo SKU gera linhas repetidas; kit gera 1 por peça).
create or replace function public.shein_sku_vinculo()
returns table (sku_code text, peca_sku_ids bigint[], variacao text)
language sql stable security definer
set search_path to 'public'
as $$
  with por_pedido as (
    select sku_original, n_pedido, max(data_pedido) as dp,
           array_agg(sku_id order by linha) as ids,
           bool_and(sku_id is not null) as completo,
           min(variacao) as variacao
      from venda_marketplace
     where plataforma = 'SHEIN' and loja = 'bilhan' and sku_original is not null
     group by 1, 2
  )
  select distinct on (sku_original) sku_original, ids, variacao
    from por_pedido
   where completo
   order by sku_original, cardinality(ids), dp desc
$$;
revoke all on function public.shein_sku_vinculo() from public, anon, authenticated;
