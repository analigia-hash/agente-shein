// Regras puras da shein-acao (sem rede), testadas em testes/regras.test.ts.

export type SkuDoSkc = { skc_name: string; sku_code: string };

/**
 * Corpo do partialEdit para mudar o mall_state de todos os SKUs de um produto.
 * Só o sku_code e o campo que muda: mandando supplier_sku a SHEIN entende SKU
 * novo e cobra o corpo inteiro (ver api-shein.md da skill cadastrar-shein).
 */
export function montarEdicao(spuName: string, skus: SkuDoSkc[], mallState: 1 | 2) {
  const porSkc = new Map<string, string[]>();
  for (const s of skus) {
    if (!s.skc_name || !s.sku_code) continue;
    const l = porSkc.get(s.skc_name) ?? [];
    if (!l.includes(s.sku_code)) l.push(s.sku_code);
    porSkc.set(s.skc_name, l);
  }
  return {
    spu_name: spuName,
    skc_list: [...porSkc].map(([skc_name, codes]) => ({
      skc_name,
      sku_list: codes.map((sku_code) => ({ sku_code, mall_state: mallState })),
    })),
  };
}

/**
 * Procura, em qualquer profundidade da resposta do spu-info, os SKUs pedidos e
 * o mallState de cada um. SKU não encontrado fica null.
 */
export function estadosDeVenda(info: unknown, codes: string[]): Record<string, number | null> {
  const out: Record<string, number | null> = Object.fromEntries(codes.map((c) => [c, null]));
  const andar = (o: unknown) => {
    if (Array.isArray(o)) { o.forEach(andar); return; }
    if (!o || typeof o !== "object") return;
    const r = o as Record<string, unknown>;
    const code = r.skuCode ?? r.sku_code;
    const ms = r.mallState ?? r.mall_state;
    if (typeof code === "string" && code in out && ms !== undefined && ms !== null) out[code] = Number(ms);
    Object.values(r).forEach(andar);
  };
  andar(info);
  return out;
}

// ------------------------------------------------------------------ recadastro

/** Igual ao sku_parte da skill cadastrar-shein: sem acento, só letras e números, maiúsculo. */
export function skuParte(texto: unknown): string {
  return String(texto ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9]+/g, "").toUpperCase();
}

/** Menor preço terminado em ,90 que seja >= p (igual a shein_arred90 no banco). */
export const arred90 = (p: number) => Math.round((Math.ceil(p + 0.10) - 0.10) * 100) / 100;

const TIPO_IMAGEM: Record<string, number> = { MAIN: 1, DETAIL: 2, SQUARE: 5, PIECE: 6 };
const ATTR_COR = 27, ATTR_TAMANHO = 87, ATTR_BUSTO = 20;

const ptBr = (lista: any, campo: string): string | null => {
  const l = Array.isArray(lista) ? lista : [];
  const it = l.find((x: any) => x?.language === "pt-br") ?? l[0];
  return it?.[campo] ?? null;
};

export type OpcoesRecadastro = {
  nome: string;
  capaUrl: string;                       // capa nova (vai no lugar da principal da 1ª cor)
  precoCadastro: number;                 // base_price
  sufixo: string;                        // "R1", "R2"... para o supplier_sku ser novo
  estoquePorSku?: Record<string, number>; // estoque declarado do anúncio antigo, por skuCode
  estoquePadrao?: number;
};

export type Recadastro = {
  corpo: any;
  avisos: string[];
  supplierSkus: string[];
  imagens: string[];                     // todas as URLs usadas (para o transform-pic)
  cores: number;
  skus: number;
};

/**
 * Monta o corpo do publishOrEdit de um anúncio NOVO a partir do spu-info do
 * antigo: mesma categoria, atributos, medidas, cores, tamanhos, embalagem e
 * fotos; troca a capa, o título, o preço e os supplier_sku; tudo fora de venda.
 * Sem spu_name / skc_name / sku_code: é cadastro novo, não edição.
 */
