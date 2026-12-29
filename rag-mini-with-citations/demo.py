"""Run: python3 demo.py"""
from pathlib import Path

from rag import load_pipeline

pipeline = load_pipeline(Path(__file__).parent / "docs")

questions = [
    "How many days of annual leave do I get?",
    "How many remote days per week are allowed?",
    "What is the meal allowance during business travel?",
    "What is the capital of France?",
]
for q in questions:
    result = pipeline.ask(q)
    print(f"Q: {q}")
    print(f"A: {result.answer}")
    print(f"   citations={result.citations} refused={result.refused}\n")
