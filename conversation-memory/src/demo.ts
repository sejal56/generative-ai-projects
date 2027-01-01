import { fakeModel, fakeSummarize } from "./fake-model.ts";
import { ConversationMemory } from "./memory.ts";

const options = {
  maxTokens: 110,
  reservedOutputTokens: 30,
  summaryTokens: 25,
};

const memory = new ConversationMemory({
  ...options,
  systemPrompt: "You are a helpful trip planning assistant",
  model: fakeModel,
  summarize: fakeSummarize,
});

const inputs = [
  "I want to visit Kyoto",
  "My budget is 800 dollars",
  "I prefer vegetarian food",
  "What activities are good for a rainy afternoon",
  "Could you suggest some places to see in the morning",
  "How should I travel between the hotel and the station",
  "My budget is 1000 dollars",
  "What do you remember about my trip",
];

console.log("Using a local fake LLM. Total budget: " + options.maxTokens + " approximate tokens.\n");
for (const input of inputs) {
  const { reply, context } = await memory.send(input);
  const state = memory.snapshot();
  console.log("User: " + input);
  console.log("Assistant: " + reply);
  console.log("Input tokens: " + context.inputTokens + "/" +
    (options.maxTokens - options.reservedOutputTokens) +
    " | recent turns: " + state.recent.length +
    " | summary: " + (state.summary || "(none)") + "\n");
}
