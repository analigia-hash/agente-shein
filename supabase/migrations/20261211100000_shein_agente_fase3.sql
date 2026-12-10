-- Agente SHEIN Bilhan — fase 3: recadastro com capa nova e sugestão de kits.
--
-- Decisões da Ana (10/12/2026):
--   preço do recadastro: faixa de lançamento (R$ 30 a R$ 40), nunca abaixo do mínimo;
--   imagens: só a capa nova (Higgsfield), o resto das fotos vem do anúncio antigo;
--   kits: o agente sugere combinações; meta de novidades fica de fora por enquanto.
--
-- Recadastro, passo a passo (tipo 'recadastrar' em shein_acao):
--   proposta    produto que saiu de venda há pelo menos 1 dia, com custo completo
--   preparando  a Ana disse "sim" à ideia; o plugin gera a capa e o título
--   rascunho    a shein-acao montou o anúncio novo (só leitura na SHEIN); a Ana vê
--   aprovada    a Ana aprovou o rascunho: a shein-acao cadastra FORA DE VENDA
--   executada   anúncio novo criado (spu novo em resposta->>'spu_novo')
-- Depois, 'por_venda' (proposta automática) põe o anúncio novo à venda, com ok.

------------------------------------------------------------------ tabela
alter table public.shein_acao drop constraint if exists shein_acao_tipo_check;
alter table public.shein_acao add constraint shein_acao_tipo_check
  check (tipo in ('tirar_venda', 'voltar_venda', 'recadastrar', 'por_venda'));
alter table public.shein_acao drop constraint if exists shein_acao_status_check;
alter table public.shein_acao add constraint shein_acao_status_check
  check (status in ('proposta', 'preparando', 'rascunho', 'aprovada', 'recusada', 'expirada',
                    'executando', 'executada', 'erro'));
alter table public.shein_acao add column if not exists origem_id bigint references public.shein_acao (id);
alter table public.shein_acao add column if not exists rascunho jsonb;   -- anúncio novo montado, para a Ana ver
alter table public.shein_acao add column if not exists entrada  jsonb;   -- o que o plugin mandou: capa_url, nome

insert into public.configuracao (chave, valor, obs, atualizado_em) values
  ('shein_agente.taxa_shein',      '0.20', 'Agente SHEIN: taxa da SHEIN sobre o preço de venda (preço mínimo).', now()),
  ('shein_agente.margem_minima',   '8',    'Agente SHEIN: margem mínima em R$ por peça (preço mínimo).', now()),
  ('shein_agente.faixa_lancamento','30,40','Agente SHEIN: faixa de preço de lançamento no recadastro (R$ min,max).', now()),
  ('shein_agente.fator_cadastro',  '1.20', 'Agente SHEIN: preço de cadastro = preço de venda x fator ("cadastrar um pouco acima e ativar promoção").', now()),
  ('shein_agente.recadastro_por_dia','5',  'Agente SHEIN: máximo de recadastros propostos por dia (gasta cota por cor e crédito de imagem).', now()),
  ('shein_agente.kits_por_dia',    '3',    'Agente SHEIN: máximo de kits sugeridos por dia.', now())
on conflict (chave) do nothing;

------------------------------------------------------------------ preço
-- Menor preço terminado em ,90 que seja >= p.
create or replace function public.shein_arred90(p numeric)
returns numeric language sql immutable as $$
  select case when p is null then null else ceil(p + 0.10) - 0.10 end;
$$;

