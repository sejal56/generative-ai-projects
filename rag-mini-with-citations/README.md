# Mini RAG with Citations and Refusal (Python)

## Purpose
Answer questions about a small set of company policy documents (leave, remote work, expenses) and show **where** each answer came from. Retrieval-augmented generation (RAG) is the standard way to make an LLM answer from your own documents instead of its memory.

## Concept
- **Chunking**: each markdown `##` section becomes one chunk with a stable id such as `leave-policy#annual-leave`.
- **TF-IDF vectors**: chunks and questions are turned into weighted word vectors. Rare, distinctive words count more.
- **Cosine similarity retrieval**: the question is compared with every chunk and the top matches are kept.
- **Grounded answer with citations**: the generator sees only the retrieved chunks and cites the chunk id it used.
- **Refusal guardrail**: if no chunk scores above a minimum similarity, the pipeline says "I don't know" instead of guessing, which reduces hallucinations.

**No paid API is used.** `ExtractiveFakeLLM` is a local stand-in for an LLM: it picks the retrieved sentence that best matches the question and adds its citation. A real LLM would be plugged in by implementing the small `Generator` interface.

The documents are fictional sample policies. Uses only the Python standard library (Python 3.10+).

## How to run
```bash
python3 demo.py
```

## How to test
```bash
python3 -m unittest -v
```
