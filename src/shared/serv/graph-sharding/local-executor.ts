import OpenAI from "openai";
import {
  buildRaiseAskFallback,
  type RaiseAskInput,
} from "@/shared/serv/client";
import {
  PaymentGraphOutputSchema,
  type GraphRunAudit,
  type GraphStepAudit,
} from "@/shared/serv/graph-sharding/audit";
import type { GraphDocument } from "@/shared/serv/graph-sharding/console-api";
import { loadGraphDefinition } from "@/shared/serv/graph-sharding/definitions";
import {
  authorizePaymentCheck,
  classifyQuoteRisk,
  formatPaymentGraphOutput,
  rebuildExecutablePlan,
  validateMandateInput,
  type AuthorizePaymentOutput,
  type ClassifyQuoteRiskInput,
} from "@/shared/serv/graph-sharding/script-nodes";
import { parseMandateFallback as parseNl } from "@/shared/mandate/fallback";
import { hasServApiKey, modelForStep, SERV_BASE_URL } from "@/shared/serv/model-policy";
import { SEAL_PRICES_USDC } from "@/shared/quotes/catalog";

type StepOutputs = Map<string, unknown>;

function bindingValue(
  outputs: StepOutputs,
  graphInput: Record<string, unknown>,
  from: {
    kind: string;
    stepId?: string;
    path?: string;
  },
): unknown {
  if (from.kind === "graphInput") {
    const parts = (from.path ?? "").split("/").filter(Boolean);
    if (parts.length === 0) return graphInput;
    let cur: unknown = graphInput;
    for (const p of parts) {
      if (cur && typeof cur === "object") cur = (cur as Record<string, unknown>)[p];
    }
    return cur;
  }
  if (from.kind === "step" && from.stepId) {
    const base = outputs.get(from.stepId);
    if (from.path === "/" || !from.path) return base;
    const parts = from.path.split("/").filter(Boolean);
    let cur: unknown = base;
    for (const p of parts) {
      if (cur && typeof cur === "object") cur = (cur as Record<string, unknown>)[p];
    }
    return cur;
  }
  return undefined;
}

function resolveStepInput(
  step: Record<string, unknown>,
  outputs: StepOutputs,
  graphInput: Record<string, unknown>,
): Record<string, unknown> {
  const bindings = (step.bindings as Array<{ to: string; from: unknown }>) ?? [];
  const input: Record<string, unknown> = {};
  for (const b of bindings) {
    input[b.to] = bindingValue(outputs, graphInput, b.from as {
      kind: string;
      stepId?: string;
      path?: string;
    });
  }
  return input;
}

function extractJson(text: string): unknown {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/);
  const raw = fenced?.[1]?.trim() ?? trimmed;
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("No JSON in model reply");
  return JSON.parse(raw.slice(start, end + 1));
}

