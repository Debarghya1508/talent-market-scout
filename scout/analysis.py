"""Extract conservative evidence and compute reproducible market measures."""
from collections import Counter
from datetime import date, timedelta
import json
import re

from .jobs import BOARDS
from .models import BatchSkills, Brief, Evidence, HiringRequest, Insight, Outlook, Pay, Posting, Recommendations

SKILLS = {
    "Python": ("python",), "SQL": ("sql",), "Excel": ("excel",),
    "PostgreSQL": ("postgresql", "postgres"), "JavaScript": ("javascript", "js"),
    "TypeScript": ("typescript",), "React": ("react", "react.js"), "Go": ("golang", "go"),
    "Java": ("java",), "C++": ("c++",), "Kubernetes": ("kubernetes", "k8s"),
    "Docker": ("docker",), "AWS": ("aws", "amazon web services"), "Azure": ("azure",),
    "GCP": ("gcp", "google cloud platform"), "Terraform": ("terraform",),
    "CI/CD": ("ci/cd", "continuous integration"), "Linux": ("linux",),
    "Distributed systems": ("distributed systems",), "Data modeling": ("data modeling", "data modelling"),
    "Statistics": ("statistics", "statistical analysis"), "A/B testing": ("a/b testing", "experimentation"),
    "Tableau": ("tableau",), "Power BI": ("power bi",), "Looker": ("looker",),
    "dbt": ("dbt",), "Snowflake": ("snowflake",), "BigQuery": ("bigquery",),
    "Spark": ("spark", "apache spark"), "Kafka": ("kafka", "apache kafka"),
    "Airflow": ("airflow", "apache airflow"), "Machine learning": ("machine learning", "ml"),
    "REST APIs": ("rest api", "rest apis", "restful api", "restful apis"),
    "Git": ("git",), "Databricks": ("databricks",), "Figma": ("figma",),
}
CANONICAL = {alias: name for name, aliases in SKILLS.items() for alias in aliases}

MONEY = r"(?:USD|CAD|GBP|EUR|INR|AUD|US\$|CA\$|A\$|\$|£|€|₹)"
AMOUNT = r"\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?\s*[kK]?"
RANGE = re.compile(
    rf"(?P<c1>{MONEY})\s*(?P<low>{AMOUNT})\s*(?:–|—|-|to)\s*"
    rf"(?P<c2>{MONEY})?\s*(?P<high>{AMOUNT})(?![\d,])", re.IGNORECASE,
)
DISCLOSED_PAY = re.compile(
    rf"{MONEY}\s*\d|(?<!\w)\d[\d,]*(?:\.\d+)?\s*(?:USD|CAD|GBP|EUR|INR|AUD)\b", re.IGNORECASE
)
PAY_CONTEXT = re.compile(r"\b(base salary|salary|base pay|pay range|hourly rate|compensation range)\b", re.I)
YEARLY = re.compile(r"\b(annual(?:ly)?|yearly|per year|a year)\b|/\s*(?:yr|year)\b", re.I)
HOURLY = re.compile(r"\b(hourly|per hour|an hour)\b|/\s*(?:hr|hour)\b", re.I)
CURRENCIES = {"£": "GBP", "€": "EUR", "₹": "INR", "US$": "USD", "CA$": "CAD", "A$": "AUD"}


def amount(value: str) -> float:
    value = value.casefold().replace(",", "").replace(" ", "")
    return float(value.rstrip("k")) * (1000 if value.endswith("k") else 1)


def pay_signal(posting: Posting) -> tuple[bool, Pay | None]:
    text = posting.description
    disclosed = any(PAY_CONTEXT.search(text[max(0, match.start() - 110):match.end() + 35])
                    for match in DISCLOSED_PAY.finditer(text))
    candidates = {}
    for match in RANGE.finditer(text):
        before = text[max(0, match.start() - 120):match.start()]
        after = text[match.end():match.end() + 30]
        if not PAY_CONTEXT.search(before[-100:]) and not PAY_CONTEXT.search(after):
            continue
        low, high = amount(match["low"]), amount(match["high"])
        if not 0 < low <= high:
            continue
        per_hour = bool(HOURLY.search(before[-45:] + " " + after))
        per_year = bool(YEARLY.search(before[-45:] + " " + after))
        if per_hour == per_year:
            continue
        first = match["c1"].upper()
        second = (match["c2"] or first).upper()
        suffix_currency = re.match(r"\s*(USD|CAD|GBP|EUR|INR|AUD)\b", after, re.I)
        if first == "$":
            if suffix_currency:
                first = suffix_currency[1].upper()
            elif re.search(r"\b(?:united states|usa|US|NY|CA|WA|TX|CO|MA|austin|seattle|san francisco|new york)\b", posting.location):
                first = "USD"
            else:
                continue
        currency = CURRENCIES.get(first, first)
        if second != "$" and CURRENCIES.get(second, second) != currency:
            continue
        if suffix_currency and suffix_currency[1].upper() != currency:
            continue
        period = "hour" if per_hour else "year"
        if per_hour and high > 5000:
            continue
        candidates[(currency, period, low, high)] = Pay(
            low=low, high=high, currency=currency, period=period, excerpt=match[0] + after,
        )
    # Distinct ranges can correspond to separate levels or geographies.
    return disclosed, next(iter(candidates.values())) if len(candidates) == 1 else None


