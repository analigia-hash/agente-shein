-- Crons do motor SHEIN (pg_cron roda em UTC; Brasília = UTC-3).
-- Mesmo padrão dos outros crons do projeto: net.http_post com a chave anon.
-- Troque <ANON_KEY> pela chave anon do projeto antes de aplicar.

select cron.unschedule(jobid) from cron.job
 where jobname in ('shein-motor-diario', 'shein-motor-envios-manha', 'shein-motor-envios-tarde');

-- 08:30 de Brasília: catálogo -> custos -> parados
select cron.schedule('shein-motor-diario', '30 11 * * *', $$
  select net.http_post(
    url := 'https://nhhagrnemdhoollkhbma.supabase.co/functions/v1/shein-motor',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer <ANON_KEY>'),
    body := '{"acao": "diario"}'::jsonb,
    timeout_milliseconds := 30000
  );
$$);

-- 08:30 de Brasília: horários de envio dos últimos 10 dias
select cron.schedule('shein-motor-envios-manha', '30 11 * * *', $$
  select net.http_post(
    url := 'https://nhhagrnemdhoollkhbma.supabase.co/functions/v1/shein-motor',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer <ANON_KEY>'),
    body := '{"acao": "envios", "dias": 10}'::jsonb,
    timeout_milliseconds := 30000
  );
$$);

-- 18:30 de Brasília: horários de envio dos últimos 10 dias (depois da coleta do ponto)
select cron.schedule('shein-motor-envios-tarde', '30 21 * * *', $$
  select net.http_post(
    url := 'https://nhhagrnemdhoollkhbma.supabase.co/functions/v1/shein-motor',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer <ANON_KEY>'),
    body := '{"acao": "envios", "dias": 10}'::jsonb,
    timeout_milliseconds := 30000
  );
$$);
