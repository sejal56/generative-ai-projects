# Conversation Memory with Rolling Summarization (TypeScript)

## Purpose
A long chat can exceed a language model's context window. This project keeps recent conversation turns word for word and condenses older turns into a rolling summary.

## Concept
- The **token budget** includes the system prompt, the summary, recent turns, the new user message and a small overhead per message. Part of the budget is **reserved for the model's reply**.
- When the next request would exceed the budget, the oldest complete user/assistant turns are merged with the previous summary. Newer turns remain unchanged.
- The summary has its own token limit. Oversized user messages, summaries and model replies are rejected.
- If summarization or generation fails, memory stays unchanged. Concurrent messages are processed in order.

**The chat model and summarizer are local fakes** in \`src/fake-model.ts\`. They support a small trip-planning demo. Pass your own \`model\` and \`summarize\` functions to \`ConversationMemory\` to use another model. Token counts are approximate: words and punctuation are counted separately. Real applications should use the model's tokenizer. Summaries are lossy, so not every detail is retained.

Requires Node.js 22.18+ or 24. No packages, network access or paid APIs are needed.

## How to run
\`\`\`bash
npm run demo
\`\`\`

## How to test
\`\`\`bash
npm test
\`\`\`
