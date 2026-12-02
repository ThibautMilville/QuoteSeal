import { readFileSync } from "fs";
import path from "path";
import { SCRIPT_NODE_SOURCES } from "@/shared/serv/graph-sharding/script-nodes";
import type { GraphDocument } from "@/shared/serv/graph-sharding/console-api";

const CODE_PLACEHOLDERS: Record<string, keyof typeof SCRIPT_NODE_SOURCES> = {
  __VALIDATE_MANDATE_INPUT__: "validate_mandate_input",
  __REBUILD_EXECUTABLE_PLAN__: "rebuild_executable_plan",
  __AUTHORIZE_PAYMENT_CHECK__: "authorize_payment_check",
  __ASSEMBLE_MANDATE_OUTPUT__: "assemble_mandate_output",
  __PAY_ALLOWED__: "pay_allowed",
  __BLOCK_ENDPOINT__: "block_endpoint",
  __FORMAT_RAISE_BLOCK__: "format_raise_block",
};

export const GRAPH_FILES = {
  mandate: "quote-seal-mandate.graph.json",
  payment: "quote-seal-payment.graph.json",
} as const;

function graphDir(): string {
  return path.join(
    process.cwd(),
    "src/shared/serv/graph-sharding/graphs",
  );
}

export function loadGraphDefinition(
  which: keyof typeof GRAPH_FILES,
): GraphDocument {
  const raw = readFileSync(path.join(graphDir(), GRAPH_FILES[which]), "utf8");
  const doc = JSON.parse(raw) as GraphDocument;
  return hydrateGraphCodes(doc);
}

export function hydrateGraphCodes(doc: GraphDocument): GraphDocument {
  return {
    ...doc,
    steps: doc.steps.map((step) => {
      const code = step.code;
      if (typeof code !== "string" || !code.startsWith("__")) return step;
      const key = CODE_PLACEHOLDERS[code];
      if (!key) return step;
      return { ...step, code: SCRIPT_NODE_SOURCES[key] };
    }),
  };
}