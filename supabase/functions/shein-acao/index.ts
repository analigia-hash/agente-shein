// shein-acao — Agente SHEIN Bilhan, fases 2 e 3: executa na loja o que a Ana aprovou.
//
// É a ÚNICA função do agente que escreve na SHEIN, e só faz isto:
//   tirar_venda   põe todos os SKUs do produto em mall_state 2 (fora de venda)
//   voltar_venda  põe de volta em mall_state 1 (desfaz uma retirada)
//   recadastrar   cria um anúncio NOVO, fora de venda, a partir do antigo,
//                 com capa nova, título novo e preço de lançamento
//   por_venda     põe o anúncio novo à venda (mall_state 1)
// pelo partialEdit / publishOrEdit, os mesmos caminhos da skill cadastrar-shein.
//
// O recadastro tem duas aprovações: a Ana aprova a ideia (status 'preparando'),
// o plugin gera a capa e manda nome + capa (shein_preparar_recadastro), esta
// função monta o rascunho SEM escrever nada na loja ({"acao":"rascunho"}), a Ana
// vê o rascunho e aprova (shein_aprovar_rascunho → 'aprovada'), e só então o
// "executar" cria o anúncio.
//
// Ela só age em linha de shein_acao com status 'aprovada'. Quem aprova é a Ana,
// pelo plugin no Cowork (função shein_aprovar). A tabela não tem policy para
// anon/authenticated, então a chave pública não consegue aprovar nada: o máximo
// que ela faz aqui é pedir para executar o que já foi aprovado.
//
// Corpo (POST):
//   { "acao": "executar" }          executa as aprovadas (até 20 por chamada)
//   { "acao": "executar", "ids": [12, 13] }   só essas
//   { "acao": "rascunho", "ids": [14] }       monta o rascunho dos recadastros (não escreve)
//
// Antes de tirar, confere de novo: o produto continua parado no cálculo mais
// recente e não entrou em campanha. Se mudou, não mexe e registra o motivo.

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { abrirShein, type Shein } from "./shein.ts";
import {
  acharSpuName, arred90, estadosDeVenda, montarEdicao, montarRecadastro, trocarImagens, type SkuDoSkc,
} from "./regras.ts";

const PARTIAL_EDIT = "/open-api/goods/product/partialEdit";
const PUBLICAR = "/open-api/goods/product/publishOrEdit";
const SPU_INFO = "/open-api/goods/spu-info";
const CONVERTER_IMAGEM = "/open-api/goods/transform-pic";
const SKU_REPETIDO = "/open-api/goods/product/check-supplierSku-repeated";
const COTA = "/open-api/goods-publish-quotas/detail";
// leitura + os dois endpoints de escrita (transform-pic só converte link de foto)
const PERMITIDOS = new Set([SPU_INFO, PARTIAL_EDIT, PUBLICAR, CONVERTER_IMAGEM, SKU_REPETIDO, COTA]);
const SO_RASCUNHO = new Set([SPU_INFO, SKU_REPETIDO, COTA]);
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

// ------------------------------------------------------------------ recadastro

const spuInfo = async (api: Shein, spu: string) => {
  const r = await api.call(SPU_INFO, { spuName: spu, languageList: ["pt-br"] });
  if (!r?.info?.skcInfoList) throw new Error(`spu-info de ${spu} veio vazio`);
  return r.info;
};

async function cota(api: Shein) {
  const r = await api.call(COTA, {});
  return { livre: Number(r?.info?.availableQuota ?? NaN), total: Number(r?.info?.totalQuota ?? NaN) };
}

/** Preço do anúncio novo: o do banco, ou o que a Ana pediu (nunca abaixo do mínimo). */
async function precoDoRecadastro(db: any, acao: any) {
  const { data: p, error } = await db.rpc("shein_preco_lancamento", { p_spu: acao.spu_name });
  if (error) throw new Error(`preço: ${error.message}`);
  if (!p?.ok) return { ok: false, motivo: p?.motivo ?? "sem custo para calcular o preço", calculo: p };
  const pedido = Number(acao.entrada?.preco_venda);
  if (Number.isFinite(pedido) && pedido > 0) {
    if (pedido < Number(p.minimo)) {
      return { ok: false, motivo: `R$ ${pedido.toFixed(2)} fica abaixo do mínimo de R$ ${Number(p.minimo).toFixed(2)}`, calculo: p };
    }
    const fator = Number(p.preco_cadastro) / Number(p.preco_venda) || 1.2;
    return { ok: true, venda: pedido, cadastro: arred90(pedido * fator), calculo: p, escolhido_pela_ana: true };
  }
  return { ok: true, venda: Number(p.preco_venda), cadastro: Number(p.preco_cadastro), calculo: p };
}

