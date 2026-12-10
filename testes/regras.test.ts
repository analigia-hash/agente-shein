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

// ------------------------------------------------------------------ fase 3: recadastro
import { acharSpuName, arred90, montarRecadastro, skuParte, trocarImagens } from "../supabase/functions/shein-acao/regras.ts";

const tam = (id: number, nome: string) => ({ attributeId: 87, attributeValueId: id,
  attributeValueMultiList: [{ language: "pt-br", attributeValueName: nome }] });
const SPU_ANTIGO = {
  spuName: "z2608040248464259", categoryId: 15715, productTypeId: 11360, supplierCode: "Cam- coracao",
  productMultiDescList: [{ language: "pt-br", productDesc: "Camiseta de algodão" }],
  productAttributeInfoList: [
    { attributeId: 160, attributeValueId: 1001 },
    { attributeId: 27, attributeValueId: 501 },
    { attributeId: 87, attributeValueId: 11 },
    { attributeId: 999, attributeValueId: null, attributeValue: "texto livre" },
  ],
  dimensionAttributeInfoList: [
    { attributeId: 20, attributeMultiList: [{ language: "pt-br", attributeName: "Busto" }],
      dimensionAttributeAdditionList: [{ additionValue: "51", relateSaleAttributeId: 87, relateSaleAttributeValueId: 11 }] },
    { attributeId: 55, dimensionAttributeAdditionList: [{ additionValue: "66", relateSaleAttributeId: 87, relateSaleAttributeValueId: 11 }] },
  ],
  skcInfoList: [
    { skcName: "sz1", attributeId: 27, attributeValueId: 501, supplierCode: "Cam- coracao",
      attributeValueMultiList: [{ language: "pt-br", attributeValueName: "Off White" }],
      skcImageInfoList: [
        { sort: 1, imageUrl: "https://img/velha-capa.jpg", imageType: "MAIN" },
        { sort: 2, imageUrl: "https://img/d1.jpg", imageType: "DETAIL" },
        { sort: 3, imageUrl: "https://img/d2.jpg", imageType: "DETAIL" },
        { sort: 4, imageUrl: "https://img/q.jpg", imageType: "SQUARE" },
        { sort: 5, imageUrl: "https://img/p.jpg", imageType: "PIECE" },
      ],
      skuInfoList: [
        { skuCode: "I1", weight: 220, width: "11.00", height: "5.00", length: "20.00", saleAttributeList: [tam(11, "P")] },
        { skuCode: "I2", weight: 220, saleAttributeList: [tam(12, "G1")] },
      ] },
    { skcName: "sz2", attributeId: 27, attributeValueId: 502, supplierCode: "Cam- coracao",
      attributeValueMultiList: [{ language: "pt-br", attributeValueName: "Preto" }],
      skcImageInfoList: [{ sort: 1, imageUrl: "https://img/preto.jpg", imageType: "MAIN" }],
      skuInfoList: [{ skuCode: "I3", weight: 220, saleAttributeList: [tam(11, "P")] }] },
  ],
};
const OPC = { nome: "Camiseta Feminina Coração Algodão Básica", capaUrl: "https://img/capa-nova.png",
  precoCadastro: 35.9, sufixo: "R1", estoquePorSku: { I1: 50 } };

test("arred90 e skuParte", () => {
  assert.equal(arred90(29.2), 29.9);
  assert.equal(arred90(29.9), 29.9);
  assert.equal(arred90(30.01), 30.9);
  assert.equal(skuParte("Cam- coração"), "CAMCORACAO");
});

test("recadastro: cadastro novo, fora de venda, com a capa nova", () => {
  const r = montarRecadastro(SPU_ANTIGO, OPC);
  const c = r.corpo;
  assert.equal(c.spu_name, undefined);
  assert.equal(c.category_id, 15715);
  assert.equal(c.supplier_code, "Cam- coracao");
  assert.deepEqual(c.multi_language_name_list, [{ language: "pt-br", name: OPC.nome }]);
  assert.equal(r.cores, 2);
  assert.equal(r.skus, 3);
  // cor e tamanho saem dos atributos comuns
  assert.deepEqual(c.product_attribute_list.map((a: any) => a.attribute_id), [160, 999]);
  assert.equal(c.product_attribute_list[1].attribute_extra_value, "texto livre");
  for (const skc of c.skc_list) for (const sku of skc.sku_list) {
    assert.equal(sku.mall_state, 2);
    assert.equal(sku.sku_code, undefined);
    assert.equal(sku.price_info_list[0].base_price, 35.9);
  }
  const im1 = c.skc_list[0].image_info.image_info_list;
  assert.deepEqual(im1.filter((i: any) => i.image_type === 1).map((i: any) => i.image_url), ["https://img/capa-nova.png"]);
  assert.deepEqual(im1.filter((i: any) => i.image_type === 5).map((i: any) => i.image_url), ["https://img/capa-nova.png"]);
  assert.deepEqual(im1.filter((i: any) => i.image_type === 2).map((i: any) => i.image_sort), [1, 2]);
  assert.ok(!r.imagens.includes("https://img/velha-capa.jpg"));
  // cor sem quadrada nem amostra: usa a principal nos dois
  const im2 = c.skc_list[1].image_info.image_info_list;
  for (const t of [1, 5, 6]) assert.equal(im2.filter((i: any) => i.image_type === t).length, 1);
});

test("recadastro: supplier_sku novo, estoque e busto em circunferência", () => {
  const r = montarRecadastro(SPU_ANTIGO, OPC);
  assert.deepEqual(r.supplierSkus, ["CAMCORACAO-OFFWHITE-P-R1", "CAMCORACAO-OFFWHITE-G1-R1", "CAMCORACAO-PRETO-P-R1"]);
  const skus = r.corpo.skc_list[0].sku_list;
  assert.equal(skus[0].stock_info_list[0].inventory_num, 50);
  assert.equal(skus[1].stock_info_list[0].inventory_num, 200);
  assert.equal(skus[0].length, "20.00");
  const busto = r.corpo.size_attribute_list.find((s: any) => s.attribute_id === 20);
  assert.equal(busto.attribute_extra_value, "102");
  assert.equal(r.corpo.size_attribute_list.find((s: any) => s.attribute_id === 55).attribute_extra_value, "66");
  assert.ok(r.avisos.some((a) => a.includes("102")));
});

test("recadastro: troca de imagens e spu novo na resposta", () => {
  const r = montarRecadastro(SPU_ANTIGO, OPC);
  const mapa = Object.fromEntries(r.imagens.map((u) => [u, u.replace("https://img/", "https://shein/")]));
  const c = trocarImagens(r.corpo, mapa);
  assert.ok(c.skc_list.every((s: any) => s.image_info.image_info_list.every((i: any) => i.image_url.startsWith("https://shein/"))));
  assert.ok(r.corpo.skc_list[0].image_info.image_info_list[0].image_url.startsWith("https://img/")); // não mexe no original
  assert.throws(() => trocarImagens(r.corpo, {}));
  assert.equal(acharSpuName({ success: true, skc_list: [{ skc_name: "s1" }], spu_name: "z26NOVO" }), "z26NOVO");
  assert.equal(acharSpuName({ success: true }), null);
});
