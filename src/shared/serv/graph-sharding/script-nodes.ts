import {
  buildPlan,
  buildSessionProposal,
  parseMandateFallback,
} from "@/shared/mandate/fallback";
import type { Mandate } from "@/shared/mandate/schema";
export type ValidateMandateInput = { message: string; origin: string };
export type ValidateMandateOutput = {
  ok: boolean;
  message: string;
  origin: string;
  errors: string[];
};

export function validateMandateInput(
  input: ValidateMandateInput,
): ValidateMandateOutput {
  const message = input.message?.trim() ?? "";
  const origin = input.origin?.trim() ?? "";
  const errors: string[] = [];
  if (message.length < 8) errors.push("message_too_short");
  if (!origin.startsWith("http")) errors.push("origin_invalid");
  return {
    ok: errors.length === 0,
    message: message || parseMandateFallback("").job,
    origin: origin || "http://localhost:3010",
    errors,
  };
}

export type MandateIntentSeed = {
  job: string;
  city: string;
  areaM2: number;
  maxQuotes: number;
  maxAmountPerTx: number;
  maxTotalAmount: number;
  ttlHours: number;
  preferredTiers: Array<"cheap" | "standard" | "premium">;
};

export function rebuildExecutablePlan(input: {
  mandate: MandateIntentSeed | Mandate;
  origin: string;
}): {
  mandate: Mandate;
  session: ReturnType<typeof buildSessionProposal>;
  plan: ReturnType<typeof buildPlan>["plan"];
  rationaleSeed: string;
} {
  const mandate: Mandate = {
    job: input.mandate.job,
    city: input.mandate.city,
    areaM2: input.mandate.areaM2,
    maxQuotes: input.mandate.maxQuotes,
    maxAmountPerTx: input.mandate.maxAmountPerTx,
    maxTotalAmount: input.mandate.maxTotalAmount,
    ttlHours: input.mandate.ttlHours,
    preferredTiers: input.mandate.preferredTiers,
  };
  const { plan, rationale } = buildPlan(mandate);
  return {
    mandate,
    session: buildSessionProposal(mandate, input.origin),
    plan,
    rationaleSeed: rationale,
  };
}

export type AuthorizePaymentInput = {
  maxAmountPerTx: number;
  maxTotalAmount: number;
  spentTotal: number;
  amountUsdc: number;
  endpointAllowed: boolean;
};

export type AuthorizePaymentOutput = {
  ok: boolean;
  code:
    | "ok"
    | "session_rule_exceeded"
    | "session_total_exceeded"
    | "session_endpoint_forbidden";
  message: string;
  spentTotal: number;
};

export function authorizePaymentCheck(
  input: AuthorizePaymentInput,
): AuthorizePaymentOutput {
  if (!input.endpointAllowed) {
    return {
      ok: false,
      code: "session_endpoint_forbidden",
      message: "Endpoint outside sealed session scope",
      spentTotal: input.spentTotal,
    };
  }
  if (input.amountUsdc > input.maxAmountPerTx) {
    return {
      ok: false,
      code: "session_rule_exceeded",
      message: `Per-tx cap ${input.maxAmountPerTx} USDC exceeded by ${input.amountUsdc}`,
      spentTotal: input.spentTotal,
    };
  }
  if (input.spentTotal + input.amountUsdc > input.maxTotalAmount) {
    return {
      ok: false,
      code: "session_total_exceeded",
      message: `Total cap ${input.maxTotalAmount} USDC would be exceeded`,
      spentTotal: input.spentTotal,
    };
  }
  return {
    ok: true,
    code: "ok",
    message: "Within seal",
    spentTotal: input.spentTotal,
  };
}

export type ClassifyQuoteRiskInput = AuthorizePaymentOutput & {
  tier: string;
  vendor: string;
  priceUsdc: number;
};

export type QuoteRiskCase =
  | "within_per_tx"
  | "exceeds_per_tx"
  | "exceeds_total"
  | "endpoint_forbidden"
  | "ok";

export type PaymentGraphOutput = {
  action: "pay" | "block";
  code: AuthorizePaymentOutput["code"];
  risk: "pay" | "over_per_quote" | "over_total" | "endpoint_forbidden";
  raiseSummary: string | null;
  suggestedMaxPerTx: number | null;
};

