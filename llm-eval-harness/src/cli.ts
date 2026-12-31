import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { compare, evaluate } from "./eval.ts";
import { models } from "./fake-models.ts";

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      candidate: { type: "string", default: "candidate" },
      dataset: { type: "string" },
      json: { type: "boolean", default: false },
    },
  });
  const name = values.candidate!;
  if (!Object.hasOwn(models, name)) throw new Error("Unknown model: " + name + ". Choose baseline, candidate, or mixed.");

  const path = values.dataset ?? new URL("../golden.json", import.meta.url);
  const dataset: unknown = JSON.parse(await readFile(path, "utf8"));
  const baseline = await evaluate("baseline", models.baseline, dataset);
  const candidate = await evaluate(name, models[name], dataset);
  const comparison = compare(baseline, candidate);

  if (values.json) {
    console.log(JSON.stringify({ baseline, candidate, comparison }, null, 2));
  } else {
    for (const report of [baseline, candidate]) {
      console.log(report.model + ": " + report.passed + "/" + report.total + " passed (" +
        (report.passRate * 100).toFixed(1) + "%), p95 latency " + report.p95LatencyMs.toFixed(2) + " ms");
      for (const c of report.cases) {
        if (!c.passed) console.log("  FAIL " + c.id + ": " + c.failures.join("; "));
      }
    }
    console.log("Improvements: " + (comparison.improvements.join(", ") || "none"));
    console.log("Regressions: " + (comparison.regressions.join(", ") || "none"));
  }
  // Fail like a CI gate if the candidate breaks a previously passing case.
  if (comparison.regressions.length > 0) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
});
