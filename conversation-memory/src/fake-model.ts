import { estimateTokens, type Message, type SummaryRequest } from "./memory.ts";

// Local fake models for a small trip-planning assistant. No network calls are made.

const FACT = /^(destination|budget|food)=(.*)$/;

function extractFacts(text: string): Array<[string, string]> {
  const facts: Array<[string, string]> = [];
  for (const part of text.split(/[;]|\.\s+/)) {
    const trimmed = part.trim().replace(/\.$/, "");
    const existing = trimmed.match(FACT);
    if (existing) {
      facts.push([existing[1], existing[2]]);
      continue;
    }
    const destination = trimmed.match(/^I want to visit ([A-Za-z ]+)$/i);
    if (destination) facts.push(["destination", destination[1].trim()]);
    const budget = trimmed.match(/^My budget is ([A-Za-z0-9 ]+)$/i);
    if (budget) facts.push(["budget", budget[1].trim()]);
    const food = trimmed.match(/^I prefer ([A-Za-z ]+) food$/i);
    if (food) facts.push(["food", food[1].trim()]);
  }
  return facts;
}

export function fakeSummarize(request: SummaryRequest): string {
  const facts = new Map<string, string>();
  for (const [key, value] of extractFacts(request.previousSummary)) facts.set(key, value);
  for (const turn of request.turns) {
    for (const [key, value] of extractFacts(turn.user)) facts.set(key, value);
  }
  if (facts.size === 0) return "Previous discussion noted";
  const summary = [...facts].map(([key, value]) => key + "=" + value).join(";");
  if (estimateTokens(summary) > request.maxTokens) {
    throw new Error("Fake summarizer could not fit the facts into the summary limit");
  }
  return summary;
}

export function fakeModel(messages: Message[]): string {
  const current = messages[messages.length - 1].content;
  if (/what do you remember/i.test(current)) {
    const facts = new Map<string, string>();
    for (const message of messages) {
      const content = message.content.startsWith("Earlier conversation summary: ")
        ? message.content.slice("Earlier conversation summary: ".length)
        : message.role === "user" ? message.content : "";
      for (const [key, value] of extractFacts(content)) facts.set(key, value);
    }
    if (facts.size === 0) return "I do not know your preferences yet";
    return [...facts].map(([key, value]) => key + ": " + value).join(", ");
  }
  return "Noted for your trip planning";
}
