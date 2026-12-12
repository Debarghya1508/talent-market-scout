# Talent Market Scout · Design write-up

## Architecture

A Python LangGraph `StateGraph` tracks the original and resolved request, the current plan, search attempts, deduplicated postings, batch results, and final Pydantic brief. Intake routes to clarification or planning. The fetch route broadens an undersized result at most twice, then works with the evidence gathered. The LangChain model calls a scoped Greenhouse tool through a validated title, date window, and result limit. LangGraph `Send` fans out batches of 12. Workers extract quoted skills and the reducer merges by posting ID. Deterministic aggregation calculates pay, counts and confidence. Both exports are rendered from the same brief.

## Human-in-the-loop

An unclear title or geography triggers a checkpoint before any jobs API request. The CLI displays the pending questions and invokes `Command(resume=answers)` with the original thread ID. The clarification node retains valid answers and can ask again for an unresolved field. Reviewers can enable a second pause to approve or edit the date window and target. The in-memory checkpointer supports resume within the running process.

## Failure modes

The employer panel is a technology-heavy sample. Low volume can reflect coverage, and the outlook uses demand proxies without candidate supply. Multi-location ads, work-mode descriptions and adjacent job titles can introduce classification errors. Changed posts and missing publication dates can make a sample look older or thinner. Varying salary formats and ambiguous geographic bands reduce comparable pay coverage. The brief shows those denominators and withholds a band when fewer than three quotes qualify. Feed retries are bounded. Missing feeds and model fallbacks are visible. Exact quote validation curbs invented skills, though a real phrase can still describe an optional skill.

## What's next

Use a durable checkpoint store and authenticated reviewer sessions. Add a broader, independently measured job feed and validate location filters against hand-labelled examples. Benchmark extracted compensation and skills on a review set, then calibrate the hiring outlook against applicant supply and actual time-to-fill.
