// Do texto da SHEIN para a peça do estoque (peca_sku): modelo + cor + tamanho.
//
// Cópia da parte SHEIN do tradutor da edge function vendas-traduzir
// (src/vendas/traduzir.ts e src/vendas/resolver.ts). Mesmas regras, mesmo
// vocabulário (peca_alias), para o motor e as vendas nunca discordarem.
// Se a regra mudar lá, mude aqui também.
//
// REGRA DA CASA: nada é chutado. O que não resolver vira "sem vínculo com peça".

export function normalizar(t: string): string {
  return String(t ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

const TAMANHOS = ["PP", "P", "M", "G", "GG", "G1", "G2", "G3", "XGG", "3G"];
export const ehTamanho = (t: string) => TAMANHOS.includes(t.trim().toUpperCase());

export function separarTamanho(variacao: string, sep: string) {
  const i = variacao.lastIndexOf(sep);
  if (i < 0) {
    return ehTamanho(variacao) ? { corpo: "", tamanho: variacao.trim() } : { corpo: variacao.trim(), tamanho: "" };
  }
  return { corpo: variacao.slice(0, i).trim(), tamanho: variacao.slice(i + 1).trim() };
}

export const limparCor = (bruto: string) => bruto.split("/")[0].trim();

export function separarCores(bruto: string): string[] {
  const semRotulo = bruto.replace(/^\s*kit\s*\d*\s*/i, "").trim();
  if (semRotulo.includes("+")) return semRotulo.split("+").map((c) => c.trim()).filter(Boolean);
  if (/\s+e\s+/i.test(semRotulo)) return semRotulo.split(/\s+e\s+/i).map((c) => c.trim()).filter(Boolean);
  return semRotulo ? [semRotulo] : [];
}

export type PecaLida = { modelo: string; cor: string; tamanho: string; titulo: string };
export type Leitura =
  | { tipo: "ok"; estampa: string; pecas: PecaLida[] }
  | { tipo: "nao_entendi"; motivo: string };

/** SHEIN: nome "Modelo-Estampa", variação "Cor-Tamanho" (kit: "preto e marrom-G1"). */
export function lerShein(nome: string, variacao: string): Leitura {
  const { corpo: corBruta, tamanho } = separarTamanho(variacao, "-");
  if (tamanho === "") return { tipo: "nao_entendi", motivo: "não achei o tamanho na variação" };

  let modeloBruto: string;
  let estampa: string;
  const corte = nome.indexOf("-");
  if (corte >= 0) {
    modeloBruto = nome.slice(0, corte).trim();
    estampa = nome.slice(corte + 1).trim();
  } else {
    if (!normalizar(nome).startsWith("camisola")) {
      return { tipo: "nao_entendi", motivo: "o nome não tem o hífen que separa modelo e estampa" };
    }
    modeloBruto = "camisola";
    estampa = nome.trim().split(/\s+/)[1] ?? "";
  }
  const cores = separarCores(corBruta);
  if (cores.length === 0) return { tipo: "nao_entendi", motivo: "não achei a cor na variação" };
  return { tipo: "ok", estampa, pecas: cores.map((cor) => ({ modelo: modeloBruto, cor: limparCor(cor), tamanho, titulo: nome })) };
}

// ------------------------------------------------------------------ resolver

export type Apelido = { tipo: string; alias: string; valor: string; modelo?: string | null };
export type SkuDoCadastro = { id: number; modelo: string; cor: string; tamanho: string };

export type Indice = {
  modelo: Map<string, string>;
  cor: Map<string, string>;
  tamanho: Map<string, string>;
  doModelo: Map<string, string>;
  porAnuncio: { fragmento: string; valor: string }[];
  porChave: Map<string, SkuDoCadastro>;
};

const chave = (m: string, c: string, t: string) => `${normalizar(m)}|${normalizar(c)}|${normalizar(t)}`;
const chaveDoModelo = (modelo: string, tipo: string, alias: string) => `${normalizar(modelo)}|${tipo}|${normalizar(alias)}`;

export function montarIndice(apelidos: Apelido[], skus: SkuDoCadastro[]): Indice {
  const idx: Indice = { modelo: new Map(), cor: new Map(), tamanho: new Map(), doModelo: new Map(), porAnuncio: [], porChave: new Map() };
  for (const s of skus) {
    idx.modelo.set(normalizar(s.modelo), s.modelo);
    idx.cor.set(normalizar(s.cor), s.cor);
    idx.tamanho.set(normalizar(s.tamanho), s.tamanho);
    idx.porChave.set(chave(s.modelo, s.cor, s.tamanho), s);
  }
  for (const a of apelidos) {
    if (a.tipo === "modelo_por_anuncio") { idx.porAnuncio.push({ fragmento: normalizar(a.alias), valor: a.valor }); continue; }
    if (a.tipo !== "modelo" && a.tipo !== "cor" && a.tipo !== "tamanho") continue;
    if (a.modelo) idx.doModelo.set(chaveDoModelo(a.modelo, a.tipo, a.alias), a.valor);
    else idx[a.tipo].set(normalizar(a.alias), a.valor);
  }
  idx.porAnuncio.sort((a, b) => b.fragmento.length - a.fragmento.length);
  return idx;
}

function procurar(bruto: string, mapa: Map<string, string>): string | null {
  const n = normalizar(bruto);
  if (n === "") return null;
  const direto = mapa.get(n);
  if (direto) return direto;
  const semNumero = n.replace(/\s*\d+$/, "").trim();
  if (semNumero !== n && semNumero !== "") return mapa.get(semNumero) ?? null;
  return null;
}

function modeloDoAnuncio(titulo: string, idx: Indice): string | null {
  const n = normalizar(titulo);
  if (!n) return null;
  for (const { fragmento, valor } of idx.porAnuncio) if (fragmento && n.includes(fragmento)) return valor;
  return null;
}

function corNoTexto(texto: string, mapa: Map<string, string>): string | null {
  const n = " " + normalizar(texto) + " ";
  let melhor: { nome: string; tamanho: number } | null = null;
  for (const [apelido, valor] of mapa) {
    if (apelido.length < 4) continue;
    if (!n.includes(" " + apelido + " ")) continue;
    if (!melhor || apelido.length > melhor.tamanho) melhor = { nome: valor, tamanho: apelido.length };
  }
  return melhor?.nome ?? null;
}

export type Resolucao = { tipo: "achei"; sku: SkuDoCadastro } | { tipo: "pendencia"; falta: string; texto: string };

export function resolverPeca(p: PecaLida, idx: Indice): Resolucao {
  const modelo = modeloDoAnuncio(p.titulo, idx) ?? procurar(p.modelo, idx.modelo);
  if (!modelo) return { tipo: "pendencia", falta: "modelo", texto: p.modelo };
  const cor = idx.doModelo.get(chaveDoModelo(modelo, "cor", p.cor)) ?? procurar(p.cor, idx.cor) ?? corNoTexto(p.titulo, idx.cor);
  if (!cor) return { tipo: "pendencia", falta: "cor", texto: p.cor || p.titulo };
  const tamanho = procurar(p.tamanho, idx.tamanho);
  if (!tamanho) return { tipo: "pendencia", falta: "tamanho", texto: p.tamanho };
  const sku = idx.porChave.get(chave(modelo, cor, tamanho));
  if (!sku) return { tipo: "pendencia", falta: "combinacao", texto: `${modelo} · ${cor} · ${tamanho}` };
  return { tipo: "achei", sku };
}
