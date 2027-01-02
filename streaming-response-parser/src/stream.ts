import { SseParser } from "./sse.ts";

export type StreamSource = (
  signal: AbortSignal
) => AsyncIterable<Uint8Array> | Promise<AsyncIterable<Uint8Array>>;

export interface StreamOptions {
  signal?: AbortSignal;
  /** Maximum time allowed for the whole response. */
  timeoutMs?: number;
  /** Maximum time allowed between received byte chunks. */
  idleTimeoutMs?: number;
  maxEventChars?: number;
  onDelta?: (delta: string, text: string) => void;
}

export type StopReason = "completed" | "cancelled" | "timeout" | "idle_timeout" | "error";

export class StreamError extends Error {
  readonly reason: Exclude<StopReason, "completed">;
  readonly partialText: string;
  readonly chunks: number;

  constructor(
    reason: Exclude<StopReason, "completed">,
    message: string,
    partialText: string,
    chunks: number,
    cause?: unknown,
  ) {
    super(message, { cause });
    this.name = "StreamError";
    this.reason = reason;
    this.partialText = partialText;
    this.chunks = chunks;
  }
}

export interface StreamResult {
  text: string;
  chunks: number;
  finishReason: string | null;
}

type Stop = { reason: "cancelled" | "timeout" | "idle_timeout"; message: string };

const defaults = { timeoutMs: 30_000, idleTimeoutMs: 5_000 };

export async function assembleResponse(
  source: StreamSource,
  options: StreamOptions = {},
): Promise<StreamResult> {
  const timeoutMs = options.timeoutMs ?? defaults.timeoutMs;
  const idleTimeoutMs = options.idleTimeoutMs ?? defaults.idleTimeoutMs;
  for (const [name, value] of Object.entries({ timeoutMs, idleTimeoutMs })) {
    if (!Number.isSafeInteger(value) || value < 1 || value > 2_147_483_647)
      throw new Error(name + " must be a positive integer no greater than 2147483647");
  }
  const parser = new SseParser(options.maxEventChars);
  const controller = new AbortController();
  let iterator: AsyncIterator<Uint8Array> | undefined;
  const parts: string[] = [];
  let text = "";
  let finishReason: string | null = null;
  let done = false;

  let totalTimer: ReturnType<typeof setTimeout> | undefined;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let stopped: Stop | undefined;
  let rejectStop!: (reason: Stop) => void;
  const stopPromise = new Promise<never>((_, reject) => { rejectStop = reject; });
  // Cancellation may happen before anything awaits this promise.
  void stopPromise.catch(() => {});

  const stop = (reason: Stop["reason"], message: string) => {
    if (stopped) return;
    stopped = { reason, message };
    controller.abort(new Error(message));
    rejectStop(stopped);
  };
  const onAbort = () => stop("cancelled", "Response stream was cancelled");
  const resetIdle = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => stop("idle_timeout", "Response stream was idle for too long"), idleTimeoutMs);
  };

  const wait = <T>(promise: PromiseLike<T> | T): Promise<T> =>
    Promise.race([Promise.resolve(promise), stopPromise]);

  const consume = (events: ReturnType<SseParser["push"]>) => {
    for (const event of events) {
      if (event.data === "[DONE]") {
        done = true;
        return;
      }
      let payload: unknown;
      try {
        payload = JSON.parse(event.data);
      } catch (cause) {
        throw new Error("Invalid JSON in SSE event", { cause });
      }
      if (!isRecord(payload)) throw new Error("SSE data must be a JSON object");
      if (event.event === "error" || payload.error != null) {
        const error = isRecord(payload.error) ? payload.error.message : payload.error;
        throw new Error("Model stream error: " + (typeof error === "string" ? error : "unknown error"));
      }
      if (event.event !== "message") continue;
      if (!Array.isArray(payload.choices)) throw new Error("SSE data must contain a choices array");
      const choice: unknown = payload.choices.find(
        (item: unknown) => isRecord(item) && (item.index === undefined || item.index === 0),
      );
      if (choice === undefined) continue;
      if (!isRecord(choice)) throw new Error("Invalid choice");
      if (choice.delta !== undefined) {
        if (!isRecord(choice.delta)) throw new Error("Invalid delta");
        const content = choice.delta.content;
        if (content !== undefined && content !== null) {
          if (typeof content !== "string") throw new Error("Delta content must be a string");
          if (content.length > 0) {
            parts.push(content);
            text += content;
            options.onDelta?.(content, text);
          }
        }
      }
      if (choice.finish_reason !== undefined && choice.finish_reason !== null) {
        if (typeof choice.finish_reason !== "string") throw new Error("Invalid finish reason");
        finishReason = choice.finish_reason;
      }
      if (stopped) throw stopped;
    }
  };

  try {
    if (options.signal?.aborted) onAbort();
    else options.signal?.addEventListener("abort", onAbort, { once: true });
    if (stopped) throw stopped;

    totalTimer = setTimeout(() => stop("timeout", "Response stream exceeded its total timeout"), timeoutMs);
    resetIdle();

    const stream = await wait(source(controller.signal));
    iterator = stream[Symbol.asyncIterator]();

    while (!done) {
      const next = await wait(iterator.next());
      if (stopped) throw stopped;
      if (next.done) {
        consume(parser.finish());
        break;
      }
      if (next.value.byteLength > 0) resetIdle();
      consume(parser.push(next.value));
    }

    if (!done && finishReason === null)
      throw new Error("Stream ended before the model finished its response");
    return { text, chunks: parts.length, finishReason };
  } catch (cause) {
    if (stopped)
      throw new StreamError(stopped.reason, stopped.message, text, parts.length, cause);
    throw new StreamError(
      "error",
      cause instanceof Error ? cause.message : String(cause),
      text,
      parts.length,
      cause,
    );
  } finally {
    clearTimeout(totalTimer);
    clearTimeout(idleTimer);
    options.signal?.removeEventListener("abort", onAbort);
    controller.abort();
    // Do not wait for cleanup: an uncooperative source may never settle.
    const current = iterator;
    if (current?.return) {
      try {
        void Promise.resolve(current.return()).catch(() => {});
      } catch {
        // Cleanup must not replace the result of the stream.
      }
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