/** Script owns the seal. A later model step cannot turn a block into a pay. */
export function formatPaymentGraphOutput(input: {
  auth?: Partial<AuthorizePaymentOutput> | null;
  raise?: { summary?: string | null; suggestedMaxPerTx?: number | null } | null;
}): PaymentGraphOutput {
  const auth = input.auth ?? {};
  if (auth.ok === true && auth.code === "ok") {
    return {
      action: "pay",
      code: "ok",
      risk: "pay",
      raiseSummary: null,
      suggestedMaxPerTx: null,
    };
  }

  if (auth.code === "session_endpoint_forbidden") {
    return {
      action: "block",
      code: "session_endpoint_forbidden",
      risk: "endpoint_forbidden",
      raiseSummary: null,
      suggestedMaxPerTx: null,
    };
  }

  const overTotal = auth.code === "session_total_exceeded";
  const summary =
    typeof input.raise?.summary === "string" && input.raise.summary.trim()
      ? input.raise.summary.trim()
      : null;
  const suggested = input.raise?.suggestedMaxPerTx;
  return {
    action: "block",
    code: overTotal ? "session_total_exceeded" : "session_rule_exceeded",
    risk: overTotal ? "over_total" : "over_per_quote",
    raiseSummary: summary,
    suggestedMaxPerTx:
      typeof suggested === "number" && Number.isFinite(suggested) ? suggested : null,
  };
}

export function classifyQuoteRisk(
  input: ClassifyQuoteRiskInput,
): { case: QuoteRiskCase; summary: string } {
  if (input.code === "session_endpoint_forbidden") {
    return { case: "endpoint_forbidden", summary: input.message };
  }
  if (input.code === "session_rule_exceeded") {
    return { case: "exceeds_per_tx", summary: input.message };
  }
  if (input.code === "session_total_exceeded") {
    return { case: "exceeds_total", summary: input.message };
  }
  if (input.ok) {
    return {
      case: "within_per_tx",
      summary: "Payment authorized under seal",
    };
  }
  return { case: "ok", summary: input.message };
}

