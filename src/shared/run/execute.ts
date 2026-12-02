import type { MandatePlan } from "@/shared/mandate/schema";
import {
  estimateTotalEur,
  quotePath,
  resolveQuoteOffer,
} from "@/shared/quotes/catalog";
import { composeRaiseAsk } from "@/shared/serv/client";
import { shouldUseGraphSharding } from "@/shared/serv/graph-sharding/config";
import { runPaymentGraph } from "@/shared/serv/graph-sharding/run-graph";
import {
  authorizePayment,
  createSealedSession,
  recordPayment,
  type SealedSession,
} from "@/shared/session/store";

export type RunEvent =
  | {
      type: "session_approved";
      sessionId: string;
      mode: string;
      maxAmountPerTx: number;
      maxTotalAmount: number;
    }
  | {
      type: "quote_attempt";
      tier: string;
      url: string;
      expectedPriceUsdc: number;
    }
  | {
      type: "quote_paid";
      tier: string;
      amountUsdc: number;
      vendor: string;
      quote: Record<string, unknown>;
      spentTotal: number;
    }
  | {
      type: "quote_blocked";
      tier: string;
      code: string;
      message: string;
      spentTotal: number;
    }
  | {
      type: "raise_ask";
      summary: string;
      suggestedMaxPerTx: number;
      source: "serv" | "fallback" | "graph";
    }
  | {
      type: "graph_audit";
      graphId: string;
      mode: string;
      steps: Array<{ stepId: string; kind: string; status: string }>;
    }
  | {
      type: "done";
      paidCount: number;
      blockedCount: number;
      spentTotal: number;
      sessionStatus: string;
    };

export type RunResult = {
  session: Pick<
    SealedSession,
    "id" | "token" | "status" | "spentTotal" | "expiresAt" | "payments"
  >;
  events: RunEvent[];
};

function absoluteUrl(origin: string, path: string): string {
  return `${origin.replace(/\/$/, "")}${path}`;
}

function blockMessage(code: string): string {
  if (code === "session_endpoint_forbidden") {
    return "Endpoint outside sealed session scope";
  }
  if (code === "session_total_exceeded") return "Total cap would be exceeded";
  if (code === "session_rule_exceeded") return "Per-tx cap exceeded";
  return "Blocked by payment graph";
}

