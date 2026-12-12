import { Command, makeGraph } from "./graph.mjs";
import { alternateTitles, boards, locationMatches, markdown, normalize, number, parseJobs } from "./market.mjs";

const get = selector => document.querySelector(selector);
const form = get("#request"), status = get("#status"), continuation = get("#continuation"), output = get("#result");
const controls = [get("#run"), get("#clear-example"), get("#ambiguous-example")];
const setStatus = text => { status.hidden = false; status.textContent = text; };
const placeholder = (tag, text, style) => {
  const element = document.createElement(tag);
  element.textContent = text;
  if (style) element.className = style;
  return element;
};

async function load(request) {
  const titles = [request.role, ...alternateTitles(request.role)].map(title => " " + normalize(title) + " ");
  const eligible = jobs => jobs.filter(job => typeof job.title === "string" && typeof job.location?.name === "string"
    && titles.some(title => (" " + normalize(job.title) + " ").includes(title))
    && locationMatches(job.location.name, request.location));
  async function readBoard(token, includeContent = false) {
    const url = "https://boards-api.greenhouse.io/v1/boards/" + token + "/jobs";
    const response = await fetch(url + (includeContent ? "?content=true" : ""), {signal: AbortSignal.timeout(20000)});
    if (!response.ok) throw new Error("Feed unavailable");
    const feed = await response.json();
    if (!Array.isArray(feed.jobs)) throw new Error("Invalid feed");
    return eligible(feed.jobs);
  }
  const outcomes = await Promise.all(Object.keys(boards).map(async token => {
    let listings;
    try {
      listings = await readBoard(token);
    } catch {
      return {jobs: [], available:false, warning: boards[token] + " feed was unavailable."};
    }
    if (!listings.length) return {jobs:[], available:true, warning:null};
    try {
      return {jobs:parseJobs(token, await readBoard(token, true)), available:true, warning:null};
    } catch {
      return {jobs:parseJobs(token, listings), available:true, warning:boards[token] + " posting descriptions were unavailable."};
    }
  }));
  return {jobs: outcomes.flatMap(value => value.jobs), warnings: outcomes.flatMap(value => value.warning ?? []),
    feedsOk: outcomes.filter(value => value.available).length};
}

async function choose(request, titles) {
  const response = await fetch("/api/plan", {
    method: "POST", headers: {"content-type": "application/json"},
    body: JSON.stringify({titles}), signal: AbortSignal.timeout(22000),
  });
  if (!response.ok) throw new Error("Planning was unavailable");
  return response.json();
}

let graph, config, downloads = [];
function clearView() {
  for (const url of downloads) URL.revokeObjectURL(url);
  downloads = [];
  continuation.replaceChildren();
  output.replaceChildren();
}

function showQuestion(questionSet) {
  setStatus("The search is paused for clarification.");
  const review = placeholder("form", "", "review");
  review.append(placeholder("h3", "Confirm the search scope"));
  for (const question of questionSet.questions) {
    const label = placeholder("label", question.text);
    label.htmlFor = "clarify-" + question.field;
    const answer = document.createElement("input");
    answer.id = label.htmlFor;
    answer.name = question.field;
    answer.placeholder = question.example;
    answer.maxLength = 100;
    answer.required = true;
    review.append(label, answer);
  }
  const resume = placeholder("button", "Resume search", "primary");
  review.append(resume);
  review.addEventListener("submit", event => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(review));
    for (const item of review.elements) item.disabled = true;
    void invoke(new Command({resume: data}));
  });
  continuation.replaceChildren(review);
  review.querySelector("input").focus();
}

function listDetail(parent, title, values) {
  const details = document.createElement("details");
  const items = document.createElement("ul");
  for (const value of values) items.append(placeholder("li", value));
  details.append(placeholder("summary", title), items);
  parent.append(details);
}

function metric(label, value) {
  const card = placeholder("p", "", "metric");
  card.append(placeholder("strong", value), placeholder("span", label));
  return card;
}

