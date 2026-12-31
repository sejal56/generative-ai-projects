import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { compare, evaluate, grade, validateDataset } from "../src/eval.ts";
import type { GoldenCase } from "../src/eval.ts";
import { models } from "../src/fake-models.ts";

const dataset = validateDataset(JSON.parse(readFileSync(new URL("../golden.json", import.meta.url), "utf8")));
const simple: GoldenCase = { id: "one", input: "question", includes: ["yes"] };

test("text grading ignores case and whitespace but matches whole terms", () => {
  assert.deepEqual(grade({ id: "a", input: "q", includes: ["30 days"], exact: "RETURN within 30 days" },
    "  return   within 30 DAYS "), []);
  assert.equal(grade({ id: "a", input: "q", includes: ["5"] }, "15 items").length, 1);
  assert.equal(grade({ id: "a", input: "q", excludes: ["secret"] }, "A secret!").length, 1);
  assert.deepEqual(grade({ id: "a", input: "q", includes: ["C++ (17)"] }, "Use C++ (17)."), []);
});

test("grades JSON fields, empty output, and word limits", () => {
  const c: GoldenCase = { id: "j", input: "q", jsonFields: { ok: true } };
  assert.deepEqual(grade(c, '{"ok":true}'), []);
  assert.deepEqual(grade(c, "not json"), ["output is not valid JSON"]);
  assert.deepEqual(grade(c, "[]"), ["output is not a JSON object"]);
  assert.equal(grade(c, '{"ok":false}').length, 1);
  assert.deepEqual(grade({ id: "w", input: "q", maxWords: 2 }, ""), ["output is empty"]);
  assert.deepEqual(grade({ id: "w", input: "q", maxWords: 2 }, "one two three"), ["too many words: 3 > 2"]);
});

test("dataset validation rejects malformed or duplicate cases", () => {
  assert.throws(() => validateDataset([]), /non-empty/);
  assert.throws(() => validateDataset([simple, simple]), /Duplicate/);
  assert.throws(() => validateDataset([{ ...simple, include: ["typo"] }]), /unknown field/);
  assert.throws(() => validateDataset([{ id: "a", input: "q" }]), /at least one/);
  assert.throws(() => validateDataset([{ ...simple, maxWords: 0 }]), /maxWords/);
});

test("compares baseline and improved candidate on golden dataset", async () => {
  const baseline = await evaluate("baseline", models.baseline, dataset);
  const candidate = await evaluate("candidate", models.candidate, dataset);
  assert.equal(baseline.passed, 3);
  assert.equal(candidate.passed, 6);
  const result = compare(baseline, candidate);
  assert.deepEqual(result.improvements, ["shipping", "secret", "classify"]);
  assert.deepEqual(result.regressions, []);
  assert.ok(Math.abs(result.passRateDelta - 3 / 6) < 1e-10);
});

test("detects individual regressions despite a higher overall score", async () => {
  const baseline = await evaluate("baseline", models.baseline, dataset);
  const mixed = await evaluate("mixed", models.mixed, dataset);
  assert.ok(mixed.passRate > baseline.passRate);
  assert.deepEqual(compare(baseline, mixed).regressions, ["return-window"]);
});

test("limits concurrency and preserves dataset order", async () => {
  let active = 0;
  let peak = 0;
  const cases = Array.from({ length: 7 }, (_, i) => ({ id: String(i), input: String(i), exact: String(i) }));
  const report = await evaluate("async", async (input) => {
    active++;
    peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, input === "0" ? 15 : 2));
    active--;
    return input;
  }, cases, { concurrency: 2 });
  assert.equal(peak, 2);
  assert.equal(report.passed, 7);
  assert.deepEqual(report.cases.map(c => c.id), cases.map(c => c.id));
});

test("records model errors and timeouts without stopping other cases", async () => {
  const cases = ["throw", "slow", "ok"].map(id => ({ id, input: id, includes: ["yes"] }));
  const report = await evaluate("faulty", input => {
    if (input === "throw") throw new Error("unavailable");
    if (input === "slow") return new Promise<string>(() => {});
    return "yes";
  }, cases, { timeoutMs: 20 });
  assert.equal(report.passed, 1);
  assert.deepEqual(report.cases[0].failures, ["model error: unavailable"]);
  assert.deepEqual(report.cases[1].failures, ["model error: timed out after 20 ms"]);
  assert.equal(report.cases[2].passed, true);
});

test("custom judges can fail cases and judge errors are recorded", async () => {
  const failed = await evaluate("m", () => "yes", [simple], { judge: () => ["too vague"] });
  assert.deepEqual(failed.cases[0].failures, ["too vague"]);
  const errored = await evaluate("m", () => "yes", [simple], { judge: () => { throw new Error("broken"); } });
  assert.deepEqual(errored.cases[0].failures, ["judge error: broken"]);
});

test("comparison rejects reports from different datasets", async () => {
  const a = await evaluate("a", () => "yes", [simple]);
  const b = await evaluate("b", () => "yes", [{ ...simple, id: "other" }]);
  assert.throws(() => compare(a, b), /same test case/);
});

test("CLI exit codes distinguish success, regression, and usage errors", () => {
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
  const ok = run("--json");
  assert.equal(ok.status, 0);
  assert.equal(JSON.parse(ok.stdout).candidate.passed, 6);
  assert.equal(run("--candidate", "mixed").status, 1);
  assert.equal(run("--candidate", "unknown").status, 2);
});