async function runPromptStep(
  stepId: string,
  step: Record<string, unknown>,
  input: Record<string, unknown>,
  model: string,
): Promise<{ output: unknown; case?: string }> {
  const role = step.generationRole as string | undefined;
  if (role === "decision") {
    const auth = { ...input } as ClassifyQuoteRiskInput;
    const risk = classifyQuoteRisk({
      ok: Boolean(auth.ok),
      code: (auth.code ?? "ok") as AuthorizePaymentOutput["code"],
      message: String(auth.message ?? ""),
      spentTotal: Number(auth.spentTotal ?? 0),
      tier: String(auth.tier ?? ""),
      vendor: String(auth.vendor ?? ""),
      priceUsdc: Number(auth.priceUsdc ?? 0),
    });
    return { output: risk, case: risk.case };
  }

  if (stepId === "extract_mandate_intent") {
    const message = String(input.message ?? "");
    if (!hasServApiKey()) {
      return { output: parseNl(message) };
    }
    const client = new OpenAI({
      apiKey: process.env.SERV_API_KEY,
      baseURL: SERV_BASE_URL,
    });
    const completion = await client.chat.completions.create({
      model,
      temperature: 0.2,
      messages: [
        {
          role: "system",
          content: `Return ONLY JSON mandate fields. Seal prices: cheap=${SEAL_PRICES_USDC.cheap}, standard=${SEAL_PRICES_USDC.standard}, premium=${SEAL_PRICES_USDC.premium} USDC.`,
        },
        { role: "user", content: message },
      ],
    });
    const content = completion.choices[0]?.message?.content ?? "";
    const parsed = extractJson(content) as Record<string, unknown>;
    const seed = parseNl(message);
    return {
      output: {
        job: String(parsed.job ?? seed.job),
        city: String(parsed.city ?? seed.city),
        areaM2: Number(parsed.areaM2 ?? seed.areaM2),
        maxQuotes: Number(parsed.maxQuotes ?? seed.maxQuotes),
        maxAmountPerTx: Number(parsed.maxAmountPerTx ?? seed.maxAmountPerTx),
        maxTotalAmount: Number(parsed.maxTotalAmount ?? seed.maxTotalAmount),
        ttlHours: Number(parsed.ttlHours ?? seed.ttlHours),
        preferredTiers: Array.isArray(parsed.preferredTiers)
          ? parsed.preferredTiers
          : seed.preferredTiers,
      },
    };
  }

  if (stepId === "write_mandate_rationale") {
    const seed = String(input.rationaleSeed ?? "");
    if (!hasServApiKey()) {
      return { output: { rationale: seed } };
    }
    const client = new OpenAI({
      apiKey: process.env.SERV_API_KEY,
      baseURL: SERV_BASE_URL,
    });
    const completion = await client.chat.completions.create({
      model,
      temperature: 0.2,
      messages: [
        {
          role: "system",
          content: 'Return ONLY JSON {"rationale": string} under 320 chars.',
        },
        { role: "user", content: JSON.stringify(input) },
      ],
    });
    const content = completion.choices[0]?.message?.content ?? "";
    const parsed = extractJson(content) as Record<string, unknown>;
    return { output: { rationale: String(parsed.rationale ?? seed) } };
  }

  if (stepId === "compose_raise_ask") {
    const raiseInput: RaiseAskInput = {
      code: String(input.code ?? "session_rule_exceeded"),
      message: String(input.message ?? ""),
      vendor: String(input.vendor ?? ""),
      tier: String(input.tier ?? ""),
      priceUsdc: Number(input.priceUsdc ?? 0),
      maxAmountPerTx: Number(input.maxAmountPerTx ?? 0),
      maxTotalAmount: Number(input.maxTotalAmount ?? 0),
      spentTotal: Number(input.spentTotal ?? 0),
    };
    const fallback = buildRaiseAskFallback(raiseInput);
    if (!hasServApiKey()) return { output: fallback };
    const client = new OpenAI({
      apiKey: process.env.SERV_API_KEY,
      baseURL: SERV_BASE_URL,
    });
    const completion = await client.chat.completions.create({
      model,
      temperature: 0.2,
      messages: [
        {
          role: "system",
          content:
            'Return ONLY JSON {"summary": string, "suggestedMaxPerTx": number}.',
        },
        { role: "user", content: JSON.stringify(raiseInput) },
      ],
    });
    const content = completion.choices[0]?.message?.content ?? "";
    const parsed = extractJson(content) as Record<string, unknown>;
    return {
      output: {
        summary: String(parsed.summary ?? fallback.summary),
        suggestedMaxPerTx: Number(
          parsed.suggestedMaxPerTx ?? fallback.suggestedMaxPerTx,
        ),
      },
    };
  }

  return { output: input };
}

function runScriptStep(stepId: string, input: Record<string, unknown>): unknown {
  switch (stepId) {
    case "validate_mandate_input":
      return validateMandateInput({
        message: String(input.message ?? ""),
        origin: String(input.origin ?? ""),
      });
    case "rebuild_executable_plan":
      return rebuildExecutablePlan({
        mandate: input.mandate as Parameters<typeof rebuildExecutablePlan>[0]["mandate"],
        origin: String(input.origin ?? ""),
      });
    case "assemble_mandate_output": {
      const built = input.built as Record<string, unknown>;
      const rationaleObj = input.rationaleObj as { rationale?: string };
      return {
        mandate: built.mandate,
        session: built.session,
        plan: built.plan,
        rationale: rationaleObj.rationale ?? built.rationaleSeed ?? "",
      };
    }
    case "authorize_payment_check":
      return authorizePaymentCheck({
        maxAmountPerTx: Number(input.maxAmountPerTx),
        maxTotalAmount: Number(input.maxTotalAmount),
        spentTotal: Number(input.spentTotal),
        amountUsdc: Number(input.amountUsdc),
        endpointAllowed: Boolean(input.endpointAllowed),
      });
    case "pay_allowed":
    case "block_endpoint":
    case "format_raise_block":
      return formatPaymentGraphOutput({
        auth: input.auth as AuthorizePaymentOutput,
        raise: input.raise as {
          summary?: string | null;
          suggestedMaxPerTx?: number | null;
        },
      });
    default:
      return input;
  }
}