def skill_pattern(phrase: str) -> str:
    return r"(?<![\w+#])" + re.escape(phrase) + r"(?![\w+#])"


def dictionary_skills(text: str) -> dict[str, str]:
    skills = {}
    for name, aliases in SKILLS.items():
        for alias in aliases:
            pattern = skill_pattern(alias)
            match = (re.search(skill_pattern("Go"), text) if alias == "go"
                     else re.search(pattern, text, re.IGNORECASE))
            if match:
                skills[name] = match[0]
                break
    return skills


def verify_skills(jobs: list[Posting], result: BatchSkills) -> dict[str, dict[str, str]]:
    by_id = {job.id: job.description[:3600].casefold() for job in jobs}
    verified: dict[str, dict[str, str]] = {}
    for item in result.findings:
        text = by_id.get(item.posting_id)
        if not text:
            continue
        for skill in item.skills:
            name, quote = skill.name.strip(), skill.quote.strip()
            if not name or not quote or quote.casefold() not in text or "\n" in name:
                continue
            canonical = CANONICAL.get(name.casefold(), name)
            aliases = SKILLS.get(canonical, (name,))
            if any(re.search(skill_pattern(alias), quote, re.IGNORECASE) for alias in aliases):
                verified.setdefault(item.posting_id, {})[canonical] = quote
    return verified


def batch_payload(jobs: list[Posting]) -> str:
    return json.dumps([{"posting_id": job.id, "title": job.title, "description": job.description[:3600]}
                       for job in jobs], ensure_ascii=False)


def quantile(values: list[float], fraction: float) -> int:
    ordered = sorted(values)
    index = fraction * (len(ordered) - 1)
    low = int(index)
    high = min(low + 1, len(ordered) - 1)
    return round(ordered[low] + (ordered[high] - ordered[low]) * (index - low))


def confidence(size: int, coverage: float, degraded: bool) -> str:
    if size >= 30 and coverage >= 0.60 and not degraded:
        return "High"
    return "Medium" if size >= 10 and coverage >= 0.25 else "Low"


