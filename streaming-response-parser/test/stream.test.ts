import assert from "node:assert/strict";
import test from "node:test";
import { encodeEvent, fakeModel } from "../src/fake-model.ts";
import { SseParser } from "../src/sse.ts";
import { assembleResponse, StreamError, type StopReason, type StreamSource } from "../src/stream.ts";

const bytes = (text: string) => new TextEncoder().encode(text);
const delta = (content: string) => encodeEvent({ choices: [{ index: 0, delta: { content } }] });

function source(...chunks: Uint8Array[]): StreamSource {
  return async function* () {
    yield* chunks;
  };
}

function rejectsWith(reason: StopReason, partialText?: string) {
  return (error: unknown) => {
    assert.ok(error instanceof StreamError);
    assert.equal(error.reason, reason, error.message);
    if (partialText !== undefined) assert.equal(error.partialText, partialText);
    return true;
  };
}

test("assembles tokens even when every byte is a separate chunk", async () => {
  const seen: string[] = [];
  const result = await assembleResponse(
    fakeModel(["Hello", " ", "☕", "你好"], { chunkSize: 1 }),
    { onDelta: (part) => seen.push(part) },
  );
  assert.deepEqual(result, { text: "Hello ☕你好", chunks: 4, finishReason: "stop" });
  assert.deepEqual(seen, ["Hello", " ", "☕", "你好"]);
});

test("parses multiline data, comments, IDs and mixed line endings", () => {
  const parser = new SseParser();
  const events = [
    ...parser.push(bytes("\uFEFF: heartbeat\r")),
    ...parser.push(bytes("\nid: 7\r\nevent: update\rdata: first\ndata:  second\ndata\n\n")),
    ...parser.finish(),
  ];
  assert.deepEqual(events, [{ event: "update", data: "first\n second\n", id: "7" }]);
});

test("ignores usage events and other choices", async () => {
  const wire = delta("A")
    + encodeEvent({ choices: [{ index: 1, delta: { content: "ignored" } }] })
    + encodeEvent({ choices: [], usage: { total_tokens: 3 } })
    + encodeEvent("[DONE]");
  assert.equal((await assembleResponse(source(bytes(wire)))).text, "A");
});

test("accepts a finish reason when the stream ends without DONE", async () => {
  const wire = delta("A") + encodeEvent({ choices: [{ delta: {}, finish_reason: "length" }] });
  assert.deepEqual(await assembleResponse(source(bytes(wire))), {
    text: "A", chunks: 1, finishReason: "length",
  });
});

test("stops at DONE and closes the source", async () => {
  let closed = false;
  let extra = false;
  const stream: StreamSource = async function* () {
    try {
      yield bytes(delta("A") + encodeEvent("[DONE]") + delta("ignored"));
      extra = true;
      yield bytes(delta("also ignored"));
    } finally {
      closed = true;
    }
  };
  assert.equal((await assembleResponse(stream)).text, "A");
  assert.equal(closed, true);
  assert.equal(extra, false);
});

test("cancels a stalled stream and retains partial text", async () => {
  const controller = new AbortController();
  let closed = false;
  let receivedSignal: AbortSignal | undefined;
  const model = fakeModel(["first", "second"], {
    chunkSize: 1024,
    stall: true,
    onClose: () => { closed = true; },
  });
  // Yield separately so the first token is definitely delivered before cancellation.
  const stream: StreamSource = (signal) => {
    receivedSignal = signal;
    const inner = model(signal);
    setTimeout(() => controller.abort(), 10);
    return inner;
  };
  await assert.rejects(
    assembleResponse(stream, { signal: controller.signal }),
    rejectsWith("cancelled", "first"),
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(receivedSignal?.aborted, true);
  assert.equal(closed, true);
});

test("does not start an already cancelled request", async () => {
  const controller = new AbortController();
  controller.abort();
  let started = false;
  await assert.rejects(
    assembleResponse(() => { started = true; throw new Error("unreachable"); },
      { signal: controller.signal }),
    rejectsWith("cancelled", ""),
  );
  assert.equal(started, false);
});

test("callback can cancel during assembly", async () => {
  const controller = new AbortController();
  await assert.rejects(
    assembleResponse(fakeModel(["one", "two"]), {
      signal: controller.signal,
      onDelta: () => controller.abort(),
    }),
    rejectsWith("cancelled", "one"),
  );
});

test("idle timeout stops a stalled model", async () => {
  await assert.rejects(
    assembleResponse(fakeModel(["first"], { stall: true }), { idleTimeoutMs: 20 }),
    rejectsWith("idle_timeout", "first"),
  );
});

test("total timeout also limits a stream that keeps sending data", async () => {
  const stream: StreamSource = async function* () {
    for (let i = 0; i < 100; i++) {
      yield bytes(": heartbeat\n\n");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  await assert.rejects(
    assembleResponse(stream, { timeoutMs: 40, idleTimeoutMs: 1000 }),
    rejectsWith("timeout", ""),
  );
});

test("timeout works even if the source never resolves or ignores cancellation", async () => {
  await assert.rejects(
    assembleResponse(() => new Promise(() => {}), { timeoutMs: 15 }),
    rejectsWith("timeout"),
  );
  const uncooperative: StreamSource = () => ({
    [Symbol.asyncIterator]() {
      return {
        next: () => new Promise(() => {}),
        return: () => new Promise(() => {}),
      };
    },
  });
  await assert.rejects(
    assembleResponse(uncooperative, { idleTimeoutMs: 15 }),
    rejectsWith("idle_timeout"),
  );
});

test("reports model errors with partial output", async () => {
  await assert.rejects(
    assembleResponse(fakeModel(["partial", "unused"], { fail: true })),
    (error: unknown) => {
      rejectsWith("error", "partial")(error);
      assert.match((error as Error).message, /Simulated model failure/);
      return true;
    },
  );
});

test("rejects malformed, truncated and oversized streams", async () => {
  const cases = [
    bytes(delta("A") + "data: {bad}\n\n"),
    bytes(delta("A")),
    bytes(delta("A") + "data: [DONE]"),
    bytes(delta("A") + "data: []\n\n"),
    bytes(delta("A") + encodeEvent({ choices: [{ delta: { content: 3 } }] })),
    Uint8Array.from([...bytes(delta("A")), 0xff]),
    bytes(delta("A") + "data: " + "x".repeat(300)),
  ];
  for (const wire of cases) {
    await assert.rejects(
      assembleResponse(source(bytes(delta("A")), wire.slice(bytes(delta("A")).length)), { maxEventChars: 200 }),
      rejectsWith("error", "A"),
    );
  }
});

test("validates configuration before starting", async () => {
  await assert.rejects(assembleResponse(fakeModel([]), { timeoutMs: 0 }), /timeoutMs/);
  await assert.rejects(assembleResponse(fakeModel([]), { idleTimeoutMs: 1.5 }), /idleTimeoutMs/);
  await assert.rejects(assembleResponse(fakeModel([]), { maxEventChars: 0 }), /maxEventChars/);
});
