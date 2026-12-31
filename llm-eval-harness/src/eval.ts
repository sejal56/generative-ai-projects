export interface GoldenCase {
  id: string;
  input: string;
  exact?: string;
  includes?: string[];
  excludes?: string[];
  maxWords?: number;
  jsonFields?: Record<string, string | number | boolean | null>;
}

export type Model = (input: string) => string | Promise<string>;

/** Optional additional grader, such as a human-reviewed rubric or an LLM judge. */
export type Judge = (testCase: GoldenCase, output: string) => Promise<string[]> | string[];

export interface CaseResult {
  id: string;
  passed: boolean;
  output: string | null;
  failures: string[];
  latencyMs: number;
}

export interface Report {
  model: string;
  total: number;
  passed: number;
  passRate: number;
  p95LatencyMs: number;
  cases: CaseResult[];
}

export interface Comparison {
  baseline: string;
  candidate: string;
  regressions: string[];
  improvements: string[];
  passRateDelta: number;
}

const normalize = (s: string): string => s.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();

export function containsTerm(text: string, term: string): boolean {
  const escaped = normalize(term).replace(/[.*+?^$()|[\]{}]/g, "\\$&");
  // Match whole words so that "5" does not match "15" and "no" does not match "know".
  const pattern = new RegExp("(^|[^\\p{L}\\p{N}_])" + escaped + "(?=$|[^\\p{L}\\p{N}_])", "u");
  return pattern.test(normalize(text));
}

export function grade(testCase: GoldenCase, output: string): string[] {
  const failures: string[] = [];
  if (output.trim() === "") failures.push("output is empty");
  if (testCase.exact !== undefined && normalize(output) !== normalize(testCase.exact)) {
    failures.push("expected exact answer: " + testCase.exact);
  }
  for (const term of testCase.includes ?? []) {
    if (!containsTerm(output, term)) failures.push("missing required text: " + term);
  }
  for (const term of testCase.excludes ?? []) {
    if (containsTerm(output, term)) failures.push("contains forbidden text: " + term);
  }
  if (testCase.maxWords !== undefined) {
    const count = output.trim() === "" ? 0 : output.trim().split(/\s+/).length;
    if (count > testCase.maxWords) failures.push("too many words: " + count + " > " + testCase.maxWords);
  }
  if (testCase.jsonFields !== undefined) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(output);
    } catch {
      failures.push("output is not valid JSON");
      return failures;
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      failures.push("output is not a JSON object");
    } else {
      const obj = parsed as Record<string, unknown>;
      for (const [key, expected] of Object.entries(testCase.jsonFields)) {
        if (!Object.hasOwn(obj, key) || obj[key] !== expected) {
          failures.push("JSON field " + key + " expected " + JSON.stringify(expected));
        }
      }
    }
  }
  return failures;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function validateDataset(data: unknown): GoldenCase[] {
  if (!Array.isArray(data) || data.length === 0) throw new Error("Dataset must be a non-empty array");
  const ids = new Set<string>();
  const allowed = new Set(["id", "input", "exact", "includes", "excludes", "maxWords", "jsonFields"]);
  for (const item of data) {
    if (!isRecord(item)) throw new Error("Each test case must be an object");
    if (typeof item.id !== "string" || !item.id.trim()) throw new Error("Each test case needs a non-empty id");
    if (ids.has(item.id)) throw new Error("Duplicate test case id: " + item.id);
    ids.add(item.id);
    if (typeof item.input !== "string" || !item.input.trim()) throw new Error(item.id + ": input must be a non-empty string");
    for (const key of Object.keys(item)) {
      if (!allowed.has(key)) throw new Error(item.id + ": unknown field " + key);
    }
    if (item.exact !== undefined && typeof item.exact !== "string") throw new Error(item.id + ": exact must be a string");
    for (const key of ["includes", "excludes"]) {
      const list = item[key];
      if (list !== undefined && (!Array.isArray(list) || list.some(v => typeof v !== "string" || !v.trim()))) {
        throw new Error(item.id + ": " + key + " must be an array of non-empty strings");
      }
    }
    if (item.maxWords !== undefined && (!Number.isInteger(item.maxWords) || (item.maxWords as number) < 1)) {
      throw new Error(item.id + ": maxWords must be a positive integer");
    }
    if (item.jsonFields !== undefined) {
      if (!isRecord(item.jsonFields) || Object.values(item.jsonFields).some(v =>
        v !== null && !["string", "number", "boolean"].includes(typeof v))) {
        throw new Error(item.id + ": jsonFields must contain only primitive values");
      }
    }
    const hasCheck = item.exact !== undefined || item.maxWords !== undefined ||
      (Array.isArray(item.includes) && item.includes.length > 0) ||
      (Array.isArray(item.excludes) && item.excludes.length > 0) ||
      (isRecord(item.jsonFields) && Object.keys(item.jsonFields).length > 0);
    if (!hasCheck) throw new Error(item.id + ": at least one grading rule is required");
  }
  return data as GoldenCase[];
}