-- Preço de lançamento de um produto:
--   custo   = maior custo_total entre os SKUs (kit soma as peças), da foto mais recente
--             (SKU sem vínculo com peça: estimado pelo maior custo conhecido, com aviso)
--   mínimo  = (custo + margem) / (1 - taxa)          -> custo + taxas + R$ 8
--   venda   = mínimo arredondado para ,90, nunca abaixo do piso da faixa
--   cadastro= venda x fator, arredondado para ,90    -> a promoção traz de volta para "venda"
-- Custo incompleto (tecido/DTF zerado, sem vínculo): não sugere preço.
create or replace function public.shein_preco_lancamento(p_spu text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_taxa   numeric := coalesce((select valor::numeric from configuracao where chave = 'shein_agente.taxa_shein'), 0.20);
  v_margem numeric := coalesce((select valor::numeric from configuracao where chave = 'shein_agente.margem_minima'), 8);
  v_faixa  text    := coalesce((select valor from configuracao where chave = 'shein_agente.faixa_lancamento'), '30,40');
  v_fator  numeric := coalesce((select valor::numeric from configuracao where chave = 'shein_agente.fator_cadastro'), 1.20);
  v_piso   numeric := split_part(v_faixa, ',', 1)::numeric;
  v_teto   numeric := split_part(v_faixa, ',', 2)::numeric;
  v_dia    date;
  v_skus   int;
  v_sem    int;
  v_custo  numeric;
  v_min    numeric;
  v_venda  numeric;
  v_probs  text[];
begin
  select max(dia) into v_dia from shein_custo_sku where spu_name = p_spu;
  if v_dia is null then
    return jsonb_build_object('ok', false, 'motivo', 'produto sem custo calculado');
  end if;
  select count(*), count(*) filter (where custo_total is null), max(custo_total),
         array(select distinct unnest(problemas) from shein_custo_sku
                where spu_name = p_spu and dia = v_dia)
    into v_skus, v_sem, v_custo, v_probs
    from shein_custo_sku where spu_name = p_spu and dia = v_dia;
  -- Tecido ou DTF zerado (ou estampa sem DTF): regra da Ana, não sugere preço.
  -- Só "sem vínculo" (tamanho/cor que nunca vendeu): estima pelo maior custo
  -- conhecido do mesmo produto e avisa que é estimativa.
  if v_sem > 0 and (v_custo is null or v_probs && array['tecido zerado', 'dtf zerado', 'estampa sem DTF']) then
    return jsonb_build_object('ok', false, 'motivo', 'custo incompleto', 'problemas', v_probs,
                              'skus_sem_custo', v_sem, 'skus', v_skus);
  end if;
  v_min   := round((v_custo + v_margem) / (1 - v_taxa), 2);
  v_venda := greatest(shein_arred90(v_min), v_piso - 0.10);
  return jsonb_build_object(
    'ok', true, 'custo', v_custo, 'minimo', v_min,
    'custo_estimado', v_sem > 0, 'skus_sem_custo', v_sem, 'skus', v_skus,
    'preco_venda', v_venda,
    'preco_cadastro', shein_arred90(v_venda * v_fator),
    'dentro_da_faixa', v_venda <= v_teto,
    'faixa', jsonb_build_array(v_piso, v_teto), 'custo_de', v_dia);
end;
$$;

------------------------------------------------------------------ kits
-- Combina um produto parado com um que vende bem, do mesmo modelo de peça.
-- Só sugere: quem cadastra o kit é a skill cadastrar-shein, com as fotos.
create or replace function public.shein_sugerir_kits(p_dia date default null)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with dia as (select coalesce(p_dia, (now() at time zone 'America/Sao_Paulo')::date) d),
  modelo as (
    select c.spu_name, max(c.supplier_code) produto, mode() within group (order by ps.modelo) modelo
      from shein_custo_sku c join peca_sku ps on ps.id = c.peca_sku_ids[1], dia
     where c.dia = (select max(dia) from shein_custo_sku where dia <= dia.d)
     group by 1),
  vendas as (
    select x.spu_name, sum(vm.qtd) pecas
      from venda_marketplace vm
      join (select distinct sku_code, spu_name from shein_catalogo_dia, dia
             where shein_catalogo_dia.dia = (select max(c2.dia) from shein_catalogo_dia c2 where c2.dia <= dia.d)) x
        on x.sku_code = vm.sku_original, dia
     where vm.plataforma = 'SHEIN' and vm.motivo_excl is null and vm.data_venda >= dia.d - 30
     group by 1),
  parado as (
    select p.spu_name, m.produto, m.modelo, p.ultima_venda,
           row_number() over (partition by m.modelo order by p.ultima_venda nulls first, m.produto) r
      from shein_parados p join modelo m using (spu_name), dia
     where p.dia = dia.d and p.nivel = 'spu' and p.situacao = 'parado'
       and m.produto !~* 'kit' ),
  campeao as (
    select m.spu_name, m.produto, m.modelo, v.pecas,
           row_number() over (partition by m.modelo order by v.pecas desc) r
      from modelo m join vendas v using (spu_name)
     where m.produto !~* 'kit'),
  par as (
    select p.produto parado, p.spu_name spu_parado, c.produto campeao, c.spu_name spu_campeao,
           p.modelo, c.pecas pecas_campeao_30d,
           row_number() over (order by c.pecas desc, p.ultima_venda nulls first, p.produto) n
      -- 1º parado com o 1º campeão do modelo, 2º com o 2º...: não repete o campeão
      from parado p join campeao c on c.modelo = p.modelo and c.r = p.r)
  select coalesce(jsonb_agg(to_jsonb(par) - 'n' order by n), '[]'::jsonb)
    from par
   where n <= coalesce((select valor::int from configuracao where chave = 'shein_agente.kits_por_dia'), 3);
$$;

------------------------------------------------------------------ propostas do dia
-- Mesma função da fase 2, agora com recadastro e pôr à venda.
create or replace function public.shein_propor_acoes(p_dia date default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_dia   date := coalesce(p_dia, (now() at time zone 'America/Sao_Paulo')::date);
  v_max   int  := coalesce((select valor::int from configuracao where chave = 'shein_agente.max_por_dia'), 15);
  v_maxr  int  := coalesce((select valor::int from configuracao where chave = 'shein_agente.recadastro_por_dia'), 5);
  v_exp   int;
  v_n     int := 0;
  v_r     int := 0;
  v_pv    int := 0;
  v_trav  int;
  v_base  int;
  rec     record;
begin
  -- sem resposta: expira e volta amanhã (se ainda fizer sentido)
  update shein_acao set status = 'expirada'
   where status = 'proposta' and dia < v_dia;
  get diagnostics v_exp = row_count;

  -- o dia já tem proposta: não refaz, para os números não mudarem depois que a Ana leu
  if exists (select 1 from shein_acao where dia = v_dia and tipo in ('tirar_venda', 'recadastrar', 'por_venda')
                                         and status <> 'expirada') then
    return jsonb_build_object('dia', v_dia, 'ja_proposto', true, 'expiradas', v_exp);
  end if;
  select coalesce(max(numero), 0) into v_base from shein_acao where dia = v_dia;

  -- 1) tirar de venda: produto inteiro parado
  with cand as (
    select p.spu_name, p.supplier_code, p.no_ar_desde, p.dias_no_ar, p.ultima_venda, p.estoque
      from shein_parados p
     where p.dia = v_dia and p.nivel = 'spu' and p.situacao = 'parado'
       and not p.trava_vitrine
       and not exists (select 1 from shein_spu_fora_de_venda f
                        where f.spu_name = p.spu_name and f.tipo = 'tirar_venda')
       and not exists (select 1 from shein_acao a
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
  select coalesce(max(numero), v_base) into v_base from shein_acao where dia = v_dia;

  -- 2) recadastrar: saiu de venda antes de hoje, ainda não recadastrado nem em preparo
  for rec in
    select t.id, t.spu_name, t.supplier_code, t.skcs, t.sku_codes, t.motivo, t.executado_em
      from shein_acao t
      join shein_spu_fora_de_venda f on f.acao_id = t.id and f.tipo = 'tirar_venda'
     where (t.executado_em at time zone 'America/Sao_Paulo')::date < v_dia
       and not exists (select 1 from shein_acao r
                        where r.origem_id = t.id and r.tipo = 'recadastrar'
                          and r.status not in ('expirada', 'erro', 'recusada'))
       -- recusado pela Ana nos últimos 30 dias: não insiste
       and not exists (select 1 from shein_acao r
                        where r.origem_id = t.id and r.tipo = 'recadastrar' and r.status = 'recusada'
                          and r.dia > v_dia - 30)
     order by t.executado_em
  loop
    exit when v_r >= v_maxr;
    v_r := v_r + 1;
    insert into shein_acao (dia, numero, tipo, spu_name, supplier_code, skcs, sku_codes, motivo, origem_id)
    values (v_dia, v_base + v_r, 'recadastrar', rec.spu_name, rec.supplier_code, rec.skcs, rec.sku_codes,
            jsonb_build_object('cores', rec.motivo->'cores', 'skcs', rec.motivo->'skcs',
                               'saiu_de_venda', (rec.executado_em at time zone 'America/Sao_Paulo')::date,
                               'preco', shein_preco_lancamento(rec.spu_name)),
            rec.id);
  end loop;
  select coalesce(max(numero), v_base) into v_base from shein_acao where dia = v_dia;

  -- 3) pôr à venda: anúncio recadastrado que ainda está fora de venda
  for rec in
    select r.id, r.resposta->>'spu_novo' spu_novo, r.supplier_code, r.rascunho
      from shein_acao r
     where r.tipo = 'recadastrar' and r.status = 'executada' and r.resposta ? 'spu_novo'
       and not exists (select 1 from shein_acao p
                        where p.origem_id = r.id and p.tipo = 'por_venda'
                          and p.status in ('aprovada', 'executando', 'executada', 'recusada'))
  loop
    v_pv := v_pv + 1;
    insert into shein_acao (dia, numero, tipo, spu_name, supplier_code, motivo, origem_id)
    values (v_dia, v_base + v_pv, 'por_venda', rec.spu_novo, rec.supplier_code,
            jsonb_build_object('preco_cadastro', rec.rascunho->'preco'->'cadastro',
                               'preco_venda', rec.rascunho->'preco'->'venda'),
            rec.id);
  end loop;

  select count(*) into v_trav from shein_parados
   where dia = v_dia and nivel = 'spu' and situacao = 'parado' and trava_vitrine;

  return jsonb_build_object('dia', v_dia, 'propostas', v_n, 'recadastros', v_r, 'por_venda', v_pv,
                            'expiradas', v_exp, 'travados_em_campanha', v_trav);
end;
$$;

------------------------------------------------------------------ aprovação
-- "Sim" da Ana a números do dia.
--   tirar_venda / por_venda / voltar_venda -> aprovada (a shein-acao executa)
--   recadastrar                             -> preparando (o plugin gera capa e título)
create or replace function public.shein_aprovar(p_dia date, p_numeros int[], p_aprovar boolean,
                                                p_quem text default 'Ana')
returns setof public.shein_acao
language sql
security definer
set search_path = public
as $$
  update shein_acao
     set status       = case when not p_aprovar then 'recusada'
                             when tipo = 'recadastrar' then 'preparando'
                             else 'aprovada' end,
         aprovado_por = p_quem,
         aprovado_em  = now()
   where dia = p_dia and numero = any(p_numeros) and status = 'proposta'
  returning *;
$$;

-- O plugin grava a capa (URL pública da imagem gerada) e o título novo.
-- A shein-acao monta o rascunho a partir daí (acao "rascunho").
create or replace function public.shein_preparar_recadastro(p_id bigint, p_capa_url text, p_nome text,
                                                            p_preco_venda numeric default null)
returns public.shein_acao
language plpgsql
security definer
set search_path = public
as $$
declare v public.shein_acao;
begin
  if p_capa_url !~ '^https://' then raise exception 'capa precisa ser uma URL https'; end if;
  if length(coalesce(p_nome, '')) < 20 then raise exception 'título curto demais'; end if;
  update shein_acao
     set entrada = jsonb_strip_nulls(jsonb_build_object('capa_url', p_capa_url, 'nome', p_nome,
                                                        'preco_venda', p_preco_venda)),
         rascunho = null
   where id = p_id and tipo = 'recadastrar' and status in ('preparando', 'rascunho')
  returning * into v;
  if not found then raise exception 'recadastro % não está em preparo', p_id; end if;
  return v;
end;
$$;

-- "Pode cadastrar": só com rascunho montado e sem erro.
create or replace function public.shein_aprovar_rascunho(p_id bigint, p_quem text default 'Ana')
returns public.shein_acao
language plpgsql
security definer
set search_path = public
as $$
declare v public.shein_acao;
begin
  update shein_acao
     set status = 'aprovada', aprovado_por = p_quem, aprovado_em = now()
   where id = p_id and tipo = 'recadastrar' and status = 'rascunho'
     and rascunho is not null and coalesce((rascunho->>'ok')::boolean, false)
  returning * into v;
  if not found then raise exception 'recadastro % não tem rascunho pronto para aprovar', p_id; end if;
  return v;
end;
$$;

-- Dispara a shein-acao para montar os rascunhos (só leitura na SHEIN).
create or replace function public.shein_montar_rascunhos(p_ids bigint[] default null)
returns bigint
language sql
security definer
set search_path = public, extensions
as $$
  select net.http_post(
    url     := 'https://nhhagrnemdhoollkhbma.supabase.co/functions/v1/shein-acao',
    headers := jsonb_build_object('Content-Type', 'application/json',
                                  'Authorization', 'Bearer <ANON_KEY>'),
    body    := jsonb_build_object('acao', 'rascunho', 'ids', coalesce(to_jsonb(p_ids), '[]'::jsonb)),
    timeout_milliseconds := 150000
  );
$$;

------------------------------------------------------------------ resumo
-- Acrescenta ao resumo da fase 2: recadastros, pôr à venda, preparos em aberto e kits.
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
  r := r || jsonb_build_object('motor', (
    select jsonb_build_object('ok', ok, 'erro', erro, 'concluido_em', concluido_em)
      from shein_motor_execucao
     where acao = 'diario' and (iniciado_em at time zone 'America/Sao_Paulo')::date = v_dia
     order by id desc limit 1));
  r := r || jsonb_build_object('catalogo_do_dia', exists(select 1 from shein_catalogo_dia where dia = v_dia));

  r := r || jsonb_build_object('vendas', (
    select jsonb_build_object('pedidos', count(distinct n_pedido),
                              'pecas', coalesce(sum(qtd), 0),
                              'valor', coalesce(round(sum(valor), 2), 0))
      from venda_marketplace
     where plataforma = 'SHEIN' and data_venda = v_ontem and motivo_excl is null));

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

  r := r || jsonb_build_object('parados', (
    select coalesce(jsonb_object_agg(nivel || ':' || situacao, n), '{}'::jsonb)
      from (select nivel, situacao, count(*) n from shein_parados where dia = v_dia group by 1, 2) x));
  r := r || jsonb_build_object('parados_travados_em_campanha', (
    select count(*) from shein_parados
     where dia = v_dia and nivel = 'spu' and situacao = 'parado' and trava_vitrine));

  r := r || jsonb_build_object('alertas_custo', (
    select coalesce(jsonb_object_agg(problema, n), '{}'::jsonb)
      from (select problema, count(*) n from shein_alerta_custo where dia = v_dia group by 1) x));

  -- tirar de venda
  r := r || jsonb_build_object('propostas', (
    select coalesce(jsonb_agg(jsonb_build_object(
             'numero', numero, 'tipo', tipo, 'spu_name', spu_name, 'produto', supplier_code,
             'cores', motivo->'cores', 'skus', cardinality(sku_codes),
             'dias_no_ar', motivo->'dias_no_ar', 'ultima_venda', motivo->'ultima_venda',
             'estoque', motivo->'estoque') order by numero), '[]'::jsonb)
      from shein_acao where dia = v_dia and status = 'proposta' and tipo = 'tirar_venda'));

  -- recadastrar com capa nova
  r := r || jsonb_build_object('recadastros', (
    select coalesce(jsonb_agg(jsonb_build_object(
             'numero', numero, 'id', id, 'spu_name', spu_name, 'produto', supplier_code,
             'cores', motivo->'cores', 'saiu_de_venda', motivo->'saiu_de_venda',
             'preco', motivo->'preco') order by numero), '[]'::jsonb)
      from shein_acao where dia = v_dia and status = 'proposta' and tipo = 'recadastrar'));

  -- anúncio novo pronto para ir à venda
  r := r || jsonb_build_object('por_venda', (
    select coalesce(jsonb_agg(jsonb_build_object(
             'numero', numero, 'id', id, 'spu_novo', spu_name, 'produto', supplier_code,
             'preco_cadastro', motivo->'preco_cadastro', 'preco_venda', motivo->'preco_venda')
             order by numero), '[]'::jsonb)
      from shein_acao where dia = v_dia and status = 'proposta' and tipo = 'por_venda'));

  -- recadastros em andamento (de qualquer dia)
  r := r || jsonb_build_object('recadastros_em_andamento', (
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', id, 'produto', supplier_code, 'status', status,
             'tem_capa', entrada ? 'capa_url', 'rascunho_ok', (rascunho->>'ok')::boolean) order by id), '[]'::jsonb)
      from shein_acao where tipo = 'recadastrar' and status in ('preparando', 'rascunho', 'aprovada', 'executando')));

  r := r || jsonb_build_object('kits', shein_sugerir_kits(v_dia));

  r := r || jsonb_build_object('executadas_recentes', (
    select coalesce(jsonb_agg(jsonb_build_object('spu_name', spu_name, 'produto', supplier_code,
                                                 'tipo', tipo, 'status', status, 'erro', erro,
                                                 'spu_novo', resposta->>'spu_novo')), '[]'::jsonb)
      from shein_acao
     where status in ('executada', 'erro') and coalesce(executado_em, criado_em) >= now() - interval '36 hours'));
  return r;
