import { hasServApiKey } from "@/shared/serv/model-policy";

export const SERV_CONSOLE_API_URL =
  process.env.SERV_CONSOLE_API_URL?.trim() ||
  "https://console-api.openserv.ai";

export function graphMandateId(): string | null {
  const id = process.env.SERV_GRAPH_MANDATE_ID?.trim();
  return id || null;
}

export function graphPaymentId(): string | null {
  const id = process.env.SERV_GRAPH_PAYMENT_ID?.trim();
  return id || null;
}

export function graphShardingExplicitFlag(): boolean {
  const flag = process.env.SERV_USE_GRAPH_SHARDING?.trim().toLowerCase();
  return flag === "true" || flag === "1" || flag === "yes";
}

/** Active when flagged, or when API key + both graph ids are set. */
export function shouldUseGraphSharding(): boolean {
  if (graphShardingExplicitFlag()) return true;
  if (!hasServApiKey()) return false;
  return Boolean(graphMandateId() && graphPaymentId());
}

export function graphShardingHealth() {
  const mandateId = graphMandateId();
  const paymentId = graphPaymentId();
  const apiKey = hasServApiKey();
  return {
    enabled: shouldUseGraphSharding(),
    explicit: graphShardingExplicitFlag(),
    consoleApiUrl: SERV_CONSOLE_API_URL,
    apiKeyConfigured: apiKey,
    graphMandateId: mandateId,
    graphPaymentId: paymentId,
    graphsReady: Boolean(mandateId && paymentId),
    canCallConsole: apiKey && Boolean(mandateId || paymentId),
    lastRunOk: globalThis.__quoteSealGraphLastRunOk ?? null,
    lastRunAt: globalThis.__quoteSealGraphLastRunAt ?? null,
    lastRunError: globalThis.__quoteSealGraphLastRunError ?? null,
  };
}

export function recordGraphRunOk(ok: boolean, error?: string) {
  globalThis.__quoteSealGraphLastRunOk = ok;
  globalThis.__quoteSealGraphLastRunAt = new Date().toISOString();
  globalThis.__quoteSealGraphLastRunError = ok ? null : (error ?? "unknown");
}

declare global {
  var __quoteSealGraphLastRunOk: boolean | null | undefined;
  var __quoteSealGraphLastRunAt: string | null | undefined;
  var __quoteSealGraphLastRunError: string | null | undefined;
}