function download(label, type, name, data) {
  const link = placeholder("a", label);
  link.href = URL.createObjectURL(new Blob([data], {type}));
  downloads.push(link.href);
  link.download = name;
  return link;
}

function showBrief(brief) {
  status.hidden = true;
  const note = brief.run_notes;
  const rec = brief.recommendations;
  const salary = rec.annual_salary_band
    ? rec.currency + " " + rec.annual_salary_band.map(number).join(" to ") + " per year"
    : "Insufficient comparable evidence";
  const metrics = placeholder("div", "", "metrics");
  metrics.append(metric("Matching postings", String(note.postings_analysed)), metric("Employers in sample",
    String(new Set(brief.evidence.map(job => job.employer)).size)), metric("Hiring outlook", brief.hiring_outlook.rating));
  output.append(placeholder("p", brief.summary, "result-summary"), metrics);
  for (const insight of brief.insights) {
    const row = placeholder("article", "", "finding"), title = placeholder("h4", insight.topic);
    title.append(placeholder("span", insight.confidence + " · " + insight.posting_count + " supporting ads", "confidence"));
    row.append(title, placeholder("p", insight.finding));
    output.append(row);
  }
  const recommendations = document.createElement("ul");
  for (const value of ["Title · " + rec.job_title, "Salary band · " + salary,
    "Lead skills · " + (rec.lead_skills.join(", ") || "Confirm with the hiring manager")]) {
    recommendations.append(placeholder("li", value));
  }
  output.append(placeholder("h3", "Recommendations"), recommendations, placeholder("p", brief.hiring_outlook.reason));
  const exports = placeholder("div", "", "exports");
  exports.append(download("Download Markdown", "text/markdown", "market-brief.md", markdown(brief)),
    download("Download JSON", "application/json", "market-brief.json", JSON.stringify(brief, null, 2)));
  output.append(exports);
  listDetail(output, "Run notes", [
    ...note.search_attempts.map(attempt => attempt.days + " days · " + attempt.count + " ads · " + attempt.source),
    ...note.clarification.map(answer => answer.question + " " + (answer.answer || "(blank)")),
    ...note.warnings, ...note.assumptions,
  ]);
  if (brief.evidence.length) {
    const details = document.createElement("details"), items = document.createElement("ul");
    for (const job of brief.evidence) {
      const li = document.createElement("li"), link = placeholder("a", job.title + " · " + job.employer);
      link.href = job.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      li.append(link);
      items.append(li);
    }
    details.append(placeholder("summary", "Posting evidence (" + brief.evidence.length + ")"), items);
    output.append(details);
  }
}

async function invoke(input) {
  controls.forEach(control => { control.disabled = true; });
  try {
    const result = await graph.invoke(input, config);
    continuation.replaceChildren();
    const interruption = result.__interrupt__?.[0]?.value;
    if (interruption) showQuestion(interruption);
    else if (result.brief) showBrief(result.brief);
    else throw new Error("Graph returned no outcome");
  } catch (error) {
    continuation.replaceChildren();
    console.error(error);
    setStatus("The search could not finish. Start a new run to retry.");
  } finally {
    controls.forEach(control => { control.disabled = false; });
  }
}

form.addEventListener("submit", event => {
  event.preventDefault();
  const original = Object.fromEntries([...new FormData(form)].map(([key, value]) => [key, value.trim()]));
  clearView();
  setStatus("Checking the hiring request…");
  graph = makeGraph({load, choose, progress: setStatus});
  config = {configurable: {thread_id: crypto.randomUUID()}};
  void invoke({original});
});

function fill(role, location) {
  form.reset();
  form.elements.role.value = role;
  form.elements.location.value = location;
  form.requestSubmit();
}
get("#clear-example").addEventListener("click", () => fill("Software Engineer", "San Francisco, CA"));
get("#ambiguous-example").addEventListener("click", () => fill("Engineer", "Texas"));
