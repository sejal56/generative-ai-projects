# Streaming LLM Response Parser (TypeScript)

## Purpose
Language models often stream an answer token by token. This project reads an SSE-style byte stream and incrementally assembles the complete answer, while allowing the caller to stop the request.

## Concept
- The **incremental SSE parser** handles chunks that split lines, CRLF pairs or UTF-8 characters. It supports comments, event names, IDs and multiline data.
- The assembler reads chat-completion-style JSON events for choice 0 and reports each text delta through `onDelta`. It stops at `[DONE]` or accepts the model's finish reason at the end of the stream.
- **AbortController** cancels a request and signals the source.
- A **total timeout** limits the whole response, and an **idle timeout** limits the wait between byte chunks.
- Errors, cancellation and timeouts produce a `StreamError` containing the reason and the partial text. Oversized events and malformed or truncated streams are rejected.

**The streaming model is a local fake** in `src/fake-model.ts`. To use another model, pass a function that receives an AbortSignal and returns an async iterable of bytes.

Requires Node.js 22.18+ or 24. No packages, network access or paid APIs are needed.

## How to run
```bash
npm run demo
```

## How to test
```bash
npm test
```

The test command runs `node --test`.