/** OpenServ script sandbox - no imports; keep in sync with functions above. */
export const SCRIPT_NODE_SOURCES = {
  validate_mandate_input: `async function run(input) {
  const message = (input.message || "").trim();
  const origin = (input.origin || "").trim();
  const errors = [];
  if (message.length < 8) errors.push("message_too_short");
  if (!origin.startsWith("http")) errors.push("origin_invalid");
  return {
    ok: errors.length === 0,
    message,
    origin: origin || "http://localhost:3010",
    errors,
  };
}`,
  rebuild_executable_plan: `async function run(input) {
  const m = input.mandate;
  const prices = { cheap: 0.5, standard: 1, premium: 3 };
  const order = ["cheap", "standard", "premium"];
  const plan = [];
  for (const tier of order) {
    if (plan.length >= m.maxQuotes) break;
    if (!m.preferredTiers.includes(tier)) continue;
    const price = prices[tier] ?? 1;
    plan.push({
      tier,
      expectedPriceUsdc: price,
      reason: price <= m.maxAmountPerTx
        ? "Within the per-quote seal."
        : "Above the per-quote seal - expect a block.",
    });
  }
  if (plan.length === 0) {
    plan.push({ tier: "cheap", expectedPriceUsdc: prices.cheap, reason: "Entry merchant." });
  }
  const endpoints = m.preferredTiers.map((tier) => originPath(input.origin, "/api/x402/quote/" + tier));
  return {
    mandate: m,
    session: {
      taskSummary: "QuoteSeal sealed buy: " + m.maxQuotes + " quotes for " + m.job,
      maxAmountPerTx: m.maxAmountPerTx,
      maxTotalAmount: m.maxTotalAmount,
      ttlHours: m.ttlHours,
      assets: "USDC",
      allowedEndpoints: endpoints,
      mode: "demo_local",
    },
    plan,
    rationaleSeed:
      "Buy up to " + m.maxQuotes + " quotes for " + m.areaM2 + " m2 " + m.job + " in " + m.city + ".",
  };
  function originPath(origin, path) {
    const base = (origin || "").replace(/\\/$/, "");
    return base + path;
  }
}`,
  authorize_payment_check: `async function run(input) {
  if (!input.endpointAllowed) {
    return { ok: false, code: "session_endpoint_forbidden", message: "Endpoint outside sealed session scope", spentTotal: input.spentTotal };
  }
  if (input.amountUsdc > input.maxAmountPerTx) {
    return { ok: false, code: "session_rule_exceeded", message: "Per-tx cap exceeded", spentTotal: input.spentTotal };
  }
  if (input.spentTotal + input.amountUsdc > input.maxTotalAmount) {
    return { ok: false, code: "session_total_exceeded", message: "Total cap would be exceeded", spentTotal: input.spentTotal };
  }
  return { ok: true, code: "ok", message: "Within seal", spentTotal: input.spentTotal };
}`,
  assemble_mandate_output: `async function run(input) {
  const built = input.built || {};
  const rationaleObj = input.rationaleObj || {};
  return {
    mandate: built.mandate,
    session: built.session,
    plan: built.plan,
    rationale: rationaleObj.rationale || built.rationaleSeed || "",
  };
}`,
  pay_allowed: `async function run(input) {
  const auth = input.auth || {};
  const raise = input.raise || {};
  if (auth.ok === true && auth.code === "ok") {
    return { action: "pay", code: "ok", risk: "pay", raiseSummary: null, suggestedMaxPerTx: null };
  }
  if (auth.code === "session_endpoint_forbidden") {
    return { action: "block", code: "session_endpoint_forbidden", risk: "endpoint_forbidden", raiseSummary: null, suggestedMaxPerTx: null };
  }
  const overTotal = auth.code === "session_total_exceeded";
  const summary = typeof raise.summary === "string" && raise.summary.trim() ? raise.summary.trim() : null;
  const suggested = typeof raise.suggestedMaxPerTx === "number" ? raise.suggestedMaxPerTx : null;
  return {
    action: "block",
    code: overTotal ? "session_total_exceeded" : "session_rule_exceeded",
    risk: overTotal ? "over_total" : "over_per_quote",
    raiseSummary: summary,
    suggestedMaxPerTx: suggested,
  };
}`,
  block_endpoint: `async function run(input) {
  const auth = input.auth || {};
  const raise = input.raise || {};
  if (auth.ok === true && auth.code === "ok") {
    return { action: "pay", code: "ok", risk: "pay", raiseSummary: null, suggestedMaxPerTx: null };
  }
  if (auth.code === "session_endpoint_forbidden") {
    return { action: "block", code: "session_endpoint_forbidden", risk: "endpoint_forbidden", raiseSummary: null, suggestedMaxPerTx: null };
  }
  const overTotal = auth.code === "session_total_exceeded";
  const summary = typeof raise.summary === "string" && raise.summary.trim() ? raise.summary.trim() : null;
  const suggested = typeof raise.suggestedMaxPerTx === "number" ? raise.suggestedMaxPerTx : null;
  return {
    action: "block",
    code: overTotal ? "session_total_exceeded" : "session_rule_exceeded",
    risk: overTotal ? "over_total" : "over_per_quote",
    raiseSummary: summary,
    suggestedMaxPerTx: suggested,
  };
}`,
  format_raise_block: `async function run(input) {
  const auth = input.auth || {};
  const raise = input.raise || {};
  if (auth.ok === true && auth.code === "ok") {
    return { action: "pay", code: "ok", risk: "pay", raiseSummary: null, suggestedMaxPerTx: null };
  }
  if (auth.code === "session_endpoint_forbidden") {
    return { action: "block", code: "session_endpoint_forbidden", risk: "endpoint_forbidden", raiseSummary: null, suggestedMaxPerTx: null };
  }
  const overTotal = auth.code === "session_total_exceeded";
  const summary = typeof raise.summary === "string" && raise.summary.trim() ? raise.summary.trim() : null;
  const suggested = typeof raise.suggestedMaxPerTx === "number" ? raise.suggestedMaxPerTx : null;
  return {
    action: "block",
    code: overTotal ? "session_total_exceeded" : "session_rule_exceeded",
    risk: overTotal ? "over_total" : "over_per_quote",
    raiseSummary: summary,
    suggestedMaxPerTx: suggested,
  };
}`,
  classify_quote_risk_script: `async function run(input) {
  if (input.code === "session_endpoint_forbidden") return { case: "endpoint_forbidden", summary: input.message };
  if (input.code === "session_rule_exceeded") return { case: "exceeds_per_tx", summary: input.message };
  if (input.code === "session_total_exceeded") return { case: "exceeds_total", summary: input.message };
  if (input.ok) return { case: "within_per_tx", summary: "Payment authorized under seal" };
  return { case: "ok", summary: input.message };
}`,
} as const;