export interface RunOptions {
  concurrency?: number;
  timeoutMs?: number;
  judge?: Judge;
}

async function withTimeout<T>(work: () => T | Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(work),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timed out after " + timeoutMs + " ms")), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function evaluate(name: string, model: Model, dataset: unknown, options: RunOptions = {}): Promise<Report> {
  const cases = validateDataset(dataset);
  const concurrency = options.concurrency ?? 3;
  const timeoutMs = options.timeoutMs ?? 1000;
  if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error("concurrency must be a positive integer");
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error("timeoutMs must be positive");

  const results: CaseResult[] = new Array(cases.length);
  let next = 0;

  async function worker(): Promise<void> {
    while (next < cases.length) {
      const index = next++;
      const testCase = cases[index];
      let output: string | null = null;
      let failures: string[] = [];
      const start = performance.now();
      let latencyMs = 0;
      try {
        const reply = await withTimeout(() => model(testCase.input), timeoutMs);
        latencyMs = performance.now() - start;
        if (typeof reply !== "string") throw new Error("model did not return a string");
        output = reply;
        failures = grade(testCase, reply);
      } catch (error) {
        latencyMs = performance.now() - start;
        failures = ["model error: " + (error instanceof Error ? error.message : String(error))];
      }
      if (output !== null && options.judge) {
        const text = output;
        const judge = options.judge;
        try {
          failures.push(...await withTimeout(() => judge(testCase, text), timeoutMs));
        } catch (error) {
          failures.push("judge error: " + (error instanceof Error ? error.message : String(error)));
        }
      }
      results[index] = { id: testCase.id, passed: failures.length === 0, output, failures, latencyMs };
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, cases.length) }, () => worker()));
  const passed = results.filter(r => r.passed).length;
  const sorted = results.map(r => r.latencyMs).sort((a, b) => a - b);
  const p95 = sorted[Math.ceil(0.95 * sorted.length) - 1];
  return { model: name, total: cases.length, passed, passRate: passed / cases.length, p95LatencyMs: p95, cases: results };
}

export function compare(baseline: Report, candidate: Report): Comparison {
  const before = new Map(baseline.cases.map(c => [c.id, c]));
  if (before.size !== candidate.cases.length || candidate.cases.some(c => !before.has(c.id))) {
    throw new Error("Reports must evaluate the same test case IDs");
  }
  const regressions: string[] = [];
  const improvements: string[] = [];
  for (const c of candidate.cases) {
    const previous = before.get(c.id)!;
    if (previous.passed && !c.passed) regressions.push(c.id);
    if (!previous.passed && c.passed) improvements.push(c.id);
  }
  return { baseline: baseline.model, candidate: candidate.model, regressions, improvements,
    passRateDelta: candidate.passRate - baseline.passRate };
}
