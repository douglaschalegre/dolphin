import { setTimeout as sleep } from "node:timers/promises";

export type Evidence = { id: string; text: string; at: string; source: "user" | "agent" };
export type Belief = { id: string; text: string; sourceFactIds: string[] };

export const LOCAL_HINDSIGHT = "http://127.0.0.1:8888";
export const HINDSIGHT_CLOUD = "https://api.hindsight.ai";
export const HINDSIGHT_INSTALL_GUIDE = "https://hindsight.ai/oss/developer/installation";

export async function detectLocalHindsight(fetcher = globalThis.fetch): Promise<"ready" | "unready" | "unknown"> {
  const options: RequestInit = { redirect: "error", signal: AbortSignal.timeout(1800), headers: { Accept: "application/json" } };
  try {
    const response = await fetcher(LOCAL_HINDSIGHT + "/openapi.json", options);
    if (!response.ok) return "unknown";
    const spec = await response.json();
    if (!/hindsight/i.test(spec?.info?.title ?? "") ||
        !spec.paths?.["/v1/default/banks/{bank_id}/memories/recall"]?.post ||
        !spec.paths?.["/v1/default/banks/{bank_id}/consolidate"]?.post) return "unknown";
    try {
      const health = await fetcher(LOCAL_HINDSIGHT + "/health", options);
      return health.ok && (await health.json())?.status === "healthy" ? "ready" : "unready";
    } catch { return "unready"; }
  } catch { return "unknown"; }
}

// Only opens a fixed official documentation URL, never executes a command copied from docs.
export async function openHindsightGuide(exec: (program: string, args: string[]) => Promise<{ code: number }>, platform = process.platform) {
  const [program, args] = platform === "darwin" ? ["open", [HINDSIGHT_INSTALL_GUIDE]] :
    platform === "win32" ? ["rundll32.exe", ["url.dll,FileProtocolHandler", HINDSIGHT_INSTALL_GUIDE]] :
      ["xdg-open", [HINDSIGHT_INSTALL_GUIDE]];
  try { return (await exec(program, args)).code === 0; } catch { return false; }
}

export function hindsightConfig(env = process.env) {
  const base = env.BDI_HINDSIGHT_URL?.trim();
  const bank = env.BDI_HINDSIGHT_BANK?.trim();
  if (!base && !bank) return undefined;
  if (!base || !bank || !/^[\w-]{1,128}$/.test(bank)) throw new Error("URL ou ID do banco Hindsight inválido.");
  const url = new URL(base);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && local)) || url.username || url.password || url.search || url.hash) {
    throw new Error("Use HTTPS no Hindsight (HTTP só no localhost), sem credenciais na URL.");
  }
  const endpoint = url.href.replace(/\/+$/, "") + "/v1/default/banks/" + encodeURIComponent(bank);
  return { endpoint, bank, agent: env.BDI_AGENT_ID?.trim() || bank, key: env.BDI_HINDSIGHT_API_KEY };
}
export type HindsightConfig = NonNullable<ReturnType<typeof hindsightConfig>>;

export function hindsight(config: HindsightConfig, fetcher = globalThis.fetch) {
  async function request(path: string, signal: AbortSignal, body?: object, method = body ? "POST" : "GET") {
    const res = await fetcher(config.endpoint + path, {
      method, redirect: "error", signal,
      headers: { Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}),
        ...(config.key ? { Authorization: "Bearer " + config.key } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) throw new Error("Hindsight " + path.split("/").slice(0, 2).join("/") + ": HTTP " + res.status);
    return await res.json();
  }
  return {
    async provision(name: string, signal: AbortSignal) {
      const bank = await request("", signal, { name }, "PUT");
      if (bank.bank_id !== config.bank) throw new Error("Hindsight não confirmou o banco esperado.");
      const setup = await request("/config", signal, { updates: { enable_auto_consolidation: false } }, "PATCH");
      if (setup.bank_id !== config.bank || setup.config?.enable_auto_consolidation !== false) {
        throw new Error("Hindsight não confirmou que a consolidação automática está desativada.");
      }
    },
    async recall(query: string, signal: AbortSignal): Promise<Belief[]> {
      const data = await request("/memories/recall", signal, { query, types: ["observation"], budget: "low", max_tokens: 1200, include: { source_facts: { max_tokens: 1 } } });
      if (!Array.isArray(data.results)) throw new Error("Resposta de recall inválida.");
      return data.results.filter((x: any) => typeof x?.id === "string" && typeof x.text === "string")
        .slice(0, 12).map((x: any) => ({ id: x.id, text: x.text,
          sourceFactIds: Array.isArray(x.source_fact_ids) ? x.source_fact_ids.filter((id: unknown) => typeof id === "string") : [] }));
    },
    async retain(items: Evidence[], signal: AbortSignal) {
      const data = await request("/memories", signal, { async: false, items: items.map(item => ({
        content: item.text, timestamp: item.at, document_id: "pi-bdi-" + item.id,
        context: item.source === "user" ? "Conhecimento declarado pelo usuário" : "Evidência selecionada pelo Dolphin",
      })) });
      if (data.success !== true) throw new Error("Hindsight não confirmou o retain.");
    },
    async consolidate(signal: AbortSignal): Promise<string | undefined> {
      const data = await request("/consolidate", signal, {});
      if (typeof data.operation_id === "string" && data.operation_id) return data.operation_id;
      if (data.status === "completed" || data.status === "skipped") return undefined;
      throw new Error("Hindsight não confirmou a operação de consolidação.");
    },
    async wait(id: string, signal: AbortSignal) {
      for (;;) {
        const data = await request("/operations/" + encodeURIComponent(id), signal);
        if (data.status === "completed") return true;
        if (["failed", "cancelled"].includes(data.status)) return false;
        if (!["pending", "processing", "running"].includes(data.status)) throw new Error("Status da consolidação desconhecido.");
        await sleep(300, undefined, { signal });
      }
    },
  };
}
