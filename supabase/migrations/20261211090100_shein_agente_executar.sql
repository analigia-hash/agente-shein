-- Agente SHEIN — dispara a shein-acao para executar o que a Ana aprovou.
-- O plugin do Cowork chama:  select shein_executar_aprovadas();
-- e depois lê o resultado em shein_acao (status executada / erro).
--
-- <ANON_KEY> é a chave pública do projeto (a mesma dos crons); troque ao aplicar.
-- A chave pública não aprova nada: a shein-acao só age em linha 'aprovada', e
-- só quem tem acesso ao banco (o plugin, pela conexão do Supabase) aprova.

create or replace function public.shein_executar_aprovadas(p_ids bigint[] default null)
returns bigint
language sql
security definer
set search_path = public, extensions
as $$
  select net.http_post(
    url     := 'https://nhhagrnemdhoollkhbma.supabase.co/functions/v1/shein-acao',
    headers := jsonb_build_object('Content-Type', 'application/json',
                                  'Authorization', 'Bearer <ANON_KEY>'),
    body    := jsonb_build_object('acao', 'executar', 'ids', coalesce(to_jsonb(p_ids), '[]'::jsonb)),
    timeout_milliseconds := 150000
  );
$$;
revoke all on function public.shein_executar_aprovadas(bigint[]) from public, anon, authenticated;
