from datetime import date
from typing import Literal

from pydantic import BaseModel, Field


class HiringRequest(BaseModel):
    role: str = Field(default="", max_length=100)
    location: str = Field(default="", max_length=160)
    seniority: str = Field(default="", max_length=60)
    work_mode: Literal["", "remote", "hybrid", "on-site"] = ""
    currency: Literal["USD", "CAD", "GBP", "EUR", "INR", "AUD"] = "USD"


class Question(BaseModel):
    field: Literal["role", "location"]
    text: str


class Clarification(BaseModel):
    questions: list[Question] = Field(max_length=3)


class SearchPlan(BaseModel):
    titles: list[str] = Field(min_length=1, max_length=6)
    location: str
    days: int = Field(ge=30, le=365)
    target: int = Field(ge=1, le=300)


class SearchQuery(BaseModel):
    titles: list[str] = Field(min_length=1, max_length=6)
    days: int = Field(ge=30, le=365)
    limit: int = Field(ge=1, le=300)


class Pay(BaseModel):
    low: float = Field(gt=0)
    high: float = Field(gt=0)
    currency: str
    period: Literal["hour", "year"]
    excerpt: str


class Posting(BaseModel):
    id: str
    title: str
    employer: str
    location: str
    url: str
    first_published: date | None
    updated: date | None
    description: str
    employment_type: str = ""


class SearchResult(BaseModel):
    postings: list[Posting]
    warnings: list[str] = []
    truncated: bool = False


class SkillMention(BaseModel):
    name: str = Field(max_length=60)
    quote: str = Field(max_length=180)


class JobSkills(BaseModel):
    posting_id: str
    skills: list[SkillMention] = Field(max_length=12)


class BatchSkills(BaseModel):
    findings: list[JobSkills]


class Evidence(BaseModel):
    posting_id: str
    title: str
    employer: str
    location: str
    url: str
    first_published: date | None
    updated: date | None
    pay: Pay | None
    annual_midpoint: float | None
    skills: dict[str, str]


class Insight(BaseModel):
    topic: str
    finding: str
    confidence: Literal["High", "Medium", "Low"]
    posting_count: int
    posting_ids: list[str]


class Recommendations(BaseModel):
    job_title: str
    annual_salary_band: tuple[int, int] | None
    currency: str
    lead_skills: list[str]


class Outlook(BaseModel):
    rating: Literal["Favourable", "Competitive", "Hard to fill"]
    reason: str


class Brief(BaseModel):
    summary: str
    insights: list[Insight]
    recommendations: Recommendations
    hiring_outlook: Outlook
    run_notes: dict
    evidence: list[Evidence]
