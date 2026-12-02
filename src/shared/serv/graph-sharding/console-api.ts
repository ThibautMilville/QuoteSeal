import { SERV_CONSOLE_API_URL } from "@/shared/serv/graph-sharding/config";

type ConsoleFetchInit = RequestInit & { timeoutMs?: number };

function headers(): HeadersInit {
  const key = process.env.SERV_API_KEY?.trim();
  const h: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (key) h.Authorization = `Bearer ${key}`;
  const org = process.env.SERV_ORGANIZATION_ID?.trim();
  if (org) h["x-organization-id"] = org;
  return h;
}

async function consoleFetch(
  path: string,
  init: ConsoleFetchInit = {},
): Promise<Response> {
  const timeoutMs = init.timeoutMs ?? 120_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(`${SERV_CONSOLE_API_URL}${path}`, {
      ...init,
      headers: { ...headers(), ...(init.headers as Record<string, string>) },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

export type GraphDocument = {
  name: string;
  entryStepId: string;
  maxSteps: number;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown> | null;
  steps: Array<Record<string, unknown>>;
};

export async function listGraphs(): Promise<unknown[]> {
  const res = await consoleFetch("/graphs");
  if (!res.ok) throw new Error(`listGraphs ${res.status}`);
  const data = (await res.json()) as unknown[];
  return data;
}

export async function createGraph(body: GraphDocument): Promise<{
  _id: string;
  publicId: string;
}> {
  const res = await consoleFetch("/graphs", {
    method: "POST",
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`createGraph ${res.status}: ${text.slice(0, 200)}`);
  }
  return (await res.json()) as { _id: string; publicId: string };
}

export async function updateGraph(
  graphId: string,
  body: Partial<GraphDocument> & { baseUpdatedAt?: string },
): Promise<{ _id: string; publicId: string }> {
  const res = await consoleFetch(`/graphs/${encodeURIComponent(graphId)}`, {
    method: "PUT",
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`updateGraph ${res.status}: ${text.slice(0, 200)}`);
  }
  return (await res.json()) as { _id: string; publicId: string };
}

export type GraphRunRecord = {
  runId: string;
  status: "running" | "requires_action" | "completed" | "failed";
  steps?: Array<{
    stepId: string;
    kind: "prompt" | "script";
    status: "success" | "failed";
    durationMs?: number;
    case?: string | null;
    output?: unknown;
    outputPreview?: string;
    error?: string;
  }>;
  finalResponse?: string | null;
  error?: string | null;
};

export async function createGraphRun(
  graphId: string,
  input: Record<string, unknown> | string,
): Promise<{ runId: string }> {
  const res = await consoleFetch(`/graphs/${encodeURIComponent(graphId)}/runs`, {
    method: "POST",
    body: JSON.stringify({ input }),
    timeoutMs: 30_000,
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`createGraphRun ${res.status}: ${text.slice(0, 200)}`);
  }
  return (await res.json()) as { runId: string };
}

export async function getGraphRun(
  graphId: string,
  runId: string,
): Promise<GraphRunRecord> {
  const res = await consoleFetch(
    `/graphs/${encodeURIComponent(graphId)}/runs/${encodeURIComponent(runId)}`,
    { timeoutMs: 30_000 },
  );
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`getGraphRun ${res.status}: ${text.slice(0, 200)}`);
  }
  return (await res.json()) as GraphRunRecord;
}

export async function waitForGraphRun(
  graphId: string,
  runId: string,
  opts?: { pollMs?: number; maxAttempts?: number },
): Promise<GraphRunRecord> {
  const pollMs = opts?.pollMs ?? 1500;
  const maxAttempts = opts?.maxAttempts ?? 80;
  for (let i = 0; i < maxAttempts; i++) {
    const run = await getGraphRun(graphId, runId);
    if (run.status === "completed" || run.status === "failed") return run;
    await new Promise((r) => setTimeout(r, pollMs));
  }
  throw new Error("graph run poll timeout");
}