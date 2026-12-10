// shein-acao — Agente SHEIN Bilhan, fase 2: executa na loja o que a Ana aprovou.
//
// É a ÚNICA função do agente que escreve na SHEIN, e só faz duas coisas:
//   tirar_venda   põe todos os SKUs do produto em mall_state 2 (fora de venda)
//   voltar_venda  põe de volta em mall_state 1 (desfaz uma retirada)
// pelo /open-api/goods/product/partialEdit, o mesmo caminho que a skill
// cadastrar-shein usa para colocar à venda.
//
// Ela só age em linha de shein_acao com status 'aprovada'. Quem aprova é a Ana,
// pelo plugin no Cowork (função shein_aprovar). A tabela não tem policy para
// anon/authenticated, então a chave pública não consegue aprovar nada: o máximo
// que ela faz aqui é pedir para executar o que já foi aprovado.
//
// Corpo (POST):
//   { "acao": "executar" }          executa as aprovadas (até 20 por chamada)
//   { "acao": "executar", "ids": [12, 13] }   só essas
//
// Antes de tirar, confere de novo: o produto continua parado no cálculo mais
// recente e não entrou em campanha. Se mudou, não mexe e registra o motivo.

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { abrirShein, type Shein } from "./shein.ts";
import { estadosDeVenda, montarEdicao, type SkuDoSkc } from "./regras.ts";

const PARTIAL_EDIT = "/open-api/goods/product/partialEdit";
const SPU_INFO = "/open-api/goods/spu-info";
// leitura + o único endpoint de escrita
const PERMITIDOS = new Set([SPU_INFO, PARTIAL_EDIT]);
const MAX_POR_CHAMADA = 20;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (o: unknown, s = 200) =>
  new Response(JSON.stringify(o, null, 2), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Confere se ainda faz sentido tirar o produto. Devolve o motivo para não tirar, ou null. */
async function motivoParaNaoTirar(db: any, spu: string): Promise<string | null> {
  const { data: p } = await db.from("shein_parados")
    .select("dia, situacao, trava_vitrine, ultima_venda")
    .eq("nivel", "spu").eq("chave", spu)
    .order("dia", { ascending: false }).limit(1).maybeSingle();
  if (!p) return "produto não está mais no cálculo dos parados (saiu do catálogo?)";
  if (p.situacao !== "parado") return `no cálculo de ${p.dia} o produto está "${p.situacao}"`;
  if (p.trava_vitrine) return "produto entrou em campanha (trava de vitrine)";
  return null;
}

/** SKUs de cada SKC, pela foto do catálogo do dia da proposta, limitados aos SKUs da ação. */
async function skusPorSkc(db: any, acao: any): Promise<SkuDoSkc[]> {
  const { data, error } = await db.from("shein_catalogo_dia")
    .select("skc_name, sku_code")
    .eq("spu_name", acao.spu_name)
    .in("sku_code", acao.sku_codes ?? [])
    .order("dia", { ascending: false });
  if (error) throw new Error(`catálogo: ${error.message}`);
  const vistos = new Set<string>();
  const out: SkuDoSkc[] = [];
  for (const r of data ?? []) {
    if (vistos.has(r.sku_code)) continue;
    vistos.add(r.sku_code);
    out.push({ skc_name: r.skc_name, sku_code: r.sku_code });
  }
  return out;
}

async function executarUma(db: any, api: Shein, acao: any) {
  const mall = acao.tipo === "tirar_venda" ? 2 : 1;

  if (acao.tipo === "tirar_venda") {
    const nao = await motivoParaNaoTirar(db, acao.spu_name);
    if (nao) return { status: "erro", erro: `não tirei: ${nao}` };
  }

  const skus = await skusPorSkc(db, acao);
  if (skus.length === 0) return { status: "erro", erro: "não achei os SKUs do produto no catálogo" };

  const corpo = montarEdicao(acao.spu_name, skus, mall);
  const resp = await api.call(PARTIAL_EDIT, corpo);

  // A edição abre uma revisão nova; o estado leva alguns segundos para aparecer.
  let conferido: Record<string, number | null> = {};
  for (const espera of [4000, 8000]) {
    await dormir(espera);
    try {
      const info = await api.call(SPU_INFO, { spuName: acao.spu_name, languageList: ["pt-br"] });
      conferido = estadosDeVenda(info?.info, skus.map((s) => s.sku_code));
      if (Object.values(conferido).every((v) => v === mall)) break;
    } catch (e) {
      conferido = { erro_conferencia: null };
      console.error("spu-info", e);
    }
  }
  const certos = Object.values(conferido).filter((v) => v === mall).length;
  return {
    status: "executada",
    resposta: { pedido: { skcs: corpo.skc_list.length, skus: skus.length, mall_state: mall },
                shein: resp?.info ?? resp, conferido: { certos, de: skus.length, estados: conferido } },
  };
}

async function executar(db: any, ids?: number[]) {
  let q = db.from("shein_acao").select("*").eq("status", "aprovada").order("id").limit(MAX_POR_CHAMADA);
  if (ids?.length) q = q.in("id", ids);
  const { data: fila, error } = await q;
  if (error) throw new Error(`shein_acao: ${error.message}`);
  if (!fila?.length) return { executadas: 0, resultados: [] };

  const api = await abrirShein(db, PERMITIDOS);
  const resultados: unknown[] = [];
  try {
    for (const a of fila) {
      // pega a linha para si: se outra chamada já pegou, pula
      const { data: peguei } = await db.from("shein_acao")
        .update({ status: "executando" }).eq("id", a.id).eq("status", "aprovada").select("id");
      if (!peguei?.length) continue;

      let r: any;
      try { r = await executarUma(db, api, a); }
      catch (e) { r = { status: "erro", erro: String((e as any)?.message ?? e).slice(0, 1000) }; }

      await db.from("shein_acao").update({
        status: r.status, erro: r.erro ?? null, resposta: r.resposta ?? null,
        executado_em: new Date().toISOString(),
      }).eq("id", a.id);
      resultados.push({ id: a.id, numero: a.numero, produto: a.supplier_code, tipo: a.tipo, ...r });
    }
  } finally { api.fechar(); }
  return { executadas: resultados.filter((r: any) => r.status === "executada").length, resultados, chamadas: api.chamadas() };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  let p: any = {};
  try { p = await req.json(); } catch (_) { /* sem corpo */ }
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  try {
    if ((p.acao ?? "executar") !== "executar") return json({ ok: false, erro: "ação desconhecida" }, 400);
    const ids = Array.isArray(p.ids) ? p.ids.map(Number).filter(Number.isFinite) : undefined;
    return json({ ok: true, ...(await executar(db, ids)) });
  } catch (e) {
    return json({ ok: false, erro: String((e as any)?.message ?? e) }, 500);
  }
});