/** Estoque declarado de cada SKU antigo (último dia do catálogo). */
async function estoqueAntigo(db: any, spu: string): Promise<Record<string, number>> {
  const { data } = await db.from("shein_catalogo_dia").select("sku_code, estoque, dia")
    .eq("spu_name", spu).order("dia", { ascending: false }).limit(500);
  const out: Record<string, number> = {};
  for (const r of data ?? []) if (!(r.sku_code in out) && r.estoque != null) out[r.sku_code] = Number(r.estoque);
  return out;
}

/** Monta o rascunho de um recadastro. Só lê na SHEIN. */
async function montarRascunho(db: any, api: Shein, acao: any) {
  const e = acao.entrada ?? {};
  if (!e.capa_url || !e.nome) return { ok: false, erro: "falta a capa nova ou o título (shein_preparar_recadastro)" };

  const preco = await precoDoRecadastro(db, acao);
  if (!preco.ok) return { ok: false, erro: preco.motivo, preco };

  const info = await spuInfo(api, acao.spu_name);
  const estoque = await estoqueAntigo(db, acao.spu_name);

  // sufixo R1..R9: o primeiro em que nenhum supplier_sku já existe na loja
  let rec: ReturnType<typeof montarRecadastro> | null = null;
  for (let n = 1; n <= 9 && !rec; n++) {
    const tentativa = montarRecadastro(info, {
      nome: e.nome, capaUrl: e.capa_url, precoCadastro: preco.cadastro!, sufixo: `R${n}`,
      estoquePorSku: estoque, estoquePadrao: 200,
    });
    const r = await api.call(SKU_REPETIDO, { supplierSkuList: tentativa.supplierSkus });
    const lista = Array.isArray(r?.info) ? r.info : [];
    if (!lista.some((x: any) => x?.repeated === true)) rec = tentativa;
  }
  if (!rec) return { ok: false, erro: "os códigos R1 a R9 já existem na loja" };

  const c = await cota(api);
  const avisos = [...rec.avisos];
  if (preco.calculo?.custo_estimado) avisos.push("custo estimado: há SKU sem vínculo com a peça");
  if (Number.isFinite(c.livre) && c.livre < rec.cores) avisos.push(`cota: ${c.livre} livre, precisa de ${rec.cores}`);
  return {
    ok: !(Number.isFinite(c.livre) && c.livre < rec.cores),
    corpo: rec.corpo,
    resumo: { titulo: e.nome, capa: e.capa_url, cores: rec.cores, skus: rec.skus,
              supplier_skus: rec.supplierSkus, imagens: rec.imagens.length },
    preco: { venda: preco.venda, cadastro: preco.cadastro, minimo: preco.calculo?.minimo,
             custo: preco.calculo?.custo, custo_estimado: preco.calculo?.custo_estimado ?? false,
             escolhido_pela_ana: preco.escolhido_pela_ana ?? false },
    cota: { livre: c.livre, total: c.total, gasta: rec.cores },
    avisos,
    montado_em: new Date().toISOString(),
  };
}

async function rascunhos(db: any, ids?: number[]) {
  let q = db.from("shein_acao").select("*").eq("tipo", "recadastrar")
    .in("status", ["preparando", "rascunho"]).not("entrada", "is", null).order("id").limit(MAX_POR_CHAMADA);
  if (ids?.length) q = q.in("id", ids);
  const { data: fila, error } = await q;
  if (error) throw new Error(`shein_acao: ${error.message}`);
  if (!fila?.length) return { montados: 0, resultados: [] };

  const api = await abrirShein(db, SO_RASCUNHO);
  const resultados: unknown[] = [];
  try {
    for (const a of fila) {
      let r: any;
      try { r = await montarRascunho(db, api, a); }
      catch (e) { r = { ok: false, erro: String((e as any)?.message ?? e).slice(0, 1000) }; }
      await db.from("shein_acao").update({ status: "rascunho", rascunho: r })
        .eq("id", a.id).in("status", ["preparando", "rascunho"]);
      const { corpo: _c, ...curto } = r;
      resultados.push({ id: a.id, numero: a.numero, produto: a.supplier_code, ...curto });
    }
  } finally { api.fechar(); }
  return { montados: resultados.filter((r: any) => r.ok).length, resultados, chamadas: api.chamadas() };
}