def build_brief(state) -> Brief:
    request = HiringRequest.model_validate(state["request"])
    jobs = [Posting.model_validate(job) for job in state["postings"]]
    count = len(jobs)
    warnings = list(state["warnings"])
    fallback_searches = sum(attempt["selected_by"] == "fallback" for attempt in state["attempts"])
    if fallback_searches:
        warnings.append(f"Search model fallback used in {fallback_searches} attempt(s).")
    skills_by_id, methods = {}, Counter()
    for batch in state.get("batches", []):
        skills_by_id.update(batch["skills"])
        methods[batch["method"]] += 1
    if methods["fallback"]:
        warnings.append(f"Skill model fallback used in {methods['fallback']} batch(es).")

    today = date.fromisoformat(state["today"])
    employer_counts = Counter(job.employer for job in jobs)
    employers = ", ".join(f"{name} ({n})" for name, n in employer_counts.most_common(4)) or "none"
    known = [job for job in jobs if job.first_published]
    recent = [job for job in known if today - timedelta(days=30) <= job.first_published <= today]
    qualified_pay, disclosed_pay, evidence = [], [], []
    by_skill: dict[str, list[str]] = {}
    for job in jobs:
        disclosed, pay = pay_signal(job)
        if disclosed:
            disclosed_pay.append(job.id)
        annual = None
        if pay and pay.currency == request.currency and (pay.period == "year" or
                job.employment_type in {"full time", "fulltime"}):
            annual = round((pay.low + pay.high) / 2 * (2080 if pay.period == "hour" else 1), 2)
            qualified_pay.append(annual)
        found = skills_by_id.get(job.id, {})
        for name in found:
            canonical = next((key for key in by_skill if key.casefold() == name.casefold()), name)
            by_skill.setdefault(canonical, []).append(job.id)
        evidence.append(Evidence(
            posting_id=job.id, title=job.title, employer=job.employer, location=job.location, url=job.url,
            first_published=job.first_published, updated=job.updated, pay=pay, annual_midpoint=annual, skills=found,
        ))

    band = None
    if len(qualified_pay) >= 3:
        band = (quantile(qualified_pay, 0.25), quantile(qualified_pay, 0.75))
        median = quantile(qualified_pay, 0.5)
        salary = f"Median {request.currency} {median:,} per year. Middle 50% {band[0]:,}–{band[1]:,}."
    else:
        salary = "Too few comparable pay disclosures for a reliable median or salary band (minimum 3)."
    top = sorted(by_skill, key=lambda term: (-len(by_skill[term]), term.casefold()))[:5]
    skills = ", ".join(f"{term} ({len(by_skill[term])})" for term in top) or "None extracted"
    degraded = bool(warnings or state["truncated"] or state.get("rules_only"))
    all_ids = [job.id for job in jobs]
    salary_ids = [job.posting_id for job in evidence if job.annual_midpoint is not None]
    skill_ids = sorted({identifier for name in top for identifier in by_skill[name]})
    def insight(topic, finding, ids, coverage):
        return Insight(topic=topic, finding=finding, posting_count=len(ids), posting_ids=ids,
                       confidence=confidence(len(ids), coverage, degraded))
    if count >= 60 and len(recent) >= 25 and len(employer_counts) >= 6 and not state["warnings"]:
        outlook = Outlook(rating="Hard to fill", reason="Many recent ads across several employers indicate strong demand-side pressure.")
    elif 10 <= count <= 20 and len(known) / count >= 0.8 and len(employer_counts) <= 4 and len(recent) <= 5 and not state["warnings"]:
        outlook = Outlook(rating="Favourable", reason="Few recent ads in this sample suggest lighter demand-side pressure.")
    else:
        outlook = Outlook(rating="Competitive", reason=(
            "The sample lacks enough evidence for a stronger demand-side call." if count < 10
            else "Observed posting activity warrants benchmarked pay and a clear job ad."
        ))

    plan = state["plan"]
    return Brief(
        summary=(f"The selected employer feeds contained {count} matching open ads for {request.role} in "
                 f"{request.location} within a {plan['days']}-day collection window. "
                 f"{len(recent)} were first published in the last 30 days, with publication dates available for {len(known)}. "
                 f"{len(qualified_pay)} postings had comparable {request.currency} annual pay."),
        insights=[
            insight("Demand and volume", f"{count} unique jobs. Leading employers: {employers}.",
                    all_ids, (len(BOARDS) - len(state["warnings"])) / len(BOARDS)),
            insight("Recency", f"{len(recent)} of {len(known)} dated postings were first published in the last 30 days.",
                    [job.id for job in known], len(known) / max(count, 1)),
            insight("Pay disclosure", f"{len(disclosed_pay)}/{count} detected disclosures"
                    + (f" ({len(disclosed_pay) / count:.0%})." if count else "."),
                    disclosed_pay, len(disclosed_pay) / max(count, 1)),
            insight("Compensation", salary, salary_ids, len(salary_ids) / max(count, 1)),
            insight("Skills", f"{skills}. Counts are per posting.", skill_ids, len(skill_ids) / max(count, 1)),
        ],
        recommendations=Recommendations(job_title=request.role, annual_salary_band=band,
                                        currency=request.currency, lead_skills=top[:3]),
        hiring_outlook=outlook,
        run_notes={
            "as_of_utc": state["today"], "original_request": state["original_request"],
            "resolved_request": state["request"], "clarification": state.get("clarification_log", []),
            "search_attempts": state["attempts"], "postings_analysed": count,
            "configured_employer_feeds": list(BOARDS.values()), "target_reached": count >= plan["target"],
            "result_cap_reached": state["truncated"], "analysis_batches": dict(methods),
            "mode": "rules-only" if state.get("rules_only") else state["model_name"],
            "warnings": warnings + ([f"Final count {count} was below the target of {plan['target']}."]
                                    if count < plan["target"] else []),
            "assumptions": [
                "Coverage is a selected employer panel. Open jobs and outlook are demand-side indicators.",
                "Collection uses first publication, then last update. Undated open posts can enter the sample.",
                "Pay percentiles use ad-level range midpoints in the requested currency. No FX conversions.",
                "Explicit hourly pay is annualized at 2,080 hours only for full-time metadata.",
                "Currency, pay period or competing ranges that cannot be attributed are omitted from the benchmark.",
            ],
        },
        evidence=evidence,
    )
