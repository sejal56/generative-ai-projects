import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeModel, fakeSummarize } from "../src/fake-model.ts";
import {
  ConversationMemory, estimateTokens,
  type Message, type MemoryOptions, type SummaryRequest,
} from "../src/memory.ts";

function create(overrides: Partial<MemoryOptions> = {}): ConversationMemory {
  return new ConversationMemory({
    systemPrompt: "You are a trip assistant",
    maxTokens: 100,
    reservedOutputTokens: 25,
    summaryTokens: 20,
    model: fakeModel,
    summarize: fakeSummarize,
    ...overrides,
  });
}

test("estimates words and punctuation", () => {
  assert.equal(estimateTokens(""), 0);
  assert.equal(estimateTokens("Hello, Kyoto!"), 4);
});

test("keeps recent messages without summarizing while they fit", async () => {
  let summaries = 0;
  const memory = create({
    summarize: (request) => { summaries++; return fakeSummarize(request); },
  });
  await memory.send("I want to visit Kyoto");
  const result = await memory.send("What do you remember?");
  assert.equal(summaries, 0);
  assert.equal(result.reply, "destination: Kyoto");
  assert.deepEqual(result.context.messages.map((m) => m.role),
    ["system", "user", "assistant", "user"]);
  assert.equal(memory.snapshot().recent.length, 2);
});

test("summarizes older turns and recalls facts across a long conversation", async () => {
  const memory = create();
  await memory.send("I want to visit Kyoto");
  await memory.send("My budget is 800 dollars");
  await memory.send("I prefer vegetarian food");
  for (let i = 0; i < 12; i++) {
    const result = await memory.send("Suggest activity number " + i + " for my afternoon");
    assert.ok(result.context.inputTokens + 25 <= 100);
    const measured = result.context.messages.reduce((n, m) => n + estimateTokens(m.content) + 3, 0);
    assert.equal(result.context.inputTokens, measured);
  }
  const result = await memory.send("What do you remember?");
  assert.ok(memory.snapshot().compactions >= 2);
  assert.match(result.reply, /destination: Kyoto/);
  assert.match(result.reply, /budget: 800 dollars/);
  assert.match(result.reply, /food: vegetarian/);
});

test("rolling summary receives previous summary and complete chronological turns", async () => {
  const requests: SummaryRequest[] = [];
  const memory = create({
    summarize: (request) => {
      requests.push(structuredClone(request));
      return fakeSummarize(request);
    },
  });
  await memory.send("I want to visit Kyoto");
  for (let i = 0; i < 8; i++) await memory.send("Tell me about attraction number " + i);
  await memory.send("My budget is 500 dollars");
  assert.ok(requests.length >= 2);
  assert.equal(requests[0].previousSummary, "");
  assert.match(requests[1].previousSummary, /destination=Kyoto/);
  for (const request of requests) {
    assert.equal(request.maxTokens, 20);
    for (const turn of request.turns) {
      assert.equal(turn.assistant, "Noted for your trip planning");
    }
  }
  const summarized = requests.flatMap((r) => r.turns.map((t) => t.user));
  const all = [...summarized, ...memory.snapshot().recent.map((t) => t.user)];
  assert.deepEqual(all, [
    "I want to visit Kyoto",
    ...Array.from({ length: 8 }, (_, i) => "Tell me about attraction number " + i),
    "My budget is 500 dollars",
  ]);
});

test("compacts a long history while retaining the newest fitting turns", async () => {
  const memory = create({ maxTokens: 150 });
  await memory.send("I want to visit Kyoto");
  for (const word of ["one", "two", "three", "four"]) {
    await memory.send("question " + word);
  }
  const before = memory.snapshot().recent;
  await memory.send("Please describe " + "something ".repeat(45));
  const after = memory.snapshot();
  assert.ok(after.compactions > 0);
  assert.ok(after.recent.length >= 2);
  const retained = after.recent.slice(0, -1);
  assert.deepEqual(retained, before.slice(before.length - retained.length));
});

test("rejects empty and oversized input without changing memory", async () => {
  let calls = 0;
  const memory = create({ model: () => { calls++; return "ok"; } });
  await memory.send("hello");
  const before = memory.snapshot();
  await assert.rejects(memory.send("  "), /must not be empty/);
  await assert.rejects(memory.send("word ".repeat(200)), /too large/);
  assert.deepEqual(memory.snapshot(), before);
  assert.equal(calls, 1);
});

async function fill(memory: ConversationMemory): Promise<void> {
  await memory.send("I want to visit Kyoto");
  await memory.send("My budget is 800 dollars");
}

test("failed model call rolls back a new summary and later requests still work", async () => {
  let fail = false;
  const memory = create({
    model: (messages) => {
      if (fail) throw new Error("model unavailable");
      return fakeModel(messages);
    },
  });
  await fill(memory);
  const before = memory.snapshot();
  fail = true;
  await assert.rejects(memory.send("detail ".repeat(35)), /model unavailable/);
  assert.deepEqual(memory.snapshot(), before);
  fail = false;
  await memory.send("detail ".repeat(35));
  assert.equal(memory.snapshot().compactions, 1);
});

test("invalid summaries are rejected without losing history", async () => {
  for (const summary of ["", "word ".repeat(30)]) {
    const memory = create({ summarize: () => summary });
    await fill(memory);
    const before = memory.snapshot();
    await assert.rejects(memory.send("detail ".repeat(35)), /summar/i);
    assert.deepEqual(memory.snapshot(), before);
  }
});

test("rejects model replies larger than the reserved output space", async () => {
  const memory = create({ model: () => "word ".repeat(23) });
  await assert.rejects(memory.send("hello"), /reserved output budget/);
  assert.deepEqual(memory.snapshot().recent, []);
  const allowed = create({ model: () => "word ".repeat(22) });
  await allowed.send("hello");
  assert.equal(allowed.snapshot().recent.length, 1);
});

test("serializes concurrent messages in order", async () => {
  const seen: number[] = [];
  const memory = create({
    model: async (messages: Message[]) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      seen.push(messages.length);
      return "ok";
    },
  });
  await Promise.all([memory.send("first"), memory.send("second"), memory.send("third")]);
  assert.deepEqual(seen, [2, 4, 6]);
  assert.deepEqual(memory.snapshot().recent.map((t) => t.user), ["first", "second", "third"]);
});

test("snapshots cannot mutate internal memory", async () => {
  const memory = create();
  await memory.send("hello");
  const snapshot = memory.snapshot();
  snapshot.recent[0].user = "changed";
  assert.equal(memory.snapshot().recent[0].user, "hello");
});

test("validates configuration", () => {
  assert.throws(() => create({ maxTokens: 0 }), /positive integer/);
  assert.throws(() => create({ summaryTokens: 1.5 }), /positive integer/);
  assert.throws(() => create({ maxTokens: 30 }), /too small/);
  assert.throws(() => create({ systemPrompt: " " }), /systemPrompt/);
});
