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
