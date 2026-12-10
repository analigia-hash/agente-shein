// Testes das regras puras do motor (sem banco, sem API).
// Rodar:  node --experimental-strip-types --test testes/   (ou: deno test testes/)
import { test } from "node:test";
import assert from "node:assert/strict";
import { dataDoCodigo, textoAtributo } from "../supabase/functions/shein-motor/catalogo.ts";
import { paraIso } from "../supabase/functions/shein-motor/shein.ts";
import { extrairTempos } from "../supabase/functions/shein-motor/envios.ts";
import { lerShein, montarIndice, resolverPeca } from "../supabase/functions/shein-motor/vendas/peca.ts";
import { candidatosDeEstampa, casarEstampa, montarIndiceDtf, textoDaEstampaShein } from "../supabase/functions/shein-motor/vendas/dtf.ts";

test("data embutida no código da SHEIN", () => {
  assert.equal(dataDoCodigo("sz2611301234", 2), "2026-11-30");
  assert.equal(dataDoCodigo("s261130abc", 1), "2026-11-30");
  assert.equal(dataDoCodigo("sz261340", 2), null); // mês 13
  assert.equal(dataDoCodigo("sz260231", 2), null); // 31/02
  assert.equal(dataDoCodigo(null, 2), null);
});

test("atributo de venda em vários formatos", () => {
  assert.equal(textoAtributo("Black"), "Black");
  assert.equal(textoAtributo({ attributeValueName: "Black" }), "Black");
  assert.equal(textoAtributo([{ attrValueName: "XL" }]), "XL");
  assert.equal(textoAtributo(null), null);
});

test("horários da SHEIN viram UTC", () => {
  assert.equal(paraIso("2026-08-13T00:06:03.000+0800"), "2026-08-12T16:06:03.000Z");
  assert.equal(paraIso("2026-08-13 00:06:03"), "2026-08-12T16:06:03.000Z");
  assert.equal(paraIso(1786550400), "2026-08-12T16:00:00.000Z");
  assert.equal(paraIso(""), null);
  assert.equal(paraIso("abc"), null);
});

test("extrai só campos de horário, inclusive dos pacotes", () => {
  const t = extrairTempos({ orderNo: "X", addTime: "2026-12-01 10:00:00", orderStatus: 4,
    packageWaybillList: [{ deliveryTime: "2026-12-02 09:00:00", waybillNo: "W" }] });
  assert.deepEqual(Object.keys(t).sort(), ["addTime", "pkg.deliveryTime"]);
  assert.equal(t["pkg.deliveryTime"], "2026-12-02T01:00:00.000Z");
});

test("estampa e DTF a partir do supplierCode", () => {
  assert.equal(textoDaEstampaShein("Cam- Urso Retro"), "Urso Retro");
  assert.deepEqual(candidatosDeEstampa("Urso Retro"), ["Urso Retro"]);
  assert.deepEqual(candidatosDeEstampa("lisa"), []);
  assert.deepEqual(candidatosDeEstampa("Kit 3 Surtos"), ["Surtos", "Surtos", "Surtos"]);
  assert.deepEqual(candidatosDeEstampa("Urso + Panda"), ["Urso", "Panda"]);
  const idx = montarIndiceDtf([{ alias: "urso retro", plataforma: "SHEIN", sku_id: 7 }], [{ id: 9, estampa: "PANDA", sku: "DTF PANDA" }]);
  assert.equal(casarEstampa("Urso Retro", idx), 7);
  assert.equal(casarEstampa("Panda", idx), 9);
  assert.equal(casarEstampa("Desconhecida", idx), null);
});

test("peça do estoque a partir do nome e variação SHEIN", () => {
  const idx = montarIndice(
    [{ tipo: "modelo", alias: "cam", valor: "CAMISETA PADRAO" }, { tipo: "cor", alias: "pto", valor: "Preto" }],
    [{ id: 1, modelo: "CAMISETA PADRAO", cor: "Preto", tamanho: "GG" }, { id: 2, modelo: "CAMISETA PADRAO", cor: "Marrom", tamanho: "GG" }],
  );
  const l = lerShein("Cam- livrai-me", "pto-GG");
  assert.equal(l.tipo, "ok");
  if (l.tipo !== "ok") return;
  const r = resolverPeca(l.pecas[0], idx);
  assert.equal(r.tipo, "achei");
  const kit = lerShein("Cam- Urso", "preto e marrom-GG");
  assert.equal(kit.tipo === "ok" && kit.pecas.length, 2);
});

test("cor e tamanho em português do supplierSku", async () => {
  const { lerSupplierSku } = await import("../supabase/functions/shein-motor/catalogo.ts");
  assert.deepEqual(lerSupplierSku("Cam - Sardine - Verde - G3"), { cor: "Verde", tamanho: "G3" });
  assert.equal(lerSupplierSku(""), null);
});

test("partialEdit agrupa SKUs por SKC e só manda sku_code + mall_state", async () => {
  const { montarEdicao } = await import("../supabase/functions/shein-acao/regras.ts");
  const c = montarEdicao("z1", [
    { skc_name: "sz1", sku_code: "A" }, { skc_name: "sz1", sku_code: "B" },
    { skc_name: "sz2", sku_code: "C" }, { skc_name: "sz1", sku_code: "A" },
  ], 2);
  assert.deepEqual(c, {
    spu_name: "z1",
    skc_list: [
      { skc_name: "sz1", sku_list: [{ sku_code: "A", mall_state: 2 }, { sku_code: "B", mall_state: 2 }] },
      { skc_name: "sz2", sku_list: [{ sku_code: "C", mall_state: 2 }] },
    ],
  });
});

test("estado de venda achado em qualquer nível do spu-info", async () => {
  const { estadosDeVenda } = await import("../supabase/functions/shein-acao/regras.ts");
  const info = { skcInfoList: [{ skcName: "sz1", skuInfoList: [{ skuCode: "A", mallState: 2 }, { skuCode: "X", mallState: 1 }] }] };
  assert.deepEqual(estadosDeVenda(info, ["A", "B"]), { A: 2, B: null });
});

test("cliente da SHEIN é o mesmo arquivo no motor e na shein-acao", async () => {
  const { readFileSync } = await import("node:fs");
  const a = readFileSync(new URL("../supabase/functions/shein-motor/shein.ts", import.meta.url), "utf8");
  const b = readFileSync(new URL("../supabase/functions/shein-acao/shein.ts", import.meta.url), "utf8");
  assert.equal(a, b);
});
