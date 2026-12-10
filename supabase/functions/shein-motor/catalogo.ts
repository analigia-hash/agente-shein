// Foto diária do catálogo: /open-api/goods/searchProduct, só o que está na vitrine.
//
// A resposta vem por SPU, com skcList > skuList. pageSize máximo = 10.
// Em 08/12/2026 foram 182 SPUs / 651 SKCs (19 páginas).

import type { Shein } from "./shein.ts";

const PAGE_SIZE = 10;
const MAX_PAGINAS = 120;

/** "sz261130..." (letras=2) -> "2026-11-30". Igual a shein_data_do_codigo no banco. */
export function dataDoCodigo(codigo: unknown, letras: number): string | null {
  const m = String(codigo ?? "").match(new RegExp(`^[A-Za-z]{${letras}}(\\d{2})(\\d{2})(\\d{2})`));
  if (!m) return null;
  const [a, mes, d] = [2000 + Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(a, mes - 1, d));
  if (dt.getUTCFullYear() !== a || dt.getUTCMonth() !== mes - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
}

/**
 * Texto de um atributo de venda. A SHEIN devolve ora string, ora objeto, ora lista
 * de objetos; os nomes de campo variam. Pega o primeiro valor legível.
 */
export function textoAtributo(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "string") return v.trim() || null;
  if (typeof v === "number") return String(v);
  if (Array.isArray(v)) {
    const partes = v.map(textoAtributo).filter((x): x is string => !!x);
    return partes.length ? [...new Set(partes)].join(" / ") : null;
  }
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    for (const k of ["attributeValueName", "attrValueName", "attributeValueNameEn", "attributeValue", "attrValue", "valueName", "value", "name"]) {
      const t = textoAtributo(o[k]);
      if (t) return t;
    }
  }
  return null;
}

/** Atributo de venda dentro de qualquer lista de objetos do SKU (o nome do campo varia). */
function atributoEmLista(sku: any): string | null {
  for (const v of Object.values(sku ?? {})) {
    if (Array.isArray(v) && v.some((x) => x && typeof x === "object" && ("attributeValueName" in x || "attrValueName" in x))) {
      const t = textoAtributo(v);
      if (t) return t;
    }
  }
  return null;
}

/** "Cam - Sardine - Verde - G3" -> { cor: "Verde", tamanho: "G3" }. Vazio = null. */
export function lerSupplierSku(s: unknown): { cor: string; tamanho: string } | null {
  const partes = String(s ?? "").split(/\s+-\s+/).map((x) => x.trim()).filter(Boolean);
  if (partes.length < 3) return null;
  return { cor: partes[partes.length - 2], tamanho: partes[partes.length - 1] };
}

/** Lista de itens da página, qualquer que seja o embrulho. */
function itensDaPagina(info: any): any[] {
  if (Array.isArray(info)) return info;
  for (const k of ["data", "list", "records", "spuList", "productList", "rows"]) {
    if (Array.isArray(info?.[k])) return info[k];
  }
  return [];
}

const lista = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const numero = (v: unknown): number | null => {
  const n = parseFloat(String(v ?? ""));
  return Number.isFinite(n) ? n : null;
};

function travas(locks: any[]) {
  let vitrine = false, preco = false;
  for (const l of locks) {
    if (Number(l?.shelfLockType ?? 0) !== 0) vitrine = true;
    if (Number(l?.priceLockType ?? 0) !== 0) preco = true;
  }
  return { vitrine, preco };
}

/** Preço do site shein-br em BRL; sem isso, o primeiro da lista. */
function preco(priceList: any[]) {
  const br = priceList.find((p) => /brl/i.test(String(p?.currency ?? "")) || /br/i.test(String(p?.site ?? "")))
    ?? priceList[0];
  if (!br) return { base: null, especial: null, moeda: null };
  return {
    base: numero(br.basePrice),
    especial: numero(br.specialPrice ?? br.salePrice),
    moeda: br.currency ?? null,
  };
}

function estoque(inv: any[]): number | null {
  if (!inv.length) return null;
  let t = 0;
  for (const i of inv) t += numero(i?.inventoryNum) ?? 0;
  return Math.round(t);
}

export type LinhaCatalogo = Record<string, unknown> & { sku_code: string };

export async function lerCatalogo(api: Shein, dia: string) {
  const linhas: LinhaCatalogo[] = [];
  let spus = 0, skcs = 0, paginas = 0, total: number | null = null;

  for (let page = 1; page <= MAX_PAGINAS; page++) {
    const r = await api.call("/open-api/goods/searchProduct", { pageNum: page, pageSize: PAGE_SIZE, skcShelfStatus: 1 });
    paginas++;
    const info = r.info ?? {};
    total ??= numero(info?.meta?.count ?? info?.total ?? info?.count ?? info?.totalCount);
    const itens = itensDaPagina(info);

    for (const spu of itens) {
      spus++;
      const spuName = spu.spuName ?? null;
      for (const skc of lista(spu.skcList)) {
        skcs++;
        const skcLocks = lista(skc.activityLockList);
        const supplierCode = skc.supplierCode ?? spu.supplierCode ?? null;
        for (const sku of lista(skc.skuList)) {
          const skuCode = String(sku.skuCode ?? "").trim();
          if (!skuCode) continue;
          const locks = [...skcLocks, ...lista(sku.activityLockList)];
          const tv = travas(locks);
          const p = preco(lista(sku.priceList));
          linhas.push({
            dia,
            sku_code: skuCode,
            spu_name: spuName,
            skc_name: skc.skcName ?? null,
            supplier_code: supplierCode,
            supplier_sku: sku.supplierSku ?? null,
            cor: textoAtributo(skc.skcSalesAttribute ?? skc.saleAttribute ?? skc.salesAttribute),
            tamanho: textoAtributo(sku.skuSalesAttribute ?? sku.saleAttributeList ?? sku.saleAttribute ?? sku.salesAttribute)
              ?? atributoEmLista(sku) ?? lerSupplierSku(sku.supplierSku)?.tamanho ?? null,
            skc_shelf_status: numero(skc.skcShelfStatus ?? skc.shelfStatus),
            trava_vitrine: tv.vitrine,
            trava_preco: tv.preco,
            travas: locks.length ? locks : null,
            preco_base: p.base,
            preco_especial: p.especial,
            moeda: p.moeda,
            estoque: estoque(lista(sku.inventoryList)),
            skc_criado_em: dataDoCodigo(skc.skcName, 2),
            spu_criado_em: dataDoCodigo(spuName, 1),
            atributos: {
              skc: skc.skcSalesAttribute ?? skc.saleAttribute ?? null,
              sku: sku.skuSalesAttribute ?? sku.saleAttributeList ?? sku.saleAttribute ?? null,
              sku_campos: Object.keys(sku ?? {}),
            },
            capturado_em: new Date().toISOString(),
          });
        }
      }
    }
    if (itens.length < PAGE_SIZE) break;
    if (total !== null && page * PAGE_SIZE >= total) break;
  }

  // a mesma página pode repetir SKU se o catálogo mudar durante a leitura
  const unicos = new Map<string, LinhaCatalogo>();
  for (const l of linhas) unicos.set(l.sku_code, l);
  return { linhas: [...unicos.values()], spus, skcs, paginas, total };
}
