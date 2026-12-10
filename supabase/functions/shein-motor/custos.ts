// Custo de cada SKU da vitrine e alertas de custo zerado.
//
// Custo da peça = tecido + costura (peca_custo, app de estoque)
//               + DTF (dtf_custo, app de estoque DTF, um custo por estampa).
// Tecido ou DTF zerado = alerta para a Ana, e o SKU fica sem custo_total
// (não recebe sugestão de preço). Costura zerada é válida: peça costurada em casa.
//
// Qual peça do estoque é cada SKU da SHEIN:
//   1. "venda": o skuCode já vendeu e o vendas-traduzir resolveu o sku_id
//      (função shein_sku_vinculo no banco);
//   2. "traducao": nunca vendeu; usa a cor (em português) de outro tamanho da
//      mesma cor que já vendeu + o tamanho do catálogo, e passa pelo mesmo
//      tradutor das vendas;
//   3. sem vínculo: vira alerta "sem vinculo com peca".

import { lerShein, montarIndice, resolverPeca, separarTamanho } from "./vendas/peca.ts";
import { lerSupplierSku } from "./catalogo.ts";
import { candidatosDeEstampa, casarEstampa, ehSemEstampa, montarIndiceDtf, textoDaEstampaShein } from "./vendas/dtf.ts";

// deno-lint-ignore no-explicit-any
type Db = any;