/** Cria o anúncio novo, fora de venda, com o corpo do rascunho aprovado. */
async function recadastrar(api: Shein, acao: any) {
  const rasc = acao.rascunho;
  if (!rasc?.ok || !rasc?.corpo) return { status: "erro", erro: "sem rascunho aprovado" };

  const c = await cota(api);
  const gasta = rasc.corpo.skc_list.length;
  if (Number.isFinite(c.livre) && c.livre < gasta) return { status: "erro", erro: `cota: ${c.livre} livre, precisa de ${gasta}` };

  // toda foto precisa ser link da SHEIN: converte (inclusive as do anúncio antigo)
  const urls = new Set<string>();
  const tipoDe: Record<string, number> = {};
  for (const skc of rasc.corpo.skc_list) for (const im of skc.image_info.image_info_list) {
    urls.add(im.image_url); tipoDe[im.image_url] ??= im.image_type;
  }
  const mapa: Record<string, string> = {};
  for (const url of urls) {
    const r = await api.call(CONVERTER_IMAGEM, { image_type: tipoDe[url] ?? 1, original_url: url });
    const novo = r?.info?.transformed;
    if (!novo) return { status: "erro", erro: `não converti a foto ${url}: ${r?.info?.failure_reason ?? r?.msg ?? "sem motivo"}` };
    mapa[url] = novo;
  }
  const corpo = trocarImagens(rasc.corpo, mapa);
  const r = await api.call(PUBLICAR, corpo);
  const info = r?.info ?? {};
  if (info.success !== true) {
    return { status: "erro", erro: "a SHEIN recusou o cadastro",
             resposta: { shein: info, pre_valid_result: info.pre_valid_result ?? null, code: r?.code, msg: r?.msg } };
  }
  const novo = acharSpuName(info);
  return {
    status: "executada",
    resposta: { spu_novo: novo, shein: info, imagens_convertidas: Object.keys(mapa).length,
                cota_antes: c.livre, preco: rasc.preco },
  };
}

/** SKUs do anúncio novo: pelo catálogo, ou direto do spu-info (o catálogo pode ainda não ter). */
async function skusDoSpu(db: any, api: Shein, acao: any): Promise<SkuDoSkc[]> {
  if (acao.sku_codes?.length) {
    const doCatalogo = await skusPorSkc(db, acao);
    if (doCatalogo.length) return doCatalogo;
  }
  const info = await spuInfo(api, acao.spu_name);
  const out: SkuDoSkc[] = [];
  for (const skc of info.skcInfoList ?? []) {
    for (const sku of skc.skuInfoList ?? []) {
      if (skc.skcName && sku.skuCode) out.push({ skc_name: skc.skcName, sku_code: sku.skuCode });
    }
  }
  return out;
}

async function executarUma(db: any, api: Shein, acao: any) {
  if (acao.tipo === "recadastrar") return await recadastrar(api, acao);
  const mall = acao.tipo === "tirar_venda" ? 2 : 1;

  if (acao.tipo === "tirar_venda") {
    const nao = await motivoParaNaoTirar(db, acao.spu_name);
    if (nao) return { status: "erro", erro: `não tirei: ${nao}` };
  }

  const skus = acao.tipo === "por_venda" ? await skusDoSpu(db, api, acao) : await skusPorSkc(db, acao);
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
    const ids = Array.isArray(p.ids) ? p.ids.map(Number).filter(Number.isFinite) : undefined;
    const acao = p.acao ?? "executar";
    if (acao === "executar") return json({ ok: true, ...(await executar(db, ids)) });
    if (acao === "rascunho") return json({ ok: true, ...(await rascunhos(db, ids)) });
    return json({ ok: false, erro: "ação desconhecida" }, 400);
  } catch (e) {
    return json({ ok: false, erro: String((e as any)?.message ?? e) }, 500);
  }
});
