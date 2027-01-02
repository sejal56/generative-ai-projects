import { fakeModel } from "./fake-model.ts";
import { assembleResponse, StreamError } from "./stream.ts";

const tokens = ["Hello", ", ", "streaming", " ", "world", "! ", "Café ☕"];
const assembled = await assembleResponse(fakeModel(tokens, { chunkSize: 3 }));
console.log("Completed:", assembled);

const controller = new AbortController();
try {
  await assembleResponse(fakeModel(tokens, { chunkSize: 1 }), {
    signal: controller.signal,
    onDelta: () => controller.abort(),
  });
} catch (error) {
  report(error);
}

try {
  await assembleResponse(fakeModel(tokens, { stall: true }), { idleTimeoutMs: 50 });
} catch (error) {
  report(error);
}

try {
  await assembleResponse(fakeModel(tokens, { delayMs: 10 }), { timeoutMs: 80, idleTimeoutMs: 1000 });
} catch (error) {
  report(error);
}

try {
  await assembleResponse(fakeModel(tokens, { fail: true }));
} catch (error) {
  report(error);
}

function report(error: unknown): void {
  if (!(error instanceof StreamError)) throw error;
  console.log(error.reason + ":", JSON.stringify(error.partialText));
}
