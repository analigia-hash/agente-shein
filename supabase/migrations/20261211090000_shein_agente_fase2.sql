-- Agente SHEIN Bilhan — fase 2: mensagem diária e aprovação.
--
-- O motor (fase 1) deixa os números prontos às 8h30. Aqui ficam:
--   shein_acao                 cada ação proposta à Ana, com o ok dela e o resultado na loja
--   shein_propor_acoes(dia)    monta as propostas do dia (produto inteiro parado há +60 dias)
--   shein_resumo_dia(dia)      tudo o que a mensagem das 9h precisa, num JSON só
--   shein_aprovar(...)         registra o ok (ou o não) da Ana
--
-- Quem executa na loja é a edge function shein-acao, e ela SÓ age em linha com
-- status 'aprovada'. A tabela não tem policy: anon e authenticated não leem nem
-- escrevem nela, então ninguém aprova pela API pública.

create table if not exists public.shein_acao (
  id             bigserial primary key,
  dia            date        not null,              -- dia da proposta
  numero         integer     not null,              -- número na mensagem do dia (1, 2, 3...)
  tipo           text        not null check (tipo in ('tirar_venda', 'voltar_venda')),
  spu_name       text        not null,
  supplier_code  text,
  skcs           text[],
  sku_codes      text[],                            -- SKUs que a ação vai mexer (foto do catálogo do dia)
  motivo         jsonb,                             -- dias no ar, última venda, estoque, cores
  status         text        not null default 'proposta'
                 check (status in ('proposta', 'aprovada', 'recusada', 'expirada',
                                   'executando', 'executada', 'erro')),
  aprovado_por   text,
  aprovado_em    timestamptz,
  executado_em   timestamptz,
  resposta       jsonb,                             -- o que a SHEIN respondeu
  erro           text,
  criado_em      timestamptz not null default now(),
  unique (dia, numero)
);
create index if not exists shein_acao_status on public.shein_acao (status, dia);
create index if not exists shein_acao_spu on public.shein_acao (spu_name, criado_em desc);
alter table public.shein_acao enable row level security;
comment on table public.shein_acao is
  'Agente SHEIN: ações propostas à Ana e o que foi feito na loja. A edge function shein-acao só executa status=aprovada.';

insert into public.configuracao (chave, valor, obs, atualizado_em) values
  ('shein_agente.max_por_dia', '15',
   'Agente SHEIN: máximo de produtos propostos para tirar de venda por dia.', now())
on conflict (chave) do nothing;

------------------------------------------------------------------ situação atual de cada SPU
-- Última ação executada por produto: se foi 'tirar_venda', o produto está fora
-- de venda (mall_state 2) mesmo que ainda apareça no catálogo da vitrine.
create or replace view public.shein_spu_fora_de_venda with (security_invoker = on) as
select distinct on (spu_name) spu_name, tipo, executado_em, id as acao_id
  from public.shein_acao
 where status = 'executada'
 order by spu_name, executado_em desc;

