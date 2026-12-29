import unittest
from pathlib import Path

from rag import ExtractiveFakeLLM, chunk_markdown, load_pipeline, tokenize

DOCS = Path(__file__).parent / "docs"


class ChunkingTests(unittest.TestCase):
    def test_one_chunk_per_section(self):
        chunks = chunk_markdown(DOCS / "leave-policy.md")
        self.assertEqual([c.id for c in chunks], [
            "leave-policy#annual-leave",
            "leave-policy#sick-leave",
            "leave-policy#requesting-leave",
        ])

    def test_tokenize_removes_stopwords_and_plural_s(self):
        self.assertEqual(tokenize("How many days of leave?"), ["day", "leave"])


class RetrievalTests(unittest.TestCase):
    def setUp(self):
        self.pipeline = load_pipeline(DOCS)

    def test_top_hit_is_relevant_section(self):
        top = self.pipeline.index.search("remote work days per week", k=1)[0][0]
        self.assertEqual(top.id, "remote-work#eligibility")

    def test_answer_contains_fact_and_citation(self):
        result = self.pipeline.ask("How many days of annual leave do I get?")
        self.assertIn("18 days", result.answer)
        self.assertEqual(result.citations, ["leave-policy#annual-leave"])
        self.assertFalse(result.refused)

    def test_sick_leave_certificate(self):
        result = self.pipeline.ask("When do I need a medical certificate for sick leave?")
        self.assertIn("medical certificate", result.answer)
        self.assertEqual(result.citations, ["leave-policy#sick-leave"])

    def test_meal_allowance(self):
        result = self.pipeline.ask("meal expenses limit business travel")
        self.assertIn("800 THB", result.answer)
        self.assertEqual(result.citations, ["expenses#meals"])

    def test_refuses_when_nothing_relevant(self):
        result = self.pipeline.ask("capital of France")
        self.assertTrue(result.refused)
        self.assertEqual(result.citations, [])


class CitationGuardTests(unittest.TestCase):
    def test_every_answer_cites_a_retrieved_chunk(self):
        pipeline = load_pipeline(DOCS, ExtractiveFakeLLM())
        for q in ["annual leave carry over", "home office allowance", "flight receipts"]:
            result = pipeline.ask(q)
            retrieved = {c.id for c, _ in pipeline.index.search(q, k=2)}
            self.assertTrue(result.citations)
            self.assertTrue(set(result.citations) <= retrieved)


if __name__ == "__main__":
    unittest.main()