end;
$$;

-- A Ana pede para pôr à venda um recadastro (por exemplo, um que ela recusou antes).
create or replace function public.shein_pedir_por_venda(p_recadastro_id bigint, p_quem text default 'Ana')
returns public.shein_acao
language plpgsql
security definer
set search_path = public
as $$
declare
  v_dia date := (now() at time zone 'America/Sao_Paulo')::date;
  v_r public.shein_acao;
  v_nova public.shein_acao;
begin
  select * into v_r from shein_acao
   where id = p_recadastro_id and tipo = 'recadastrar' and status = 'executada' and resposta ? 'spu_novo';
  if not found then raise exception 'recadastro % não foi cadastrado', p_recadastro_id; end if;
  insert into shein_acao (dia, numero, tipo, spu_name, supplier_code, motivo, status, aprovado_por, aprovado_em, origem_id)
  values (v_dia, coalesce((select max(numero) from shein_acao where dia = v_dia), 0) + 1,
          'por_venda', v_r.resposta->>'spu_novo', v_r.supplier_code,
          jsonb_build_object('preco_cadastro', v_r.rascunho->'preco'->'cadastro',
                             'preco_venda', v_r.rascunho->'preco'->'venda', 'pedido_por', p_quem),
          'aprovada', p_quem, now(), v_r.id)
  returning * into v_nova;
  return v_nova;
