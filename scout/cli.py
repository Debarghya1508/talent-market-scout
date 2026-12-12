"""Run the agent interactively and export JSON, Markdown, and an interrupt transcript."""
import argparse
import json
from pathlib import Path
from uuid import uuid4

from langgraph.types import Command
from pydantic import ValidationError

from .graph import build_graph, initial_state, make_model
from .models import Brief, HiringRequest


def render_markdown(brief: Brief) -> str:
    notes = brief.run_notes
    recommendation = brief.recommendations
    band = recommendation.annual_salary_band
    pay = (f"{recommendation.currency} {band[0]:,}–{band[1]:,} per year" if band
           else "Insufficient comparable evidence. Validate with additional salary disclosures.")
    lines = [
        "# Talent market brief", "", brief.summary, "", "## Market insights", "",
        *[f"- **{insight.topic}** ({insight.confidence}, {insight.posting_count} supporting postings). {insight.finding}"
          for insight in brief.insights],
        "", "## Recommendations", "",
        f"- Job title **{recommendation.job_title}**",
        f"- Salary band **{pay}**",
        "- Lead with " + (", ".join(recommendation.lead_skills) or "skills confirmed by the hiring manager."),
        "", "## Hiring outlook", "", f"**{brief.hiring_outlook.rating}.** {brief.hiring_outlook.reason}",
        "", "## Run notes", "",
        f"- Observed {notes['as_of_utc']}. Analysed {notes['postings_analysed']} postings. Mode {notes['mode']}.",
        f"- Employer feeds configured ({len(notes['configured_employer_feeds'])}) "
        + ", ".join(notes["configured_employer_feeds"]) + ".",
        "- Search " + " → ".join(
            f"{attempt['query']['days']} days, {' / '.join(attempt['query']['titles'])}, "
            f"{attempt['cumulative']} unique jobs ({attempt['selected_by']})" for attempt in notes["search_attempts"]
        ) + ".",
        "- Clarification " + ("was skipped." if not notes["clarification"] else "log below."),
        *[f"  - {item['question']} **Answer:** {item['answer'] or '(blank)'}" for item in notes["clarification"]],
        *[f"- {warning}" for warning in notes["warnings"]],
        *[f"- {assumption}" for assumption in notes["assumptions"]],
        "", "## Posting evidence", "",
    ]
    for entry in brief.evidence:
        salary = f" · {recommendation.currency} {entry.annual_midpoint:,.0f} annual midpoint" if entry.annual_midpoint else ""
        posted = f" · first posted {entry.first_published}" if entry.first_published else ""
        lines.append(f"- [{entry.title} · {entry.employer}]({entry.url}){posted}{salary} ({entry.posting_id})")
    if not brief.evidence:
        lines.append("No matching postings were available.")
    return "\n".join(lines) + "\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--role", default="")
    parser.add_argument("--location", default="")
    parser.add_argument("--seniority", default="")
    parser.add_argument("--work-mode", default="", choices=["", "remote", "hybrid", "on-site"])
    parser.add_argument("--currency", default="USD", choices=["USD", "CAD", "GBP", "EUR", "INR", "AUD"])
    parser.add_argument("--rules-only", action="store_true", help="Use live feeds and a local skill dictionary.")
    parser.add_argument("--approve-plan", action="store_true", help="Pause to approve or edit the initial search plan.")
    parser.add_argument("--out", type=Path, default=Path("output"))
    args = parser.parse_args()
    try:
        request = HiringRequest(role=args.role, location=args.location, seniority=args.seniority,
                                work_mode=args.work_mode, currency=args.currency)
        model = None if args.rules_only else make_model()
    except (ValidationError, ValueError) as error:
        parser.error(str(error))

    graph = build_graph(model)
    thread = {"configurable": {"thread_id": str(uuid4())}, "recursion_limit": 50, "max_concurrency": 4}
    print(f"Thread {thread['configurable']['thread_id'][:8]}", flush=True)
    result = graph.invoke(initial_state(request, model, args.approve_plan), thread)
    interruptions = []
    while result.get("__interrupt__"):
        prompt = result["__interrupt__"][0].value
        try:
            if prompt["kind"] == "clarification":
                print("\nClarification required")
                answer = {item["field"]: input(item["text"] + "\n> ") for item in prompt["questions"]}
            else:
                plan = prompt["plan"]
                print(f"\nApprove plan: {', '.join(plan['titles'])} in {plan['location']}, "
                      f"{plan['days']} days, target {plan['target']}.")
                if prompt["error"]:
                    print(prompt["error"])
                answer = {}
                for field in ("days", "target"):
                    value = input(f"{field} (Enter to keep {plan[field]}): ").strip()
                    if value:
                        answer[field] = value
        except (EOFError, KeyboardInterrupt):
            parser.exit(1, "\nRun cancelled at review pause.\n")
        interruptions.append({"prompt": prompt, "answers": answer})
        print("Resuming the same thread.", flush=True)
        result = graph.invoke(Command(resume=answer), thread)

    brief = Brief.model_validate(result["brief"])
    args.out.mkdir(parents=True, exist_ok=True)
    (args.out / "brief.json").write_text(brief.model_dump_json(indent=2) + "\n", encoding="utf-8")
    (args.out / "brief.md").write_text(render_markdown(brief), encoding="utf-8")
    transcript = {"request": request.model_dump(), "interruptions": interruptions,
                  "model_mode": brief.run_notes["mode"], "date": brief.run_notes["as_of_utc"]}
    (args.out / "run.json").write_text(json.dumps(transcript, indent=2) + "\n", encoding="utf-8")
    print(f"\n{brief.summary}\n{brief.hiring_outlook.rating}. Files written to {args.out}.")


if __name__ == "__main__":
    main()