export function montarRecadastro(info: any, o: OpcoesRecadastro): Recadastro {
  const avisos: string[] = [];
  const imagens = new Set<string>();
  if (!info?.categoryId || !info?.productTypeId) throw new Error("spu-info sem categoria");

  const product_attribute_list = (info.productAttributeInfoList ?? [])
    .filter((a: any) => a?.attributeId !== ATTR_COR && a?.attributeId !== ATTR_TAMANHO)
    .map((a: any) => {
      const x: any = { attribute_id: a.attributeId };
      if (a.attributeValueId) x.attribute_value_id = a.attributeValueId;
      if (a.attributeValue !== null && a.attributeValue !== undefined && a.attributeValue !== "") {
        x.attribute_extra_value = String(a.attributeValue);
      }
      return x;
    });

  const size_attribute_list: any[] = [];
  for (const d of info.dimensionAttributeInfoList ?? []) {
    const nome = ptBr(d.attributeMultiList, "attributeName") ?? String(d.attributeId);
    for (const ad of d.dimensionAttributeAdditionList ?? []) {
      let v = Number(ad.additionValue);
      // A SHEIN quer busto = circunferência. Anúncio antigo com valor de largura
      // (peça deitada, < 80 cm) é dobrado, regra confirmada pela Ana.
      if (d.attributeId === ATTR_BUSTO && Number.isFinite(v) && v > 0 && v < 80) {
        avisos.push(`${nome}: ${v} parecia largura, mandei ${v * 2} (circunferência)`);
        v = v * 2;
      }
      size_attribute_list.push({
        attribute_id: d.attributeId,
        attribute_extra_value: String(Number.isFinite(v) ? Math.round(v) : ad.additionValue),
        relate_sale_attribute_id: ad.relateSaleAttributeId,
        relate_sale_attribute_value_id: ad.relateSaleAttributeValueId,
      });
    }
  }
  if (!size_attribute_list.length) avisos.push("anúncio antigo sem tabela de medidas");

  const base = skuParte(info.supplierCode) || "SHEIN";
  const supplierSkus: string[] = [];
  let skus = 0;
  const skc_list = (info.skcInfoList ?? []).map((skc: any, i: number) => {
    const cor = ptBr(skc.attributeValueMultiList, "attributeValueName") ?? String(skc.attributeValueId);

    // imagens: tipos da SHEIN em número, ordem recontada dentro de cada tipo
    const porTipo: Record<number, string[]> = {};
    for (const im of [...(skc.skcImageInfoList ?? [])].sort((a: any, b: any) => (a.sort ?? 0) - (b.sort ?? 0))) {
      const t = TIPO_IMAGEM[String(im.imageType)] ?? Number(im.imageType);
      if (!t || !im.imageUrl) continue;
      (porTipo[t] ??= []).push(im.imageUrl);
    }
    if (i === 0) { porTipo[1] = [o.capaUrl]; porTipo[5] = [o.capaUrl]; } // capa nova (principal e quadrada)
    const principal = porTipo[1]?.[0];
    if (!principal) throw new Error(`cor ${cor} sem foto principal no anúncio antigo`);
    for (const t of [1, 5, 6]) porTipo[t] = [(porTipo[t] ?? [principal])[0]]; // exatamente 1 de cada
    const image_info_list: any[] = [];
    for (const t of Object.keys(porTipo).map(Number).sort((a, b) => a - b)) {
      porTipo[t].forEach((url, k) => {
        imagens.add(url);
        image_info_list.push({ image_url: url, image_type: t, image_sort: k + 1 });
      });
    }

    const sku_list = (skc.skuInfoList ?? []).map((sku: any) => {
      skus++;
      const tam = sku.saleAttributeList?.[0];
      const tamNome = ptBr(tam?.attributeValueMultiList, "attributeValueName") ?? String(tam?.attributeValueId);
      const novo = [base, skuParte(cor), skuParte(tamNome), o.sufixo].filter(Boolean).join("-");
      supplierSkus.push(novo);
      const peso = sku.sellerSkuWeight ?? sku;
      return {
        sale_attribute_list: [{ attribute_id: tam?.attributeId ?? ATTR_TAMANHO, attribute_value_id: tam?.attributeValueId }],
        supplier_sku: novo,
        mall_state: 2,                                   // sempre fora de venda
        weight: Number(peso.weight ?? sku.weight ?? 200),
        length: String(peso.length ?? sku.length ?? "20"),
        width: String(peso.width ?? sku.width ?? "15"),
        height: String(peso.height ?? sku.height ?? "5"),
        price_info_list: [{ base_price: Math.round(o.precoCadastro * 100) / 100, currency: "BRL", sub_site: "shein-br" }],
        stock_info_list: [{ inventory_num: Math.min(99999, Math.max(0,
          Math.round(o.estoquePorSku?.[sku.skuCode] ?? o.estoquePadrao ?? 200))) }],
      };
    });

    return {
      sale_attribute: { attribute_id: skc.attributeId ?? ATTR_COR, attribute_value_id: skc.attributeValueId },
      supplier_code: skc.supplierCode ?? info.supplierCode,
      image_info: { image_info_list },
      sku_list,
    };
  });
  if (!skc_list.length) throw new Error("anúncio antigo sem cores");
  if (new Set(supplierSkus).size !== supplierSkus.length) throw new Error("supplier_sku repetido dentro do produto");

  const desc = ptBr(info.productMultiDescList, "productDesc") ?? "";
  const corpo = {
    category_id: info.categoryId,
    product_type_id: info.productTypeId,
    source_system: "OpenAPI",
    suit_flag: "0",
    supplier_code: info.supplierCode,                    // mesmo nome da casa: o custo continua ligado
    multi_language_name_list: [{ language: "pt-br", name: o.nome }],
    multi_language_desc_list: [{ language: "pt-br", name: desc }],
    product_attribute_list,
    size_attribute_list,
    site_list: [{ main_site: "shein", sub_site_list: ["shein-br"] }],
    skc_list,
  };
  if (/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(o.nome + desc)) avisos.push("título ou descrição com emoji: a SHEIN recusa");
  if (o.nome.length > 190) avisos.push(`título com ${o.nome.length} caracteres (máximo 190)`);
  return { corpo, avisos, supplierSkus, imagens: [...imagens], cores: skc_list.length, skus };
}

/** Troca as URLs das imagens pelas convertidas (transform-pic). */
export function trocarImagens(corpo: any, mapa: Record<string, string>) {
  const c = structuredClone(corpo);
  for (const skc of c.skc_list ?? []) {
    for (const im of skc.image_info?.image_info_list ?? []) {
      const novo = mapa[im.image_url];
      if (!novo) throw new Error(`imagem sem conversão: ${im.image_url}`);
      im.image_url = novo;
    }
  }
  return c;
}

/** Procura o spu_name em qualquer nível da resposta do publishOrEdit. */
export function acharSpuName(o: unknown): string | null {
  if (Array.isArray(o)) { for (const x of o) { const r = acharSpuName(x); if (r) return r; } return null; }
  if (!o || typeof o !== "object") return null;
  const r = o as Record<string, unknown>;
  for (const k of ["spu_name", "spuName"]) if (typeof r[k] === "string" && r[k]) return r[k] as string;
  for (const v of Object.values(r)) { const x = acharSpuName(v); if (x) return x; }
  return null;
}