/** Lê a tabela inteira, de mil em mil (limite do PostgREST). */
export async function lerTudo(db: Db, tabela: string, colunas: string, filtro?: (q: any) => any) {
  const out: any[] = [];
  for (let de = 0; ; de += 1000) {
    let q = db.from(tabela).select(colunas).range(de, de + 999);
    if (filtro) q = filtro(q);
    const { data, error } = await q;
    if (error) throw new Error(`${tabela}: ${error.message}`);
    out.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  return out;
}

const zeradoOuNulo = (v: unknown) => v === null || v === undefined || Number(v) === 0;

export async function calcularCustos(db: Db, dia: string) {
  const catalogo = await lerTudo(db, "shein_catalogo_dia",
    "sku_code, spu_name, skc_name, supplier_code, supplier_sku, cor, tamanho, skc_shelf_status",
    (q) => q.eq("dia", dia));
  if (catalogo.length === 0) throw new Error(`sem foto do catálogo em ${dia}`);

  const [vinculosR, apelidos, skus, custosPeca, dtfAlias, dtfSkus, dtfCustos] = await Promise.all([
    db.rpc("shein_sku_vinculo"),
    lerTudo(db, "peca_alias", "tipo, alias, valor, modelo"),
    lerTudo(db, "peca_sku", "id, modelo, cor, tamanho"),
    lerTudo(db, "peca_custo", "sku_id, custo_tecido, custo_costura"),
    lerTudo(db, "dtf_alias", "alias, plataforma, sku_id"),
    lerTudo(db, "dtf_sku", "id, sku, estampa, ativo"),
    lerTudo(db, "dtf_custo", "sku_id, custo"),
  ]);
  if (vinculosR.error) throw new Error(`shein_sku_vinculo: ${vinculosR.error.message}`);

  const vinculo = new Map<string, { ids: number[]; variacao: string | null }>();
  for (const v of vinculosR.data ?? []) vinculo.set(v.sku_code, { ids: (v.peca_sku_ids ?? []).map(Number), variacao: v.variacao });

  const idx = montarIndice(apelidos, skus);
  const custoPeca = new Map<number, any>(custosPeca.map((c: any) => [Number(c.sku_id), c]));
  const idxDtf = montarIndiceDtf(dtfAlias, dtfSkus);
  const custoDtf = new Map<number, number | null>(dtfCustos.map((c: any) => [Number(c.sku_id), c.custo === null ? null : Number(c.custo)]));
  const nomeDtf = new Map<number, string>(dtfSkus.map((s: any) => [Number(s.id), s.estampa ?? s.sku]));

  // cor em português de cada SKC, tirada de um SKU irmão que já vendeu
  const corPtDoSkc = new Map<string, string>();
  for (const c of catalogo) {
    const v = vinculo.get(c.sku_code);
    if (c.skc_name && v?.variacao && !corPtDoSkc.has(c.skc_name)) {
      const { corpo } = separarTamanho(v.variacao, "-");
      if (corpo) corPtDoSkc.set(c.skc_name, corpo);
    }
  }

  const linhas: any[] = [];
  const agora = new Date().toISOString();

  for (const c of catalogo) {
    const nome = String(c.supplier_code ?? "");
    const problemas: string[] = [];
    let tipoVinculo: string | null = null;
    let ids: number[] = [];

    const v = vinculo.get(c.sku_code);
    if (v && v.ids.length) {
      ids = v.ids;
      tipoVinculo = "venda";
    } else {
      // cor e tamanho em português: do supplierSku ("Cam - X - Verde - G3") ou, sem ele,
      // a cor de um tamanho irmão que já vendeu + o tamanho do catálogo
      const doSku = lerSupplierSku(c.supplier_sku);
      const corPt = doSku?.cor ?? (c.skc_name ? corPtDoSkc.get(c.skc_name) : undefined);
      const tam = doSku?.tamanho ?? c.tamanho;
      if (corPt && tam) {
        const leitura = lerShein(nome, `${corPt}-${tam}`);
        if (leitura.tipo === "ok") {
          const r = leitura.pecas.map((p) => resolverPeca(p, idx));
          if (r.every((x) => x.tipo === "achei")) {
            ids = r.map((x) => (x as any).sku.id);
            tipoVinculo = "traducao";
          }
        }
      }
    }

    let tecido: number | null = null, costura: number | null = null;
    if (!ids.length) {
      problemas.push("sem vinculo com peca");
    } else {
      tecido = 0; costura = 0;
      let tecidoZerado = false;
      for (const id of ids) {
        const pc = custoPeca.get(id);
        if (!pc || zeradoOuNulo(pc.custo_tecido)) tecidoZerado = true;
        tecido += Number(pc?.custo_tecido ?? 0);
        costura += Number(pc?.custo_costura ?? 0);
      }
      if (tecidoZerado) problemas.push("tecido zerado");
    }

    const textoEstampa = textoDaEstampaShein(nome);
    const semEstampa = !textoEstampa || ehSemEstampa(textoEstampa);
    const candidatos = semEstampa ? [] : candidatosDeEstampa(textoEstampa);
    const dtfIds: number[] = [];
    let dtf: number | null = semEstampa ? 0 : null;
    if (!semEstampa) {
      let faltou = false, zerado = false, soma = 0;
      for (const cand of candidatos) {
        const id = casarEstampa(cand, idxDtf);
        if (id === null) { faltou = true; continue; }
        dtfIds.push(id);
        const custo = custoDtf.get(id);
        if (zeradoOuNulo(custo)) zerado = true;
        soma += Number(custo ?? 0);
      }
      if (candidatos.length === 0) faltou = true;
      if (faltou) problemas.push("estampa sem DTF");
      if (zerado) problemas.push("dtf zerado");
      dtf = soma;
    }

    linhas.push({
      dia,
      sku_code: c.sku_code,
      skc_name: c.skc_name,
      spu_name: c.spu_name,
      supplier_code: c.supplier_code,
      cor: c.cor,
      tamanho: c.tamanho,
      vinculo: tipoVinculo,
      peca_sku_ids: ids.length ? ids : null,
      custo_tecido: tecido,
      custo_costura: costura,
      estampas: candidatos.length ? candidatos : null,
      sem_estampa: semEstampa,
      dtf_sku_ids: dtfIds.length ? dtfIds : null,
      custo_dtf: dtf,
      custo_total: problemas.length === 0 ? Math.round(((tecido ?? 0) + (costura ?? 0) + (dtf ?? 0)) * 100) / 100 : null,
      problemas,
      calculado_em: agora,
    });
  }

  // alertas: um por cor (SKC) e problema
  const alertas = new Map<string, any>();
  for (const l of linhas) {
    for (const p of l.problemas) {
      const k = `${l.skc_name ?? l.sku_code}|${p}`;
      const a = alertas.get(k) ?? {
        dia, skc_name: l.skc_name ?? l.sku_code, problema: p, spu_name: l.spu_name,
        supplier_code: l.supplier_code, cor: l.cor, skus: [], tamanhos: [], detalhe: null, calculado_em: agora,
      };
      a.skus.push(l.sku_code);
      if (l.tamanho && !a.tamanhos.includes(l.tamanho)) a.tamanhos.push(l.tamanho);
      if (p === "dtf zerado" || p === "estampa sem DTF") {
        const nomes = (l.dtf_sku_ids ?? [])
          .filter((id: number) => zeradoOuNulo(custoDtf.get(id)))
          .map((id: number) => nomeDtf.get(id)).filter(Boolean);
        a.detalhe = p === "dtf zerado"
          ? `DTF sem custo: ${[...new Set(nomes)].join(", ")}`
          : `estampa lida: "${textoDaEstampaShein(String(l.supplier_code ?? ""))}" — cadastre o apelido no app DTF`;
      }
      if (p === "tecido zerado") a.detalhe = "custo de tecido zerado ou ausente no app de estoque";
      if (p === "sem vinculo com peca") a.detalhe = "SKU nunca vendeu e não deu para identificar modelo/cor/tamanho do estoque";
      alertas.set(k, a);
    }
  }

  await gravarDoDia(db, "shein_custo_sku", dia, linhas);
  await gravarDoDia(db, "shein_alerta_custo", dia, [...alertas.values()]);

  const porProblema: Record<string, number> = {};
  for (const a of alertas.values()) porProblema[a.problema] = (porProblema[a.problema] ?? 0) + 1;
  return {
    skus: linhas.length,
    com_custo: linhas.filter((l) => l.custo_total !== null).length,
    vinculo_venda: linhas.filter((l) => l.vinculo === "venda").length,
    vinculo_traducao: linhas.filter((l) => l.vinculo === "traducao").length,
    alertas_por_problema: porProblema,
  };
}

/** Troca as linhas do dia: apaga e grava de novo (rodar duas vezes dá o mesmo). */
export async function gravarDoDia(db: Db, tabela: string, dia: string, linhas: any[]) {
  const { error: eDel } = await db.from(tabela).delete().eq("dia", dia);
  if (eDel) throw new Error(`${tabela} (apagar ${dia}): ${eDel.message}`);
  for (let i = 0; i < linhas.length; i += 500) {
    const { error } = await db.from(tabela).insert(linhas.slice(i, i + 500));
    if (error) throw new Error(`${tabela}: ${error.message}`);
  }
}
