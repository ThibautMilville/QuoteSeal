import { z } from "zod";

export const GraphStepAuditSchema = z.object({
  stepId: z.string(),
  kind: z.enum(["prompt", "script"]),
  status: z.enum(["success", "failed", "skipped"]),
  durationMs: z.number().optional(),
  case: z.string().nullable().optional(),
  outputPreview: z.string().optional(),
  model: z.string().optional(),
});

export const PaymentGraphOutputSchema = z.object({
  action: z.enum(["pay", "block"]),
  code: z.enum([
    "ok",
    "session_rule_exceeded",
    "session_total_exceeded",
    "session_endpoint_forbidden",
  ]),
  risk: z.enum(["pay", "over_per_quote", "over_total", "endpoint_forbidden"]),
  raiseSummary: z.string().nullable(),
  suggestedMaxPerTx: z.number().nullable(),
}).superRefine((value, ctx) => {
  if (value.action !== "pay") return;
  if (value.code !== "ok" || value.risk !== "pay") {
    ctx.addIssue({
      code: "custom",
      message: "A pay action must come from an ok script result",
    });
  }
  if (value.raiseSummary !== null || value.suggestedMaxPerTx !== null) {
    ctx.addIssue({
      code: "custom",
      message: "A pay action must leave raise fields null",
    });
  }
});

export type GraphStepAudit = z.infer<typeof GraphStepAuditSchema>;

export const GraphRunAuditSchema = z.object({
  graphId: z.string(),
  runId: z.string().optional(),
  mode: z.enum(["console", "local", "inference"]),
  steps: z.array(GraphStepAuditSchema),
});

export type GraphRunAudit = z.infer<typeof GraphRunAuditSchema>;