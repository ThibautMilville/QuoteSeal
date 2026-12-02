import OpenAI from "openai";
import {
  PaymentGraphOutputSchema,
  type GraphRunAudit,
} from "@/shared/serv/graph-sharding/audit";
import {
  createGraphRun,
  waitForGraphRun,
} from "@/shared/serv/graph-sharding/console-api";
import {
  graphMandateId,
  graphPaymentId,
  recordGraphRunOk,
} from "@/shared/serv/graph-sharding/config";
import { executeGraphLocal } from "@/shared/serv/graph-sharding/local-executor";
import { SERV_BASE_URL, hasServApiKey } from "@/shared/serv/model-policy";

function auditFromConsoleRun(
  graphId: string,
  runId: string,
  run: Awaited<ReturnType<typeof waitForGraphRun>>,
): GraphRunAudit {
  return {
    graphId,
    runId,
    mode: "console",
    steps: (run.steps ?? []).map((s) => ({
      stepId: s.stepId,
      kind: s.kind,
      status: s.status === "success" ? "success" : "failed",
      durationMs: s.durationMs,
      case: s.case ?? null,
      outputPreview:
        s.outputPreview ?? JSON.stringify(s.output ?? {}).slice(0, 120),
    })),
  };
}

function parseFinalOutput(run: Awaited<ReturnType<typeof waitForGraphRun>>): unknown {
  if (run.steps?.length) {
    const last = [...run.steps].reverse().find((s) => s.status === "success");
    if (last?.output) return last.output;
  }
  if (run.finalResponse) {
    try {
      return JSON.parse(run.finalResponse);
    } catch {
      return { rationale: run.finalResponse };
    }
  }
  return null;
}

function parseJsonObject(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("graph output was not JSON");
  return JSON.parse(text.slice(start, end + 1));
}

/** Official path: the graph public id (gr_...) is the model name. */
async function runOnInference(
  graphId: string,
  input: Record<string, unknown>,
): Promise<{ output: unknown; audit: GraphRunAudit }> {
  const client = new OpenAI({
    apiKey: process.env.SERV_API_KEY,
    baseURL: SERV_BASE_URL,
  });
  const completion = await client.chat.completions.create({
    model: graphId,
    temperature: 0,
    messages: [
      { role: "system", content: JSON.stringify(input) },
      {
        role: "user",
        content:
          "Execute this QuoteSeal graph on the system JSON input. Return only JSON that matches the graph output schema.",
      },
    ],
  });
  const content = completion.choices[0]?.message?.content ?? "";
  const output = parseJsonObject(content);
  recordGraphRunOk(true);
  return {
    output,
    audit: {
      graphId,
      runId: completion.id,
      mode: "inference",
      steps: [
        {
          stepId: "graph",
          kind: "prompt",
          status: "success",
          outputPreview: content.slice(0, 120),
          model: graphId,
        },
      ],
    },
  };
}

async function runRemote(
  graphId: string,
  input: Record<string, unknown>,
): Promise<{ output: unknown; audit: GraphRunAudit }> {
  if (graphId.startsWith("gr_")) return runOnInference(graphId, input);
  return runOnConsole(graphId, input);
}

async function runOnConsole(
  graphId: string,
  input: Record<string, unknown>,
): Promise<{ output: unknown; audit: GraphRunAudit }> {
  const { runId } = await createGraphRun(graphId, input);
  const run = await waitForGraphRun(graphId, runId);
  if (run.status === "failed") {
    throw new Error(run.error ?? "graph run failed");
  }
  const audit = auditFromConsoleRun(graphId, runId, run);
  const output = parseFinalOutput(run);
  if (!output) throw new Error("empty graph output");
  recordGraphRunOk(true);
  return { output, audit };
}

export async function runMandateGraph(
  input: Record<string, unknown>,
): Promise<{ output: unknown; audit: GraphRunAudit }> {
  const graphId = graphMandateId();
  if (graphId && hasServApiKey()) {
    try {
      return await runRemote(graphId, input);
    } catch (err) {
      recordGraphRunOk(
        false,
        err instanceof Error ? err.message : "mandate graph console failed",
      );
    }
  }
  const local = await executeGraphLocal("mandate", input);
  recordGraphRunOk(true);
  return local;
}

export async function runPaymentGraph(
  input: Record<string, unknown>,
): Promise<{ output: unknown; audit: GraphRunAudit }> {
  const graphId = graphPaymentId();
  if (graphId && hasServApiKey()) {
    try {
      const remote = await runRemote(graphId, input);
      PaymentGraphOutputSchema.parse(remote.output);
      return remote;
    } catch (err) {
      recordGraphRunOk(
        false,
        err instanceof Error ? err.message : "payment graph console failed",
      );
    }
  }
  const local = await executeGraphLocal("payment", input);
  recordGraphRunOk(true);
  return local;
}