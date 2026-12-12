# Talent Market Scout

Turn a hiring request into a brief with observed demand, advertised pay, required skills, and a directional hiring outlook. Every insight carries a confidence tag and a supporting posting count. The JSON links the claims to per-posting evidence.

[Open the Joveo assessment demo](https://joveo-talent-market-scout.pages.dev/). Try the ambiguous example, then enter a job title and city to watch the graph resume. Both download formats include evidence links and run notes.

## Run it

Use Python 3.12. From the repository root:

```bash
python -m venv .venv
# macOS/Linux
source .venv/bin/activate
# PowerShell
# .\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
```

Copy `.env.example` to `.env` and set `OPENAI_API_KEY` for AI mode. The jobs API needs no key. Use `--rules-only` for a key-free run against the same live job feeds.

```bash
python -m scout.cli --role "Software Engineer" --location "San Francisco, CA" --out output/clear
python -m scout.cli --role Engineer --location Texas --out output/ambiguous
python -m scout.cli --rules-only --role "Data Engineer" --location "New York, NY" --approve-plan
```

The second command asks for a specialization and city. Try answering “not sure” and “Austin, TX”, then “Software Engineer” when prompted again. The third command pauses before the first fetch and lets you edit days and target. Optional flags include `--seniority`, `--work-mode`, and `--currency`. Each run creates `brief.json`, `brief.md`, and `run.json` in the selected folder. Keep the process open during an interrupt.

## Graph

```mermaid
flowchart LR
  I[Intake] -->|clear| P[Plan]
  I -->|unclear| C[Clarify and resume]
  C --> P
  P -->|review enabled| A[Approve or edit]
  P -->|direct| F[Fetch and deduplicate]
  A --> F
  F -->|below target, up to twice| R[Broaden titles and dates]
  R --> F
  F -->|enough or retries exhausted| B[Analyse batches with Send]
  B --> W[Write Pydantic brief]
```

LangChain binds `search_jobs` to the model. The graph validates its proposed title variants, window, and limit before executing the tool. The geography and optional constraints stay fixed during broadening. Search uses the [Greenhouse Job Board API](https://docs.greenhouse.io/job-board.html) across a configured panel of 18 employers and deduplicates their active listings by board and internal job ID. Independent batch workers check model skill quotes against the corresponding posting description. Pydantic validates the final brief and one exporter derives both formats.

## Review the submission

| Run | Brief | Trace |
| --- | --- | --- |
| Clear request, Software Engineer in San Francisco | [Markdown](samples/clear/brief.md) · [JSON](samples/clear/brief.json) | [Request and pause log](samples/clear/run.json) |
| Ambiguous request, Engineer in Texas | [Markdown](samples/ambiguous/brief.md) · [JSON](samples/ambiguous/brief.json) | [Questions and answers](samples/ambiguous/run.json) |

[One-page design write-up](WRITEUP.md) · [Narrated walkthrough](https://github.com/Debarghya1508/talent-market-scout/releases/tag/v1.0.0)

## Evidence and limitations

- Ten supporting posts and at least 25% coverage earn Medium. High requires 30 supporting posts, 60% coverage, and no logged degradation. The lower tier is Low. Coverage is defined per insight, using working feeds for volume, dated ads for recency, and supporting ads for pay and skills.
- Pay percentiles use per-posting midpoints of unambiguous advertised base-pay ranges in the requested currency. Hourly ranges require explicit full-time metadata for conversion at 2,080 hours per year. The brief withholds a band below three comparable ads.
- The panel emphasizes technology employers and has stronger US coverage. Counts describe this panel. The outlook is a heuristic for demand pressure, and candidate supply or time-to-fill requires other data. Title, location, and work-mode filtering can miss valid ads or admit adjacent ones.
- Publication dates can be missing. Updated dates help select ads but never count as first publication. Board outages, thin results, and analysis fallbacks appear in run notes. AI mode may incur model costs and sends hiring scope and public posting excerpts to the configured provider.
- Checkpoints live in the process. A production deployment would require durable storage and per-user authorization.

## Hosted web demo

The public Cloudflare Pages address forwards requests to the app's Cloudflare Worker. The deployment runs a JavaScript LangGraph port in the browser. The graph keeps checkpoints within the open tab and uses Cloudflare Workers AI for search planning. The web demo uses the live Greenhouse feeds, caps analysis at 150 ads, and extracts skills with a bounded dictionary. The Worker sets a shared daily model allowance. When model planning is unavailable, the demo executes its standard live search and records the fallback in the brief.

From `web/`, run `pnpm install --frozen-lockfile`, `pnpm test`, and `pnpm build`. The output in `dist/` is served as Worker assets. The Worker uses `ASSETS`, `AI`, and a SQLite-backed `ModelBudget` binding named `MODEL_BUDGET`.

Run regression tests with `python -m unittest discover -s tests -v`.
