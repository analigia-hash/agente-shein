// Hora de chegada, prazo e hora de envio de cada pedido, para a taxa de envio no prazo.
//
// order-list: janela máx. 48h, 30 por página, horário da China (UTC+8).
// order-detail: até 30 pedidos por chamada.
//
// Chegada = addTime (hora que o pedido chega à loja, a mesma da Central do
// Vendedor), não a hora da compra.
//
// O prazo e a hora de envio NÃO são escolhidos aqui. Todos os campos de horário
// que a SHEIN devolve são gravados em "tempos" (já em UTC) e o banco escolhe
// quais usar (configuracao shein_motor.campos_envio / campos_prazo, função
// shein_envio_derivar). Assim dá para acertar o campo sem publicar código.
//
// Só busca o detalhe de pedido que ainda não tem hora de envio: pedido já
// enviado não muda mais.

import { fmt8, paraIso, type Shein } from "./shein.ts";

const JANELA_MS = 47 * 3600e3;
const ORCAMENTO_MS = 110_000;

/** Junta todos os campos que parecem horário, do pedido e dos pacotes (prefixo pkg.). */
export function extrairTempos(o: any): Record<string, string> {
  const t: Record<string, string> = {};
  const varrer = (obj: any, prefixo: string) => {
    if (!obj || typeof obj !== "object") return;
    for (const [k, v] of Object.entries(obj)) {
      if (v === null || typeof v === "object") continue;
      if (!/time|date|deadline/i.test(k)) continue;
      const iso = paraIso(v);
      if (iso && !(prefixo + k in t)) t[prefixo + k] = iso;
    }
  };
  varrer(o, "");
  for (const lista of ["packageWaybillList", "packageList", "waybillList"]) {
    for (const p of Array.isArray(o?.[lista]) ? o[lista] : []) varrer(p, "pkg.");
  }
  return t;
}

export async function coletarEnvios(api: Shein, db: any, dias: number) {
  const t0 = Date.now();
  const fim = Date.now() + 3600e3;          // folga de 1h para frente
  const ini = fim - dias * 86400e3;
  const nos = new Set<string>();
  let janelas = 0, parcial = false;

  // da janela mais nova para a mais velha: se o tempo acabar, o recente já foi
  for (let e = fim; e > ini; e -= JANELA_MS) {
    if (Date.now() - t0 > ORCAMENTO_MS / 2) { parcial = true; break; }
    const s = Math.max(ini, e - JANELA_MS);
    for (let page = 1; page <= 60; page++) {
      const r = await api.call("/open-api/order/order-list", {
        queryType: 1, startTime: fmt8(s), endTime: fmt8(e), page, pageSize: 30,
      });
      const lst = r.info?.orderList ?? [];
      for (const o of lst) if (o?.orderNo) nos.add(String(o.orderNo));
      if (lst.length < 30) break;
    }
    janelas++;
  }

  // pula quem já foi enviado
  const todos = [...nos];
  const jaEnviados = new Set<string>();
  for (let i = 0; i < todos.length; i += 500) {
    const { data, error } = await db.from("shein_pedido_envio").select("n_pedido")
      .in("n_pedido", todos.slice(i, i + 500)).not("enviado_em", "is", null);
    if (error) throw new Error(`shein_pedido_envio: ${error.message}`);
    for (const d of data ?? []) jaEnviados.add(d.n_pedido);
  }
  const buscar = todos.filter((n) => !jaEnviados.has(n));

  const linhas: any[] = [];
  const agora = new Date().toISOString();
  let detalhados = 0;
  for (let i = 0; i < buscar.length; i += 30) {
    if (Date.now() - t0 > ORCAMENTO_MS) { parcial = true; break; }
    const r = await api.call("/open-api/order/order-detail", { orderNoList: buscar.slice(i, i + 30) });
    for (const o of r.info ?? []) {
      detalhados++;
      const tempos = extrairTempos(o);
      linhas.push({
        n_pedido: String(o.orderNo),
        order_type: Number(o.orderType) || null,
        status: Number(o.orderStatus) || null,
        chegada_em: paraIso(o.addTime) ?? paraIso(o.orderAllocateTime) ?? paraIso(o.orderTime),
        tempos,
        atualizado_em: agora,
      });
    }
  }

  for (let i = 0; i < linhas.length; i += 500) {
    const { error } = await db.from("shein_pedido_envio").upsert(linhas.slice(i, i + 500), { onConflict: "n_pedido" });
    if (error) throw new Error(`shein_pedido_envio: ${error.message}`);
  }
  const { data: derivados, error: eDer } = await db.rpc("shein_envio_derivar");
  if (eDer) throw new Error(`shein_envio_derivar: ${eDer.message}`);

  return { dias, janelas, pedidos_na_lista: todos.length, ja_enviados: jaEnviados.size, detalhados, parcial, derivados };
}
