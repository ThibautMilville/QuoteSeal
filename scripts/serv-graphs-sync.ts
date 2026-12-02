/**
 * Sync QuoteSeal OpenServ graphs to console-api.openserv.ai.
 * Usage: npm run serv:graphs:sync
 * Requires SERV_API_KEY (Bearer). Optional: SERV_GRAPH_MANDATE_ID, SERV_GRAPH_PAYMENT_ID for update.
 */
import { existsSync, readFileSync } from "fs";
import path from "path";

function loadEnvLocal() {
  const file = path.join(process.cwd(), ".env.local");
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim();
    if (!process.env[key]) process.env[key] = value;
  }
}

loadEnvLocal();
import {
  createGraph,
  listGraphs,
  updateGraph,
} from "../src/shared/serv/graph-sharding/console-api";
import {
  GRAPH_FILES,
  hydrateGraphCodes,
  loadGraphDefinition,
} from "../src/shared/serv/graph-sharding/definitions";

async function syncOne(
  label: keyof typeof GRAPH_FILES,
  envIdKey: "SERV_GRAPH_MANDATE_ID" | "SERV_GRAPH_PAYMENT_ID",
) {
  const doc = loadGraphDefinition(label);
  const existingId = process.env[envIdKey]?.trim();

  if (existingId) {
    const updated = await updateGraph(existingId, {
      name: doc.name,
      steps: doc.steps,
      entryStepId: doc.entryStepId,
      maxSteps: doc.maxSteps,
      inputSchema: doc.inputSchema,
      outputSchema: doc.outputSchema,
    });
    console.log(`[${label}] updated ${updated.publicId || updated._id}`);
    console.log(`  set ${envIdKey}=${updated._id}`);
    return updated._id;
  }

  const created = await createGraph(doc);
  console.log(`[${label}] created ${created.publicId || created._id}`);
  console.log(`  set ${envIdKey}=${created._id}`);
  return created._id;
}

async function main() {
  const key = process.env.SERV_API_KEY?.trim();
  if (!key) {
    console.error(
      "SERV_API_KEY missing - dry listing local graph JSON only (no API call).",
    );
    for (const label of Object.keys(GRAPH_FILES) as Array<
      keyof typeof GRAPH_FILES
    >) {
      const doc = hydrateGraphCodes(loadGraphDefinition(label));
      console.log(
        `[${label}] ${doc.name} - ${doc.steps.length} steps (local OK)`,
      );
    }
    process.exit(0);
  }

  try {
    const graphs = (await listGraphs()) as Array<{ name?: string; _id: string }>;
    console.log(`Console graphs visible: ${graphs.length}`);
  } catch (err) {
    console.warn(
      "listGraphs failed. console-api uses the browser session, not the inference key. Copy each gr_ id from the graph settings in the console, then set SERV_GRAPH_MANDATE_ID and SERV_GRAPH_PAYMENT_ID.",
      err instanceof Error ? err.message : err,
    );
    process.exit(0);
  }

  const mandateId = await syncOne("mandate", "SERV_GRAPH_MANDATE_ID");
  const paymentId = await syncOne("payment", "SERV_GRAPH_PAYMENT_ID");

  console.log("\nAdd to .env.local:");
  console.log(`SERV_USE_GRAPH_SHARDING=true`);
  console.log(`SERV_GRAPH_MANDATE_ID=${mandateId}`);
  console.log(`SERV_GRAPH_PAYMENT_ID=${paymentId}`);
  console.log(
    "\nInference calls use public gr_ id from graph details after sync (optional SERV_GRAPH_*_PUBLIC_ID).",
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});