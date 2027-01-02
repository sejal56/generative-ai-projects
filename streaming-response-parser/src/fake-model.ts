import type { StreamSource } from "./stream.ts";

export interface FakeOptions {
  /** Number of bytes per chunk. Small chunks split UTF-8 characters and SSE lines. */
  chunkSize?: number;
  delayMs?: number;
  /** Stop sending after the first content event and wait for cancellation. */
  stall?: boolean;
  /** Simulate an error event from the model. */
  fail?: boolean;
  onClose?: () => void;
}

export function encodeEvent(data: unknown, event?: string): string {
  const prefix = event ? "event: " + event + "\n" : "";
  const value = typeof data === "string" ? data : JSON.stringify(data);
  return prefix + value.split("\n").map((line) => "data: " + line).join("\n") + "\n\n";
}

export function fakeModel(tokens: string[], options: FakeOptions = {}): StreamSource {
  const chunkSize = options.chunkSize ?? 7;
  const delayMs = options.delayMs ?? 0;
  if (!Number.isSafeInteger(chunkSize) || chunkSize < 1)
    throw new Error("chunkSize must be a positive integer");

  return async function* (signal: AbortSignal) {
    try {
      let wire = ": connected\n\n";
      wire += encodeEvent({ choices: [{ index: 0, delta: { role: "assistant" } }] });
      for (const token of tokens)
        wire += encodeEvent({ choices: [{ index: 0, delta: { content: token } }] });

      const initial = tokens.length > 0
        ? ": connected\n\n" + encodeEvent({ choices: [{ index: 0, delta: { content: tokens[0] } }] })
        : wire;
      wire += encodeEvent({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
      wire += encodeEvent("[DONE]");

      if (options.fail)
        wire = initial + encodeEvent({ error: { message: "Simulated model failure" } }, "error");
      if (options.stall) wire = initial;

      const bytes = new TextEncoder().encode(wire);
      for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        if (signal.aborted) return;
        if (delayMs > 0) await sleep(delayMs, signal);
        if (signal.aborted) return;
        yield bytes.slice(offset, offset + chunkSize);
      }
      if (options.stall && !signal.aborted) {
        await new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => resolve(), { once: true });
        });
      }
    } finally {
      options.onClose?.();
    }
  };
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
  });
}
