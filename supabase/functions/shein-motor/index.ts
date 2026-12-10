// shein-motor — Agente SHEIN Bilhan, fase 1.
//
// Roda sozinho (pg_cron) e deixa pronto em tabelas o que o agente vai usar:
//   1. foto diária do catálogo        -> shein_catalogo_dia
//   2. custo por SKU + alertas        -> shein_custo_sku, shein_alerta_custo
//   3. regra dos 60 dias sem venda    -> shein_parados (por SKC e por SPU)
//   4. horário de envio dos pedidos   -> shein_pedido_envio (+ view shein_envio_taxa_dia)
//   5. propostas do dia (fase 2)      -> shein_acao (status 'proposta', esperando a Ana)
//
// NADA AQUI ALTERA A LOJA. Só lê a API da SHEIN e grava no Supabase.
//
// Corpo (POST):
//   { "acao": "diario" }                 catálogo -> custos -> parados (cron da manhã)
//   { "acao": "envios", "dias": 10 }     pedidos dos últimos N dias (máx. 30)
//   { "acao": "catalogo" | "custos" | "parados", "dia": "AAAA-MM-DD" }  um passo só
//   { "acao": "amostra" }                1 página do catálogo e 1 pedido, crus, para conferir campos
//   { "esperar": true }                  responde só no fim (padrão: responde na hora e segue em segundo plano)
//
// Cada rodada fica registrada em shein_motor_execucao.

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { abrirShein, fmt8 } from "./shein.ts";
import { lerCatalogo } from "./catalogo.ts";
import { calcularCustos, gravarDoDia } from "./custos.ts";
import { coletarEnvios } from "./envios.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (o: unknown, s = 200) =>
  new Response(JSON.stringify(o, null, 2), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

/** Hoje em Brasília (sem horário de verão desde 2019). */
const hojeBRT = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);

async function passoCatalogo(db: any, dia: string) {
  const api = await abrirShein(db);
  try {
    const r = await lerCatalogo(api, dia);
    if (r.linhas.length === 0) throw new Error("catálogo veio vazio: nada gravado (a foto anterior fica)");
    await gravarDoDia(db, "shein_catalogo_dia", dia, r.linhas);
    const skcsNaVitrine = new Set(r.linhas.filter((l) => l.skc_shelf_status === 1).map((l) => l.skc_name)).size;
    return { skus: r.linhas.length, spus: r.spus, skcs: r.skcs, skcs_na_vitrine: skcsNaVitrine, paginas: r.paginas, total_informado: r.total, chamadas: api.chamadas() };
  } finally { api.fechar(); }
}

async function passoParados(db: any, dia: string) {
  const { data, error } = await db.rpc("shein_calcular_parados", { p_dia: dia });
  if (error) throw new Error(`shein_calcular_parados: ${error.message}`);
  return data;
}

async function passoEnvios(db: any, dias: number) {
  const api = await abrirShein(db);
  try { return { ...(await coletarEnvios(api, db, dias)), chamadas: api.chamadas() }; }
  finally { api.fechar(); }
}

async function amostra(db: any) {
  const api = await abrirShein(db);
  try {
    const cat = await api.call("/open-api/goods/searchProduct", { pageNum: 1, pageSize: 1, skcShelfStatus: 1 });
    const fim = Date.now();
    const lst = await api.call("/open-api/order/order-list", { queryType: 1, startTime: fmt8(fim - 47 * 3600e3), endTime: fmt8(fim), page: 1, pageSize: 30 });
    const no = lst.info?.orderList?.find((o: any) => Number(o.orderStatus) >= 3)?.orderNo ?? lst.info?.orderList?.[0]?.orderNo;
    const det = no ? await api.call("/open-api/order/order-detail", { orderNoList: [no] }) : null;
    return { catalogo: cat.info, pedido: det?.info?.[0] ?? null };
  } finally { api.fechar(); }
}

async function executar(db: any, acao: string, p: any) {
  const dia: string = p.dia ?? hojeBRT();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) throw new Error("dia inválido (AAAA-MM-DD)");
  switch (acao) {
    case "diario": {
      const resumo: Record<string, unknown> = { dia };
      resumo.catalogo = await passoCatalogo(db, dia);
      // custos e parados dependem só do banco: um falhar não derruba o outro
      try { resumo.custos = await calcularCustos(db, dia); } catch (e) { resumo.custos = { erro: String(e) }; }
      try { resumo.parados = await passoParados(db, dia); } catch (e) { resumo.parados = { erro: String(e) }; }
      // fase 2: deixa as propostas do dia prontas para a mensagem das 9h (só grava no banco)
      if (!(resumo.parados as any)?.erro) {
        const { data, error } = await db.rpc("shein_propor_acoes", { p_dia: dia });
        resumo.propostas = error ? { erro: error.message } : data;
      }
      const erros = ["custos", "parados", "propostas"].filter((k) => (resumo[k] as any)?.erro);
      if (erros.length) throw Object.assign(new Error(`falhou: ${erros.join(", ")}`), { resumo });
      return resumo;
    }
    case "catalogo": return { dia, catalogo: await passoCatalogo(db, dia) };
    case "custos":   return { dia, custos: await calcularCustos(db, dia) };
    case "parados":  return { dia, parados: await passoParados(db, dia) };
    case "envios":   return { envios: await passoEnvios(db, Math.min(Math.max(Number(p.dias) || 10, 1), 30)) };
    default: throw new Error(`ação desconhecida: ${acao}`);
  }
}

async function registrar(db: any, acao: string, p: any) {
  const { data: ex } = await db.from("shein_motor_execucao").insert({ acao, resumo: { pedido: p } }).select("id").single();
  try {
    const resumo = await executar(db, acao, p);
    await db.from("shein_motor_execucao").update({ ok: true, resumo, concluido_em: new Date().toISOString() }).eq("id", ex?.id);
    return { ok: true, execucao: ex?.id, ...resumo };
  } catch (e) {
    const erro = String((e as any)?.message ?? e).slice(0, 1000);
    await db.from("shein_motor_execucao").update({ ok: false, erro, resumo: (e as any)?.resumo ?? null, concluido_em: new Date().toISOString() }).eq("id", ex?.id);
    return { ok: false, execucao: ex?.id, erro };
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  let p: any = {};
  try { p = await req.json(); } catch (_) { /* sem corpo */ }
  const acao = String(p.acao ?? "diario");
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  try {
    if (acao === "amostra") {
      // traz pedido cru (dados de cliente): só com a chave de serviço
      const chave = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
      if (chave !== Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")) return json({ ok: false, erro: "amostra exige a chave de serviço" }, 403);
      return json({ ok: true, ...(await amostra(db)) });
    }
    if (p.esperar) return json(await registrar(db, acao, p));
    (globalThis as any).EdgeRuntime?.waitUntil(registrar(db, acao, p));
    return json({ ok: true, iniciado: acao, acompanhe: "shein_motor_execucao" });
  } catch (e) {
    return json({ ok: false, erro: String(e) }, 500);
  }
});
