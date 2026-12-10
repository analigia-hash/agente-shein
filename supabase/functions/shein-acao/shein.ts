// Cliente da API da SHEIN, chamado DIRETO desta função (não pelo shein-proxy).
//
// Mesmo padrão do devolucoes-sync: o Supabase limita chamadas encadeadas entre
// funções, e o motor faz dezenas de chamadas por rodada. A assinatura é a mesma
// do shein-proxy (HMAC-SHA256 com openKeyId + secretKey de shein_credentials) e a
// saída é pelo proxy de IP fixo (proxy_config), que é o IP liberado na SHEIN.
//
// Este arquivo é IGUAL em shein-motor/ e shein-acao/ (o teste confere). Cada
// função passa a sua lista de endpoints permitidos: o motor só lê; a shein-acao
// é a única que pode escrever (partialEdit e publishOrEdit).

export const HOST = "https://openapi.sheincorp.com";

// Endpoints só de leitura. Qualquer outro é recusado, para nunca escrever na
// loja por engano.
export const SO_LEITURA: ReadonlySet<string> = new Set([
  "/open-api/goods/searchProduct",
  "/open-api/goods/spu-info",
  "/open-api/order/order-list",
  "/open-api/order/order-detail",
]);

const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));

function hexb(buf: ArrayBuffer) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function rndKey(n = 5) {
  const c = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  let r = "";
  for (let i = 0; i < n; i++) r += c[b[i] % c.length];
  return r;
}
async function assinar(keyId: string, secret: string, path: string, ts: string) {
  const rk = rndKey(5);
  const e = new TextEncoder();
  const k = await crypto.subtle.importKey("raw", e.encode(`${secret}${rk}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return rk + btoa(hexb(await crypto.subtle.sign("HMAC", k, e.encode(`${keyId}&${ts}&${path}`))));
}

export type Shein = {
  call: (path: string, body: unknown) => Promise<any>;
  chamadas: () => number;
  fechar: () => void;
};

export async function abrirShein(db: any, permitidos: ReadonlySet<string> = SO_LEITURA): Promise<Shein> {
  const { data: cred, error } = await db.from("shein_credentials")
    .select("open_key_id, secret_key").order("id", { ascending: false }).limit(1).maybeSingle();
  if (error || !cred?.open_key_id) throw new Error(`shein_credentials: ${error?.message ?? "vazia"}`);
  const { data: pc } = await db.from("proxy_config")
    .select("proxy_url").order("id", { ascending: false }).limit(1).maybeSingle();
  // deno-lint-ignore no-explicit-any
  const client = pc?.proxy_url ? (Deno as any).createHttpClient({ proxy: { url: pc.proxy_url } }) : null;
  let n = 0;

  return {
    async call(path: string, body: unknown) {
      if (!permitidos.has(path)) throw new Error(`endpoint não permitido aqui: ${path}`);
      for (let tent = 0; tent < 5; tent++) {
        const ts = Date.now().toString();
        const sig = await assinar(cred.open_key_id, cred.secret_key, path, ts);
        // deno-lint-ignore no-explicit-any
        const opts: any = {
          method: "POST",
          headers: {
            "Content-Type": "application/json;charset=UTF-8",
            "x-lt-openKeyId": cred.open_key_id,
            "x-lt-timestamp": ts,
            "x-lt-signature": sig,
            language: "en",
          },
          body: JSON.stringify(body),
        };
        if (client) opts.client = client;
        let b: any;
        try {
          const r = await fetch(`${HOST}${path}`, opts);
          n++;
          const t = await r.text();
          try { b = JSON.parse(t); } catch { b = { code: "http" + r.status, msg: t.slice(0, 200) }; }
        } catch (e) {
          // queda de rede / proxy: tenta de novo
          if (tent < 4) { await dormir(1000 * (tent + 1)); continue; }
          throw e;
        }
        if (String(b?.code) === "0") { await dormir(150); return b; }
        if (/limit|frequen|too many/i.test(String(b?.msg ?? ""))) { await dormir(1500 * (tent + 1)); continue; }
        throw new Error(`shein ${path}: ${JSON.stringify(b).slice(0, 300)}`);
      }
      throw new Error(`shein ${path}: limite de chamadas`);
    },
    chamadas: () => n,
    fechar() { try { client?.close?.(); } catch (_) { /* */ } },
  };
}

// ------------------------------------------------------------------ horários

/** "AAAA-MM-DD HH:MM:SS" no horário da China (UTC+8), como a order-list pede. */
export function fmt8(ms: number) {
  const z = new Date(ms + 8 * 3600e3);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${z.getUTCFullYear()}-${p(z.getUTCMonth() + 1)}-${p(z.getUTCDate())} ${p(z.getUTCHours())}:${p(z.getUTCMinutes())}:${p(z.getUTCSeconds())}`;
}

/**
 * Converte um horário da SHEIN para ISO em UTC.
 *   "2026-08-13T00:06:03.000+0800"  -> com fuso
 *   "2026-08-13 00:06:03"           -> sem fuso = China (UTC+8)
 *   1786550400000 / 1786550400      -> epoch ms / s
 * Devolve null se não for um horário.
 */
export function paraIso(v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number" || (typeof v === "string" && /^\d{10,13}$/.test(v))) {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return null;
    return new Date(n < 1e12 ? n * 1000 : n).toISOString();
  }
  if (typeof v !== "string") return null;
  let s = v.trim();
  if (!/^\d{4}-\d{2}-\d{2}/.test(s)) return null;
  s = s.replace(" ", "T").replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
  if (!/(Z|[+-]\d{2}:\d{2})$/.test(s)) s += "+08:00";
  const t = Date.parse(s);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}
