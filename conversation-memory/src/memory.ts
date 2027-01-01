export interface Message {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface Turn {
  user: string;
  assistant: string;
}

export interface Context {
  messages: Message[];
  inputTokens: number;
}

export interface SummaryRequest {
  previousSummary: string;
  turns: readonly Turn[];
  maxTokens: number;
}

export interface MemoryOptions {
  systemPrompt: string;
  maxTokens: number;
  reservedOutputTokens: number;
  summaryTokens: number;
  model: (messages: Message[]) => string | Promise<string>;
  summarize: (request: SummaryRequest) => string | Promise<string>;
  countTokens?: (text: string) => number;
}

export interface Snapshot {
  summary: string;
  recent: Turn[];
  compactions: number;
}

/** Approximate tokens as words and punctuation. Replace with a model tokenizer in production. */
export function estimateTokens(text: string): number {
  return text.match(/[\p{L}\p{N}_]+|[^\p{L}\p{N}_\s]/gu)?.length ?? 0;
}

const MESSAGE_OVERHEAD = 3;
const SUMMARY_LABEL = "Earlier conversation summary: ";

export class ConversationMemory {
  private state: Snapshot = { summary: "", recent: [], compactions: 0 };
  private queue: Promise<unknown> = Promise.resolve();
  private readonly options: MemoryOptions;
  private readonly count: (text: string) => number;

  constructor(options: MemoryOptions) {
    const { maxTokens, reservedOutputTokens, summaryTokens } = options;
    for (const [name, value] of Object.entries({ maxTokens, reservedOutputTokens, summaryTokens })) {
      if (!Number.isInteger(value) || value < 1) {
        throw new Error(name + " must be a positive integer");
      }
    }
    if (!options.systemPrompt.trim()) throw new Error("systemPrompt must not be empty");
    this.options = { ...options };
    this.count = options.countTokens ?? estimateTokens;
    const minimum = this.cost(options.systemPrompt)
      + MESSAGE_OVERHEAD + MESSAGE_OVERHEAD + this.count(SUMMARY_LABEL) + summaryTokens + reservedOutputTokens + 1;
    if (minimum > maxTokens) {
      throw new Error("Token budget is too small for the system prompt and reserved space");
    }
  }

  /** Requests are serialized so each turn sees the previous completed turn. */
  send(input: string): Promise<{ reply: string; context: Context }> {
    const operation = this.queue.then(() => this.process(input));
    this.queue = operation.catch(() => undefined);
    return operation;
  }

  snapshot(): Snapshot {
    return structuredClone(this.state);
  }

  private async process(input: string): Promise<{ reply: string; context: Context }> {
    if (!input.trim()) throw new Error("Message must not be empty");
    const limit = this.options.maxTokens - this.options.reservedOutputTokens;
    let summary = this.state.summary;
    let recent = [...this.state.recent];
    let compactions = this.state.compactions;

    const base = this.cost(this.options.systemPrompt) + this.cost(input);
    const summarySpace = MESSAGE_OVERHEAD + this.count(SUMMARY_LABEL) + this.options.summaryTokens;
    if (base + summarySpace > limit) {
      throw new Error("Message is too large for the token budget");
    }

    let context = this.build(summary, recent, input);
    if (context.inputTokens > limit && recent.length > 0) {
      // Keep the newest suffix of complete turns that fits alongside a full-size summary.
      let keep = recent.length;
      let used = base + summarySpace;
      while (keep > 0) {
        const turn = recent[keep - 1];
        const cost = this.cost(turn.user) + this.cost(turn.assistant);
        if (used + cost > limit) break;
        used += cost;
        keep--;
      }
      const older = recent.slice(0, keep);
      const nextSummary = await this.options.summarize({
        previousSummary: summary,
        turns: structuredClone(older),
        maxTokens: this.options.summaryTokens,
      });
      if (typeof nextSummary !== "string" || !nextSummary.trim()) {
        throw new Error("Summarizer returned an empty summary");
      }
      if (this.count(nextSummary) > this.options.summaryTokens) {
        throw new Error("Summary exceeds its token limit");
      }
      summary = nextSummary;
      recent = recent.slice(keep);
      compactions++;
      context = this.build(summary, recent, input);
    }

    if (context.inputTokens > limit) {
      throw new Error("Context exceeds the token budget");
    }

    const reply = await this.options.model(structuredClone(context.messages));
    if (typeof reply !== "string" || !reply.trim()) {
      throw new Error("Model returned an empty reply");
    }
    if (this.count(reply) > this.options.reservedOutputTokens - MESSAGE_OVERHEAD) {
      throw new Error("Model reply exceeds the reserved output budget");
    }

    // Commit only after both summarization and generation succeed.
    this.state = { summary, recent: [...recent, { user: input, assistant: reply }], compactions };
    return { reply, context };
  }

  private build(summary: string, recent: Turn[], input: string): Context {
    const messages: Message[] = [{ role: "system", content: this.options.systemPrompt }];
    if (summary) {
      messages.push({ role: "system", content: SUMMARY_LABEL + summary });
    }
    for (const turn of recent) {
      messages.push({ role: "user", content: turn.user });
      messages.push({ role: "assistant", content: turn.assistant });
    }
    messages.push({ role: "user", content: input });
    return {
      messages,
      inputTokens: messages.reduce((total, message) => total + this.cost(message.content), 0),
    };
  }

  private cost(content: string): number {
    return this.count(content) + MESSAGE_OVERHEAD;
  }
}
