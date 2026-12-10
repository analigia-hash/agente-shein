-- Fase 3: fotos do anúncio antigo, para o plugin gerar a capa nova a partir da capa atual.
-- Só leitura: pede o spu-info pelo shein-proxy; a resposta fica em net._http_response.
-- (A correção dos campos de preço do rascunho, venda/cadastro, já está no arquivo da fase 3.)
create or replace function public.shein_fotos_anuncio(p_spu text)
returns bigint
language sql
security definer
set search_path = public, extensions
as $$
  select net.http_post(
    url     := 'https://nhhagrnemdhoollkhbma.supabase.co/functions/v1/shein-proxy',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer <ANON_KEY>'),
    body    := jsonb_build_object('action', 'call', 'path', '/open-api/goods/spu-info',
                                  'body', jsonb_build_object('spuName', p_spu, 'languageList', jsonb_build_array('pt-br'))),
    timeout_milliseconds := 60000
  );
$$;
revoke execute on function public.shein_fotos_anuncio(text) from public, anon, authenticated;