------------------------------------------------------------------ propostas do dia
create or replace function public.shein_propor_acoes(p_dia date default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_dia  date := coalesce(p_dia, (now() at time zone 'America/Sao_Paulo')::date);
  v_max  int  := coalesce((select valor::int from configuracao where chave = 'shein_agente.max_por_dia'), 15);
  v_exp  int;
  v_n    int;
  v_trav int;
  v_base int;
begin
  -- o que não foi respondido volta no dia seguinte: a proposta velha expira e,
  -- se o produto continua parado, entra de novo na lista de hoje
  update shein_acao set status = 'expirada'
   where status = 'proposta' and dia < v_dia;
  get diagnostics v_exp = row_count;

  -- o dia já tem proposta: não refaz, para os números da mensagem não mudarem
  -- depois que a Ana já leu
  if exists (select 1 from shein_acao where dia = v_dia and tipo = 'tirar_venda') then
    return jsonb_build_object('dia', v_dia, 'ja_proposto', true, 'expiradas', v_exp);
  end if;
  -- numeração continua depois do que já existe no dia (ex.: um pedido de volta)
  select coalesce(max(numero), 0) into v_base from shein_acao where dia = v_dia;

  with cand as (
    select p.spu_name, p.supplier_code, p.no_ar_desde, p.dias_no_ar, p.ultima_venda,
           p.estoque
      from shein_parados p
     where p.dia = v_dia and p.nivel = 'spu' and p.situacao = 'parado'
       and not p.trava_vitrine                       -- travado em campanha não sai
       and not exists (select 1 from shein_spu_fora_de_venda f
                        where f.spu_name = p.spu_name and f.tipo = 'tirar_venda')
       and not exists (select 1 from shein_acao a    -- já aprovado, esperando a execução
                        where a.spu_name = p.spu_name and a.status in ('aprovada', 'executando'))
  ),
  sk as (
    select c.spu_name,
           array_agg(distinct d.skc_name order by d.skc_name) skcs,
           array_agg(distinct d.sku_code order by d.sku_code) sku_list,
           array_agg(distinct coalesce(d.cor, '?') order by coalesce(d.cor, '?')) cores
      from cand c join shein_catalogo_dia d on d.dia = v_dia and d.spu_name = c.spu_name
     group by c.spu_name
  ),
  ord as (
    select c.*, sk.skcs, sk.sku_list, sk.cores,
           row_number() over (order by c.ultima_venda nulls first, c.dias_no_ar desc, c.spu_name) n
      from cand c join sk using (spu_name)
  )
  insert into shein_acao (dia, numero, tipo, spu_name, supplier_code, skcs, sku_codes, motivo)
  select v_dia, v_base + n, 'tirar_venda', spu_name, supplier_code, skcs, sku_list,
         jsonb_build_object('no_ar_desde', no_ar_desde, 'dias_no_ar', dias_no_ar,
                            'ultima_venda', ultima_venda, 'estoque', estoque,
                            'cores', cores, 'skcs', cardinality(skcs), 'skus', cardinality(sku_list))
    from ord where n <= v_max;
  get diagnostics v_n = row_count;

  select count(*) into v_trav from shein_parados
   where dia = v_dia and nivel = 'spu' and situacao = 'parado' and trava_vitrine;

  return jsonb_build_object('dia', v_dia, 'propostas', v_n, 'expiradas', v_exp,
                            'travados_em_campanha', v_trav);
end;
$$;

------------------------------------------------------------------ resumo para a mensagem
create or replace function public.shein_resumo_dia(p_dia date default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_dia    date := coalesce(p_dia, (now() at time zone 'America/Sao_Paulo')::date);
  v_ontem  date := v_dia - 1;
  r        jsonb := jsonb_build_object('dia', v_dia, 'ontem', v_ontem);
begin
  -- motor de hoje rodou?
  r := r || jsonb_build_object('motor', (
    select jsonb_build_object('ok', ok, 'erro', erro, 'concluido_em', concluido_em)
      from shein_motor_execucao
     where acao = 'diario' and (iniciado_em at time zone 'America/Sao_Paulo')::date = v_dia
     order by id desc limit 1));
  r := r || jsonb_build_object('catalogo_do_dia', exists(select 1 from shein_catalogo_dia where dia = v_dia));

  -- vendas de ontem (só o que conta: sem motivo de exclusão)
  r := r || jsonb_build_object('vendas', (
    select jsonb_build_object('pedidos', count(distinct n_pedido),
                              'pecas', coalesce(sum(qtd), 0),
                              'valor', coalesce(round(sum(valor), 2), 0))
      from venda_marketplace
     where plataforma = 'SHEIN' and data_venda = v_ontem and motivo_excl is null));

  -- entregas: taxa de ontem, dos últimos 7 dias fechados, e o que precisa sair hoje
  r := r || jsonb_build_object('entregas', jsonb_build_object(
    'ontem', (select to_jsonb(t) from shein_envio_taxa_dia t where t.dia = v_ontem),
    'ult_7_dias', (select jsonb_build_object(
                     'no_prazo', sum(no_prazo), 'atrasados', sum(atrasados),
                     'taxa_no_prazo_pct', round(100.0 * sum(no_prazo) / nullif(sum(no_prazo) + sum(atrasados), 0), 1))
                     from shein_envio_taxa_dia where dia between v_dia - 8 and v_dia - 2),
    'coletar_hoje', (select count(*) from shein_pedido_envio
                      where enviado_em is null and status not in (6)
                        and (prazo_envio_em at time zone 'America/Sao_Paulo')::date = v_dia),
    'ja_atrasados', (select count(*) from shein_pedido_envio
                      where enviado_em is null and status not in (6)
                        and prazo_envio_em < now()),
    'envios_atualizado_em', (select max(atualizado_em) from shein_pedido_envio)));

  -- devoluções abertas ontem
  r := r || jsonb_build_object('devolucoes', (
    select jsonb_build_object(
             'total', count(*),
             'motivos', coalesce(jsonb_agg(distinct motivo) filter (where motivo is not null), '[]'::jsonb),
             'produtos', coalesce((select jsonb_agg(distinct it->>'sku')
                                     from def_dev_retorno d2, jsonb_array_elements(coalesce(d2.itens, '[]'::jsonb)) it
                                    where d2.plataforma = 'SHEIN'
                                      and (d2.criado_em at time zone 'America/Sao_Paulo')::date = v_ontem), '[]'::jsonb))
      from def_dev_retorno
     where plataforma = 'SHEIN' and (criado_em at time zone 'America/Sao_Paulo')::date = v_ontem));

  -- regra dos 60 dias
  r := r || jsonb_build_object('parados', (
    select coalesce(jsonb_object_agg(nivel || ':' || situacao, n), '{}'::jsonb)
      from (select nivel, situacao, count(*) n from shein_parados where dia = v_dia group by 1, 2) x));
  r := r || jsonb_build_object('parados_travados_em_campanha', (
    select count(*) from shein_parados
     where dia = v_dia and nivel = 'spu' and situacao = 'parado' and trava_vitrine));

  -- custo zerado (sem sugestão de preço até preencher)
  r := r || jsonb_build_object('alertas_custo', (
    select coalesce(jsonb_object_agg(problema, n), '{}'::jsonb)
      from (select problema, count(*) n from shein_alerta_custo where dia = v_dia group by 1) x));

  -- propostas para aprovar hoje
  r := r || jsonb_build_object('propostas', (
    select coalesce(jsonb_agg(jsonb_build_object(
             'numero', numero, 'tipo', tipo, 'spu_name', spu_name, 'produto', supplier_code,
             'cores', motivo->'cores', 'skus', cardinality(sku_codes),
             'dias_no_ar', motivo->'dias_no_ar', 'ultima_venda', motivo->'ultima_venda',
             'estoque', motivo->'estoque') order by numero), '[]'::jsonb)
      from shein_acao where dia = v_dia and status = 'proposta'));

  -- o que foi feito desde ontem
  r := r || jsonb_build_object('executadas_recentes', (
    select coalesce(jsonb_agg(jsonb_build_object('spu_name', spu_name, 'produto', supplier_code,
                                                 'tipo', tipo, 'status', status, 'erro', erro)), '[]'::jsonb)
      from shein_acao
     where status in ('executada', 'erro') and coalesce(executado_em, criado_em) >= now() - interval '36 hours'));
  return r;
end;
$$;

------------------------------------------------------------------ aprovação
-- p_numeros: números da mensagem do dia. p_aprovar: true = ok, false = não.
-- Só mexe em proposta do próprio dia; devolve as linhas que mudaram.
create or replace function public.shein_aprovar(p_dia date, p_numeros int[], p_aprovar boolean,
                                                p_quem text default 'Ana')
returns setof public.shein_acao
language sql
security definer
set search_path = public
as $$
  update shein_acao
     set status       = case when p_aprovar then 'aprovada' else 'recusada' end,
         aprovado_por = p_quem,
         aprovado_em  = now()
   where dia = p_dia and numero = any(p_numeros) and status = 'proposta'
  returning *;
$$;

-- Pedido da Ana para voltar um produto à venda (desfazer). Entra já aprovado,
-- porque é ela quem pede.
create or replace function public.shein_pedir_volta(p_spu text, p_quem text default 'Ana')
returns public.shein_acao
language plpgsql
security definer
set search_path = public
as $$
declare
  v_dia date := (now() at time zone 'America/Sao_Paulo')::date;
  v_ult public.shein_acao;
  v_nova public.shein_acao;
begin
  select * into v_ult from shein_acao
   where spu_name = p_spu and tipo = 'tirar_venda' and status = 'executada'
   order by executado_em desc limit 1;
  if not found then raise exception 'nenhuma retirada executada para %', p_spu; end if;
  insert into shein_acao (dia, numero, tipo, spu_name, supplier_code, skcs, sku_codes, motivo,
                          status, aprovado_por, aprovado_em)
  values (v_dia, coalesce((select max(numero) from shein_acao where dia = v_dia), 0) + 1,
          'voltar_venda', v_ult.spu_name, v_ult.supplier_code, v_ult.skcs, v_ult.sku_codes,
          jsonb_build_object('desfaz', v_ult.id), 'aprovada', p_quem, now())
  returning * into v_nova;
  return v_nova;
end;
$$;

revoke all on function public.shein_propor_acoes(date) from public, anon, authenticated;
revoke all on function public.shein_resumo_dia(date) from public, anon, authenticated;
revoke all on function public.shein_aprovar(date, int[], boolean, text) from public, anon, authenticated;
revoke all on function public.shein_pedir_volta(text, text) from public, anon, authenticated;
revoke all on public.shein_spu_fora_de_venda from anon, authenticated;
