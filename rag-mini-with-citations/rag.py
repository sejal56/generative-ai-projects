"""A tiny retrieval-augmented generation (RAG) pipeline.

Steps:
  1. Load markdown documents and split them into chunks (one per section).
  2. Turn each chunk into a TF-IDF vector.
  3. For a question, rank chunks by cosine similarity and keep the best ones.
  4. Ask a generator to answer using ONLY those chunks and cite them.
  5. If nothing is relevant enough, refuse instead of guessing.

Only the Python standard library is used, so there is no vector database or
embedding API to install.
"""
from __future__ import annotations

import math
import re
from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

STOPWORDS = {
    "a", "an", "the", "is", "are", "do", "does", "i", "my", "me", "to", "of", "in", "on",
    "for", "and", "or", "can", "how", "what", "when", "many", "much", "per", "be", "it",
    "get", "have", "has", "with", "at", "by", "your", "you", "if", "up", "there",
}


def tokenize(text: str) -> list[str]:
    words = re.findall(r"[a-z0-9]+", text.lower())
    return [w[:-1] if len(w) > 3 and w.endswith("s") else w for w in words if w not in STOPWORDS]


@dataclass(frozen=True)
class Chunk:
    id: str        # e.g. "leave-policy#annual-leave"
    source: str
    heading: str
    text: str


def chunk_markdown(path: Path) -> list[Chunk]:
    """Split a markdown file into one chunk per '##' section."""
    chunks: list[Chunk] = []
    heading, lines = "intro", []

    def flush() -> None:
        body = " ".join(line.strip() for line in lines if line.strip())
        if body and heading != "intro":
            slug = re.sub(r"[^a-z0-9]+", "-", heading.lower()).strip("-")
            chunks.append(Chunk(f"{path.stem}#{slug}", path.name, heading, body))

    for line in path.read_text(encoding="utf-8").splitlines():
        if line.startswith("## "):
            flush()
            heading, lines = line[3:].strip(), []
        elif not line.startswith("# "):
            lines.append(line)
    flush()
    return chunks


class TfidfIndex:
    def __init__(self, chunks: list[Chunk]):
        self.chunks = chunks
        tokenized = [tokenize(f"{c.heading} {c.text}") for c in chunks]
        df = Counter(term for tokens in tokenized for term in set(tokens))
        n = len(chunks)
        self.idf = {term: math.log((1 + n) / (1 + count)) + 1 for term, count in df.items()}
        self.vectors = [self._vector(tokens) for tokens in tokenized]

    def _vector(self, tokens: list[str]) -> dict[str, float]:
        tf = Counter(tokens)
        vec = {t: (1 + math.log(c)) * self.idf.get(t, 0.0) for t, c in tf.items()}
        norm = math.sqrt(sum(v * v for v in vec.values())) or 1.0
        return {t: v / norm for t, v in vec.items()}

    def search(self, query: str, k: int = 2) -> list[tuple[Chunk, float]]:
        q = self._vector(tokenize(query))
        scored = [
            (chunk, sum(weight * vec.get(term, 0.0) for term, weight in q.items()))
            for chunk, vec in zip(self.chunks, self.vectors)
        ]
        scored.sort(key=lambda pair: pair[1], reverse=True)
        return scored[:k]


class Generator(Protocol):
    def answer(self, question: str, context: list[Chunk]) -> str: ...


class ExtractiveFakeLLM:
    """Local stand-in for an LLM. Picks the context sentence that best matches the
    question and cites the chunk it came from. No network, no API key, no cost."""

    def answer(self, question: str, context: list[Chunk]) -> str:
        q = set(tokenize(question))
        best: tuple[int, str, str] | None = None
        for chunk in context:
            for sentence in re.split(r"(?<=[.!?])\s+", chunk.text):
                overlap = len(q & set(tokenize(sentence)))
                if best is None or overlap > best[0]:
                    best = (overlap, sentence, chunk.id)
        assert best is not None
        return f"{best[1]} [{best[2]}]"


@dataclass
class RagAnswer:
    answer: str
    citations: list[str]
    refused: bool


class RagPipeline:
    def __init__(self, index: TfidfIndex, generator: Generator, min_score: float = 0.15):
        self.index = index
        self.generator = generator
        self.min_score = min_score

    def ask(self, question: str, k: int = 2) -> RagAnswer:
        hits = [(c, s) for c, s in self.index.search(question, k) if s >= self.min_score]
        if not hits:
            return RagAnswer("I don't know. The documents don't cover this question.", [], True)
        answer = self.generator.answer(question, [c for c, _ in hits])
        cited = re.findall(r"\[([^\]]+)\]", answer)
        return RagAnswer(answer, cited, False)


def load_pipeline(docs_dir: Path, generator: Generator | None = None) -> RagPipeline:
    chunks = [c for path in sorted(docs_dir.glob("*.md")) for c in chunk_markdown(path)]
    return RagPipeline(TfidfIndex(chunks), generator or ExtractiveFakeLLM())