/** Local sealed-session runner (Kite-shaped errors, zero external spend). */
export async function executeSealedRun(
  plan: MandatePlan,
  origin: string,
): Promise<RunResult> {
  const session = createSealedSession(plan.mandate, {
    ...plan.session,
    mode: "demo_local",
  });

  const events: RunEvent[] = [
    {
      type: "session_approved",
      sessionId: session.id,
      mode: session.proposal.mode,
      maxAmountPerTx: session.proposal.maxAmountPerTx,
      maxTotalAmount: session.proposal.maxTotalAmount,
    },
  ];

  let paidCount = 0;
  let blockedCount = 0;
  let raiseSuggested = false;

  for (const step of plan.plan) {
    const path = quotePath(step.tier);
    const url = absoluteUrl(origin, path);
    const offer = resolveQuoteOffer(plan.mandate.job, step.tier);

    events.push({
      type: "quote_attempt",
      tier: step.tier,
      url,
      expectedPriceUsdc: offer.priceUsdc,
    });

    let decision = authorizePayment({
      token: session.token,
      amountUsdc: offer.priceUsdc,
      endpointUrl: url,
    });

    if (shouldUseGraphSharding()) {
      const allowedPath = session.proposal.allowedEndpoints.some((allowedUrl) => {
        try {
          return new URL(allowedUrl).pathname === new URL(url).pathname;
        } catch {
          return allowedUrl.includes(new URL(url).pathname);
        }
      });

      try {
        const { output, audit } = await runPaymentGraph({
          maxAmountPerTx: session.proposal.maxAmountPerTx,
          maxTotalAmount: session.proposal.maxTotalAmount,
          spentTotal: session.spentTotal,
          amountUsdc: offer.priceUsdc,
          endpointAllowed: allowedPath,
          tier: step.tier,
          vendor: offer.vendor,
          priceUsdc: offer.priceUsdc,
        });
        events.push({
          type: "graph_audit",
          graphId: audit.graphId,
          mode: audit.mode,
          steps: audit.steps.map((s) => ({
            stepId: s.stepId,
            kind: s.kind,
            status: s.status,
          })),
        });
        const pay = output as {
          action?: string;
          code?: string;
          risk?: string;
          raiseSummary?: string | null;
          suggestedMaxPerTx?: number | null;
        };
        if (pay.action === "block") {
          const code =
            pay.code === "session_total_exceeded" ||
            pay.code === "session_endpoint_forbidden" ||
            pay.code === "session_rule_exceeded"
              ? pay.code
              : pay.risk === "over_total"
                ? "session_total_exceeded"
                : pay.risk === "endpoint_forbidden"
                  ? "session_endpoint_forbidden"
                  : "session_rule_exceeded";
          decision = {
            ok: false,
            code,
            message: blockMessage(code),
            session,
          };
          if (
            !raiseSuggested &&
            typeof pay.raiseSummary === "string" &&
            pay.raiseSummary.length > 0 &&
            (code === "session_rule_exceeded" || code === "session_total_exceeded")
          ) {
            raiseSuggested = true;
            events.push({
              type: "raise_ask",
              summary: pay.raiseSummary,
              suggestedMaxPerTx:
                typeof pay.suggestedMaxPerTx === "number"
                  ? pay.suggestedMaxPerTx
                  : offer.priceUsdc,
              source: "graph",
            });
          }
        } else if (pay.action === "pay") {
          decision = { ok: true, session };
        }
      } catch {
        // keep store decision
      }
    }

    if (!decision.ok) {
      blockedCount += 1;
      events.push({
        type: "quote_blocked",
        tier: step.tier,
        code: decision.code,
        message: decision.message,
        spentTotal: session.spentTotal,
      });

      if (
        !raiseSuggested &&
        (decision.code === "session_rule_exceeded" ||
          decision.code === "session_total_exceeded")
      ) {
        raiseSuggested = true;
        const raise = await composeRaiseAsk({
          code: decision.code,
          message: decision.message,
          vendor: offer.vendor,
          tier: step.tier,
          priceUsdc: offer.priceUsdc,
          maxAmountPerTx: session.proposal.maxAmountPerTx,
          maxTotalAmount: session.proposal.maxTotalAmount,
          spentTotal: session.spentTotal,
        });
        events.push({
          type: "raise_ask",
          summary: raise.summary,
          suggestedMaxPerTx: raise.suggestedMaxPerTx,
          source: raise.source,
        });
      }

      if (
        decision.code === "session_rule_exceeded" ||
        decision.code === "session_total_exceeded"
      ) {
        break;
      }
      continue;
    }

    recordPayment(session, step.tier, offer.priceUsdc, url);
    paidCount += 1;

    const quote = {
      vendor: offer.vendor,
      mark: offer.mark,
      category: offer.category,
      city: plan.mandate.city,
      job: plan.mandate.job,
      areaM2: plan.mandate.areaM2,
      pricePerM2: offer.pricePerM2,
      estimatedTotalEur: estimateTotalEur(offer, plan.mandate.areaM2),
      leadDays: offer.leadDays,
      exclusions: offer.exclusions,
      summary: offer.summary,
      paidUsdcTest: offer.priceUsdc,
    };

    events.push({
      type: "quote_paid",
      tier: step.tier,
      amountUsdc: offer.priceUsdc,
      vendor: offer.vendor,
      quote,
      spentTotal: session.spentTotal,
    });
  }

  events.push({
    type: "done",
    paidCount,
    blockedCount,
    spentTotal: session.spentTotal,
    sessionStatus: session.status,
  });

  return {
    session: {
      id: session.id,
      token: session.token,
      status: session.status,
      spentTotal: session.spentTotal,
      expiresAt: session.expiresAt,
      payments: session.payments,
    },
    events,
  };
}
