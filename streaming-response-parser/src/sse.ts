export interface ServerSentEvent {
  event: string;
  data: string;
  id: string;
}

/** Incremental parser for Server-Sent Events. */
export class SseParser {
  private decoder = new TextDecoder("utf-8", { fatal: true });
  private line = "";
  private pendingCR = false;
  private firstCharacter = true;
  private data: string[] = [];
  private eventType = "";
  private lastId = "";
  private eventSize = 0;
  private readonly maxEventChars: number;

  constructor(maxEventChars = 64 * 1024) {
    if (!Number.isSafeInteger(maxEventChars) || maxEventChars < 1)
      throw new Error("maxEventChars must be a positive integer");
    this.maxEventChars = maxEventChars;
  }

  push(chunk: Uint8Array): ServerSentEvent[] {
    return this.process(this.decoder.decode(chunk, { stream: true }));
  }

  finish(): ServerSentEvent[] {
    const events = this.process(this.decoder.decode());
    // SSE dispatches only events terminated by a blank line.
    if (this.line !== "" || this.data.length > 0 || this.eventType !== "")
      throw new Error("Stream ended in the middle of an SSE event");
    return events;
  }

  get hasIncompleteEvent(): boolean {
    return this.line !== "" || this.data.length > 0 || this.eventType !== "";
  }

  private process(text: string): ServerSentEvent[] {
    const events: ServerSentEvent[] = [];
    for (let i = 0; i < text.length; i++) {
      const char = text[i];
      if (this.firstCharacter) {
        this.firstCharacter = false;
        if (char === "\uFEFF") continue;
      }
      if (this.pendingCR) {
        this.pendingCR = false;
        if (char === "\n") continue;
      }
      if (char === "\r" || char === "\n") {
        this.pendingCR = char === "\r";
        const event = this.readLine(this.line);
        this.line = "";
        if (event) events.push(event);
      } else {
        this.line += char;
        if (this.line.length + this.eventSize > this.maxEventChars)
          throw new Error("SSE event exceeds the size limit");
      }
    }
    return events;
  }

  private readLine(line: string): ServerSentEvent | undefined {
    if (line === "") {
      const result = this.data.length > 0
        ? { event: this.eventType || "message", data: this.data.join("\n"), id: this.lastId }
        : undefined;
      this.data = [];
      this.eventType = "";
      this.eventSize = 0;
      return result;
    }
    if (line.startsWith(":")) return undefined;

    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);

    this.eventSize += line.length;
    if (this.eventSize > this.maxEventChars)
      throw new Error("SSE event exceeds the size limit");

    if (field === "data") this.data.push(value);
    else if (field === "event") this.eventType = value;
    else if (field === "id" && !value.includes("\0")) this.lastId = value;
    return undefined;
  }
}
