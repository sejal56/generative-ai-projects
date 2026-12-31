# LLM Evaluation Harness with Golden Tests (TypeScript)

## Purpose
Decide whether changing a prompt or model actually improves an AI application. This harness runs two versions against the same fixed set of questions and expected answers, then reports improvements and regressions.

## Concept
- **Golden dataset**: `golden.json` contains support questions with expected behavior: exact answers, required and forbidden text, word limits, and JSON fields.
- **Deterministic grading**: most checks are repeatable. An optional `Judge` function can add another scoring rule, for example an LLM-as-a-judge.
- **Case-by-case comparison**: a candidate can raise the overall pass rate while breaking a previously correct answer. The harness reports that regression.
- **Bounded concurrency and timeouts**: several cases run in parallel, results keep their original order, and errors or timeouts count as failures.
- **Reporting**: pass rate and 95th-percentile latency, as text or JSON. Exit code 1 makes the command usable as a CI regression gate.

**No paid API is used.** `src/fake-models.ts` contains local, recorded fake responses for three simulated prompt versions. The latency figures only measure this local simulation. Connect a real model by passing any `(input: string) => Promise<string>` function to `evaluate()`.

Uses only the Node.js standard library (Node.js 22.18+ or 24, which runs TypeScript directly). No packages need to be installed.

## How to run
```bash
npm run demo

# JSON output
node src/cli.ts --json

# A candidate with a higher score but one regression: exits with code 1
node src/cli.ts --candidate mixed

# Use your own dataset (the fake models only answer the bundled questions)
node src/cli.ts --dataset golden.json
```

## How to test
```bash
npm test
```
