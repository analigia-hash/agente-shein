// Do nome do produto SHEIN para a estampa (dtf_sku), para achar o custo do DTF.
//
// Cópia das regras do app de estoque DTF (app-estoque-dtf-bilhan, src/lib/vendas.js):
// textoDaEstampa, candidatosDeEstampa, montarIndiceAlias e casarAlias.
// Na SHEIN a estampa é o que vem depois do hífen: "Cam-Surtos" -> "Surtos".
// Única diferença: o nome cadastrado da própria estampa (dtf_sku.estampa) também
// vale como apelido, além de dtf_alias.

import { normalizar } from "./peca.ts";

const SEM_ESTAMPA = /\b(lisa|liso|lisas|lisos|aleatori|surpresa|sortid|basica|basico)\b/;
export const ehSemEstampa = (texto: string) => SEM_ESTAMPA.test(normalizar(texto));

export function textoDaEstampaShein(nome: string): string {
  const corte = nome.indexOf("-");
  return corte >= 0 ? nome.slice(corte + 1).trim() : nome.trim();
}

/** Quantos DTFs a peça usa: kit "A + B" = 1 de cada; "KIT 3" de uma estampa = 3; lisa = nenhum. */
export function candidatosDeEstampa(texto: string): string[] {
  const bruto = String(texto || "").trim();
  if (!bruto || ehSemEstampa(bruto)) return [];
  const norm = normalizar(bruto);
  const partes = bruto.split(/\s*\+\s*/)
    .map((p) => p.replace(/\bkit\s*\d*\b/gi, "").trim())
    .filter((p) => p && !ehSemEstampa(p));
  if (partes.length > 1) return partes;
  const unico = partes[0] || bruto.replace(/\bkit\s*\d*\b/gi, "").trim();
  if (!unico || ehSemEstampa(unico)) return [];
  const kitN = norm.match(/\bkit\s*(\d+)\b/);
  if (kitN) {
    const n = Math.min(parseInt(kitN[1], 10) || 1, 10);
    return Array.from({ length: n }, () => unico);
  }
  return [unico];
}

export type IndiceDtf = { shein: Map<string, number>; global: Map<string, number> };

export function montarIndiceDtf(
  aliases: { alias: string; plataforma: string | null; sku_id: number }[],
  skus: { id: number; estampa: string | null; sku: string }[],
): IndiceDtf {
  const shein = new Map<string, number>();
  const global = new Map<string, number>();
  for (const a of aliases) {
    const k = normalizar(a.alias);
    if (!k) continue;
    if (normalizar(a.plataforma ?? "").includes("shein")) shein.set(k, a.sku_id);
    if (!global.has(k)) global.set(k, a.sku_id);
  }
  for (const s of skus) {
    const k = normalizar(s.estampa ?? "");
    if (k && !global.has(k)) global.set(k, s.id);
  }
  return { shein, global };
}

export function casarEstampa(texto: string, idx: IndiceDtf): number | null {
  const alvo = normalizar(texto);
  if (!alvo) return null;
  if (idx.shein.has(alvo)) return idx.shein.get(alvo)!;
  if (idx.global.has(alvo)) return idx.global.get(alvo)!;
  let melhor: number | null = null;
  let tamanho = 0;
  const tentar = (mapa: Map<string, number>) => {
    for (const [chave, id] of mapa) {
      if (chave.length > tamanho && chave.length >= 4 && alvo.includes(chave)) { melhor = id; tamanho = chave.length; }
    }
  };
  tentar(idx.shein);
  if (melhor === null) tentar(idx.global);
  return melhor;
}