end;
$$;

-- shein_pedir_volta da fase 2, agora com origem_id.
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
                          status, aprovado_por, aprovado_em, origem_id)
  values (v_dia, coalesce((select max(numero) from shein_acao where dia = v_dia), 0) + 1,
          'voltar_venda', v_ult.spu_name, v_ult.supplier_code, v_ult.skcs, v_ult.sku_codes,
          jsonb_build_object('desfaz', v_ult.id, 'pedido_por', p_quem), 'aprovada', p_quem, now(), v_ult.id)
  returning * into v_nova;
  return v_nova;
end;
$$;

revoke all on function public.shein_arred90(numeric) from public, anon, authenticated;
revoke all on function public.shein_preco_lancamento(text) from public, anon, authenticated;
revoke all on function public.shein_sugerir_kits(date) from public, anon, authenticated;
revoke all on function public.shein_propor_acoes(date) from public, anon, authenticated;
revoke all on function public.shein_aprovar(date, int[], boolean, text) from public, anon, authenticated;
revoke all on function public.shein_preparar_recadastro(bigint, text, text, numeric) from public, anon, authenticated;
revoke all on function public.shein_aprovar_rascunho(bigint, text) from public, anon, authenticated;
revoke all on function public.shein_montar_rascunhos(bigint[]) from public, anon, authenticated;
revoke all on function public.shein_resumo_dia(date) from public, anon, authenticated;
revoke all on function public.shein_pedir_volta(text, text) from public, anon, authenticated;
revoke all on function public.shein_pedir_por_venda(bigint, text) from public, anon, authenticated;
