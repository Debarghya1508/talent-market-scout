"""Public Greenhouse feeds and conservative eligibility filtering."""
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from html import unescape
from html.parser import HTMLParser
import re
from time import sleep

import httpx

from .models import HiringRequest, Posting, SearchQuery, SearchResult

BOARDS = {
    "affirm": "Affirm", "airbnb": "Airbnb", "anthropic": "Anthropic",
    "asana": "Asana", "chime": "Chime", "cloudflare": "Cloudflare",
    "coinbase": "Coinbase", "datadog": "Datadog", "discord": "Discord",
    "doordashusa": "DoorDash USA", "figma": "Figma", "gusto": "Gusto",
    "instacart": "Instacart", "mongodb": "MongoDB", "pinterest": "Pinterest",
    "reddit": "Reddit", "robinhood": "Robinhood", "stripe": "Stripe",
}
API = "https://boards-api.greenhouse.io/v1/boards"


def plain(text: str) -> str:
    class TextParser(HTMLParser):
        def __init__(self):
            super().__init__()
            self.parts = []

        def handle_data(self, data):
            self.parts.append(data)

    parser = TextParser()
    parser.feed(unescape(text))
    return " ".join(" ".join(parser.parts).split())


def normalize(text: str) -> str:
    return " ".join(re.findall(r"[a-z0-9]+", text.casefold()))


def includes(text: str, phrase: str) -> bool:
    return f" {normalize(phrase)} " in f" {normalize(text)} "


def read_date(value: str | None) -> date | None:
    try:
        return date.fromisoformat((value or "")[:10])
    except (ValueError, TypeError):
        return None


def fetch_board(client: httpx.Client, board: str) -> list[Posting]:
    for attempt in range(2):
        try:
            response = client.get(f"{API}/{board}/jobs", params={"content": "true"})
            response.raise_for_status()
            rows = response.json()["jobs"]
            if not isinstance(rows, list):
                raise ValueError("unexpected board response")
            break
        except httpx.HTTPStatusError as error:
            if attempt or error.response.status_code not in {429, 500, 502, 503, 504}:
                raise
            retry_after = error.response.headers.get("Retry-After")
            if retry_after and (not retry_after.isdigit() or int(retry_after) > 5):
                raise
            sleep(int(retry_after) if retry_after else 0.5)
        except httpx.TransportError:
            if attempt:
                raise
            sleep(0.5)

    postings = []
    for row in rows:
        try:
            if not row.get("internal_job_id") or not row.get("title"):
                continue
            url = str(row["absolute_url"])
            if not url.startswith("https://"):
                continue
            postings.append(Posting(
                id=f"{board}:{row['internal_job_id']}",
                title=row["title"],
                employer=BOARDS[board],
                location=(row.get("location") or {}).get("name", ""),
                url=url,
                first_published=read_date(row.get("first_published")),
                updated=read_date(row.get("updated_at")),
                description=plain(row.get("content") or "")[:12000],
                employment_type=normalize(str(next(
                    (item.get("value") for item in row.get("metadata") or []
                     if item.get("name", "").casefold() == "employment type"), ""
                ))),
            ))
        except (KeyError, AttributeError, TypeError, ValueError):
            continue
    return postings


def load_boards() -> tuple[list[Posting], list[str]]:
    postings, warnings = [], []
    with httpx.Client(timeout=12, follow_redirects=False) as client, ThreadPoolExecutor(max_workers=6) as pool:
        futures = {board: pool.submit(fetch_board, client, board) for board in BOARDS}
        for board, future in futures.items():
            try:
                postings.extend(future.result())
            except (httpx.HTTPError, KeyError, TypeError, ValueError) as error:
                detail = str(error.response.status_code) if isinstance(error, httpx.HTTPStatusError) else type(error).__name__
                warnings.append(f"{BOARDS[board]} feed unavailable ({detail}).")
    return postings, warnings


ALIASES = {
    "new york city": ("new york", "nyc", "manhattan", "brooklyn", "queens"),
    "new york": ("new york", "nyc", "manhattan", "brooklyn", "queens"),
    "san francisco": ("san francisco", "sf bay area", "san francisco bay area"),
    "austin": ("austin",), "seattle": ("seattle",), "bangalore": ("bangalore", "bengaluru"),
    "united states": ("united states", "usa", "u s", "us"),
    "texas": ("texas", "tx", "austin", "dallas", "houston", "san antonio", "plano", "fort worth"),
}
REGIONS = {
    "texas": ("texas", "tx"), "tx": ("texas", "tx"),
    "ny": ("ny", "new york"), "new york": ("ny", "new york"),
    "ca": ("ca", "california"), "california": ("ca", "california"),
    "wa": ("wa", "washington"), "washington": ("wa", "washington"),
    "usa": ("united states", "usa", "us"),
    "united states": ("united states", "usa", "us"),
}
# Boards sometimes name only the city. These are the supported unqualified city/region pairs.
CITY_REGIONS = {
    "austin": {"texas", "tx"}, "new york": {"new york", "ny"}, "new york city": {"new york", "ny"},
    "san francisco": {"ca", "california"}, "seattle": {"wa", "washington"},
}


def location_matches(label: str, requested: str) -> bool:
    city, _, region = requested.partition(",")
    city, region = normalize(city), normalize(region)
    if not region:
        return any(includes(label, place) for place in ALIASES.get(city, (city,)))
    # Keep city and region within a single listed office.
    for office in re.split(r";|\||\s+/\s+|\n", label):
        if not any(includes(office, place) for place in ALIASES.get(city, (city,))):
            continue
        if any(includes(office, place) for place in REGIONS.get(region, (region,))):
            return True
        if normalize(office) in ALIASES.get(city, (city,)) and region in CITY_REGIONS.get(city, set()):
            return True
    return False


def matches(posting: Posting, request: HiringRequest, query: SearchQuery, today: date) -> bool:
    event = posting.first_published or posting.updated
    if event and not today - timedelta(days=query.days) <= event <= today:
        return False
    if not location_matches(posting.location, request.location):
        return False
    if not any(includes(posting.title, title) for title in query.titles):
        return False
    if request.seniority:
        variants = {
            "senior": ("senior", "sr"), "junior": ("junior", "jr", "entry level"),
            "staff": ("staff",), "principal": ("principal",), "lead": ("lead",),
        }.get(normalize(request.seniority), (request.seniority,))
        if not any(includes(posting.title, term) for term in variants):
            return False
    if request.work_mode:
        text = f"{posting.location} {posting.description[:2500]}"
        variants = {"on-site": ("on site", "onsite", "in office"), "hybrid": ("hybrid",), "remote": ("remote",)}
        if not any(includes(text, term) for term in variants[request.work_mode]):
            return False
    return True


def search_snapshot(snapshot: list[Posting], warnings: list[str], query: SearchQuery,
                    request: HiringRequest, today: date) -> SearchResult:
    # Filter before deduplication so another office's variant cannot mask a local match.
    unique = {}
    ordered = sorted(snapshot, key=lambda job: (job.first_published or job.updated or date.min, job.url), reverse=True)
    for job in ordered:
        if matches(job, request, query, today):
            unique.setdefault(job.id, job)
    return SearchResult(postings=list(unique.values())[:query.limit], warnings=warnings,
                        truncated=len(unique) > query.limit)