function nextStepId(
  step: Record<string, unknown>,
  caseId?: string,
): string | null {
  const edges = (step.next as Array<{ to: string; when?: { case: string } }>) ?? [];
  if (caseId) {
    return edges.find((e) => e.when?.case === caseId)?.to ?? null;
  }
  return edges.find((e) => !e.when)?.to ?? null;
}

export async function executeGraphLocal(
  which: "mandate" | "payment",
  graphInput: Record<string, unknown>,
  graphId = `local_${which}`,
): Promise<{ output: unknown; audit: GraphRunAudit }> {
  const doc = loadGraphDefinition(which);
  return executeGraphDocumentLocal(doc, graphInput, graphId);
}

export async function executeGraphDocumentLocal(
  doc: GraphDocument,
  graphInput: Record<string, unknown>,
  graphId: string,
): Promise<{ output: unknown; audit: GraphRunAudit }> {
  const stepsById = new Map(
    doc.steps.map((s) => [String(s.id), s as Record<string, unknown>]),
  );
  const outputs: StepOutputs = new Map();
  const audits: GraphStepAudit[] = [];

  let currentId: string | null = doc.entryStepId;
  let stepsRun = 0;
  let lastOutput: unknown = graphInput;
  while (currentId && stepsRun < doc.maxSteps) {
    const step = stepsById.get(currentId);
    if (!step) break;
    const started = Date.now();
    const input = resolveStepInput(step, outputs, graphInput);
    try {
      if (step.kind === "script") {
        lastOutput = runScriptStep(currentId, input);
        outputs.set(currentId, lastOutput);
        audits.push({
          stepId: currentId,
          kind: "script",
          status: "success",
          durationMs: Date.now() - started,
          outputPreview: JSON.stringify(lastOutput).slice(0, 120),
        });
        currentId = nextStepId(step, undefined);
      } else {
        const role = String(step.generationRole ?? "");
        const pinned =
          typeof step.model === "string" && step.model.trim()
            ? step.model.trim()
            : null;
        const model =
          role === "decision"
            ? "jev"
            : (pinned ??
              modelForStep(currentId === "compose_raise_ask" ? "raise" : "intent"));
        const { output, case: picked } = await runPromptStep(
          currentId,
          step,
          {
            ...input,
            ...graphInput,
          },
          model,
        );
        lastOutput = output;
        outputs.set(currentId, output);
        audits.push({
          stepId: currentId,
          kind: "prompt",
          status: "success",
          durationMs: Date.now() - started,
          case: picked ?? null,
          model,
          outputPreview: JSON.stringify(output).slice(0, 120),
        });
        currentId = nextStepId(step, picked);
      }
    } catch (err) {
      audits.push({
        stepId: currentId ?? "unknown",
        kind: step.kind === "script" ? "script" : "prompt",
        status: "failed",
        durationMs: Date.now() - started,
        outputPreview: err instanceof Error ? err.message : "step failed",
      });
      throw err;
    }
    stepsRun += 1;
    if (!currentId && step.next && (step.next as unknown[]).length === 0) {
      break;
    }
  }

  // terminal script may have empty next
  if (outputs.has("assemble_mandate_output")) {
    lastOutput = outputs.get("assemble_mandate_output");
  } else if (
    outputs.has("pay_allowed") ||
    outputs.has("block_endpoint") ||
    outputs.has("format_raise_block")
  ) {
    for (const id of ["format_raise_block", "pay_allowed", "block_endpoint"]) {
      if (outputs.has(id)) {
        lastOutput = outputs.get(id);
        break;
      }
    }
  }

  if (doc.entryStepId === "authorize_payment_check") {
    lastOutput = PaymentGraphOutputSchema.parse(lastOutput);
  }

  return {
    output: lastOutput,
    audit: {
      graphId,
      mode: "local",
      steps: audits,
    },
  };
}