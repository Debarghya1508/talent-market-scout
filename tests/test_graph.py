from datetime import date
from types import SimpleNamespace
import unittest

from langgraph.types import Command

from scout.analysis import pay_signal, verify_skills
from scout.graph import build_graph, initial_state
from scout.models import BatchSkills, Clarification, HiringRequest, Posting

TODAY = date(2026, 12, 12)


def posting(n, **updates):
    fields = dict(
        id=f"board:{n}", title="Software Engineer", location="Austin, Texas", employer="Board",
        url=f"https://example.com/jobs/{n}", first_published=TODAY, updated=None,
        description="Experience with PostgreSQL, Postgres and Python. Base salary USD 140,000 to USD 180,000 annually.",
    )
    return Posting(**(fields | updates))


class FakeModel:
    model_name = "test-model"

    def with_structured_output(self, schema, method):
        if schema is Clarification:
            return SimpleNamespace(invoke=lambda _messages: Clarification(questions=[]))
        return SimpleNamespace(invoke=lambda _messages: None)

    def bind_tools(self, tools, tool_choice):
        assert len(tools) == 1 and tools[0].name == tool_choice == "search_jobs"
        return SimpleNamespace(invoke=lambda _messages: SimpleNamespace(tool_calls=[{
            "name": "search_jobs",
            "args": {"titles": ["Software Engineer"], "days": 90, "limit": 100},
        }]))


class GraphTests(unittest.TestCase):
    def begin(self, graph, model=None, approve=False, **request):
        state = initial_state(HiringRequest(**request), model, approve)
        state["today"] = TODAY.isoformat()
        thread = {"configurable": {"thread_id": "test"}}
        return graph.invoke(state, thread), thread

    def test_ambiguous_partial_answer_replays_and_fetches_once(self):
        calls = []

        def provider():
            calls.append(True)
            return [posting(1), posting(1)], []

        graph = build_graph(provider=provider)
        first, thread = self.begin(graph, role="Engineer", location="Texas")
        self.assertEqual(len(first["__interrupt__"][0].value["questions"]), 2)
        second = graph.invoke(Command(resume={"role": "not sure", "location": "Austin, TX"}), thread)
        self.assertEqual([q["field"] for q in second["__interrupt__"][0].value["questions"]], ["role"])
        self.assertEqual(calls, [])
        final = graph.invoke(Command(resume={"role": "Software Engineer"}), thread)["brief"]
        self.assertEqual(len(calls), 1)
        self.assertEqual(len(final["evidence"]), 1)
        self.assertEqual(len(final["run_notes"]["clarification"]), 3)
        self.assertEqual(len(final["run_notes"]["search_attempts"]), 3)

    def test_clear_large_batch_with_no_double_count(self):
        graph = build_graph(provider=lambda: ([posting(n) for n in range(205)], []))
        result, _ = self.begin(graph, role="Software Engineer", location="Austin, TX")
        self.assertNotIn("__interrupt__", result)
        brief = result["brief"]
        self.assertEqual(len(brief["evidence"]), 205)
        self.assertEqual(brief["run_notes"]["analysis_batches"], {"rules-only": 18})
        self.assertIn("PostgreSQL (205)", brief["insights"][-1]["finding"])
        self.assertEqual(brief["recommendations"]["annual_salary_band"], [160000, 160000])

    def test_plan_approval_and_outage(self):
        graph = build_graph(provider=lambda: ([], ["Feed timed out."]))
        result, thread = self.begin(graph, approve=True, role="Software Engineer", location="Austin, TX")
        self.assertEqual(result["__interrupt__"][0].value["kind"], "plan_approval")
        invalid = graph.invoke(Command(resume={"days": 0}), thread)
        self.assertTrue(invalid["__interrupt__"][0].value["error"])
        brief = graph.invoke(Command(resume={"days": 60}), thread)["brief"]
        self.assertEqual(brief["run_notes"]["search_attempts"][0]["query"]["days"], 60)
        self.assertEqual(brief["evidence"], [])
        self.assertIsNone(brief["recommendations"]["annual_salary_band"])

    def test_model_tool_choice_and_skill_fallback(self):
        model = FakeModel()
        graph = build_graph(model, provider=lambda: ([posting(n) for n in range(24)], []))
        result, _ = self.begin(graph, model=model, role="Software Engineer", location="Austin, TX")
        notes = result["brief"]["run_notes"]
        self.assertEqual(notes["search_attempts"][0]["selected_by"], "model")
        self.assertEqual(notes["analysis_batches"], {"fallback": 2})

    def test_pay_and_quote_validation(self):
        job = posting(1, description="Base salary USD 12 to USD 20 per hour. PostgreSQL skills.")
        disclosed, pay = pay_signal(job)
        self.assertTrue(disclosed)
        self.assertEqual(pay.period, "hour")
        data = BatchSkills.model_validate({"findings": [{
            "posting_id": job.id, "skills": [{"name": "Postgres", "quote": "PostgreSQL skills"},
                                              {"name": "Kubernetes", "quote": "made up"}],
        }]})
        self.assertEqual(verify_skills([job], data), {job.id: {"PostgreSQL": "PostgreSQL skills"}})
