export const boards = {
  affirm: "Affirm", airbnb: "Airbnb", anthropic: "Anthropic", asana: "Asana", chime: "Chime",
  cloudflare: "Cloudflare", coinbase: "Coinbase", datadog: "Datadog", discord: "Discord",
  doordashusa: "DoorDash USA", figma: "Figma", gusto: "Gusto", instacart: "Instacart",
  mongodb: "MongoDB", pinterest: "Pinterest", reddit: "Reddit", robinhood: "Robinhood", stripe: "Stripe",
};

export const normalize = value => (value.toLowerCase().match(/[a-z0-9]+/g) ?? []).join(" ");
const has = (text, word) => (" " + normalize(text) + " ").includes(" " + normalize(word) + " ");
const day = 86400000;
const validDate = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value)
  && Number.isFinite(Date.parse(value)) ? value.slice(0, 10) : null;

const cityAliases = {
  "austin": ["austin"], "new york": ["new york", "nyc", "manhattan", "brooklyn", "queens"],
  "new york city": ["new york", "nyc", "manhattan", "brooklyn", "queens"],
  "san francisco": ["san francisco", "san francisco bay area", "sf bay area"],
  "bengaluru": ["bengaluru", "bangalore"], "bangalore": ["bengaluru", "bangalore"],
  "texas": ["texas", "tx", "austin", "dallas", "houston", "san antonio", "plano", "fort worth"],
  "united states": ["united states", "usa", "us"],
};
const regionAliases = {
  ca: ["ca", "california"], california: ["ca", "california"],
  tx: ["tx", "texas"], texas: ["tx", "texas"],
  ny: ["ny", "new york"], "new york": ["ny", "new york"],
  wa: ["wa", "washington"], washington: ["wa", "washington"],
};
const knownRegions = {
  "san francisco": ["ca", "california"], austin: ["tx", "texas"],
  "new york": ["ny", "new york"], "new york city": ["ny", "new york"], seattle: ["wa", "washington"],
};
const roles = {
  "software engineer": ["software developer", "software development engineer"],
  "data analyst": ["business intelligence analyst", "analytics analyst"],
  "data engineer": ["data platform engineer", "data infrastructure engineer"],
  "backend engineer": ["back end engineer", "backend software engineer", "backend developer"],
};
const vague = /^(any|anything|whatever|not sure|unknown|idk|either)$/;
const genericRole = /^(engineer|developer|analyst|manager|designer|consultant|specialist)$/;
const genericPlace = /^(texas|california|washington|india|united states|usa|remote|anywhere)$/;
const multiple = /\bor\b|;|\s\/\s/i;

export function questions(request) {
  const role = normalize(request.role), location = normalize(request.location);
  const result = [];
  if (!role || vague.test(role) || genericRole.test(role) || multiple.test(request.role)) {
    result.push({field: "role", text: "Which job title or specialization should I benchmark?", example: "Software Engineer"});
  }
  if (!location || vague.test(location) || genericPlace.test(location) || multiple.test(request.location)) {
    result.push({field: "location", text: "Which city and state or country should I use?", example: "Austin, TX"});
  }
  return result;
}

export function locationMatches(label, scope) {
  const [city, ...regionParts] = normalizeScope(scope);
  const region = regionParts.join(" ");
  const places = cityAliases[city] ?? [city];
  if (!region) return places.some(place => has(label, place));
  return label.split(/;|\||\s+\/\s+/).some(office => places.some(place => has(office, place))
    && ((regionAliases[region] ?? [region]).some(area => has(office, area))
      || (places.includes(normalize(office)) && knownRegions[city]?.includes(region))));
}

function normalizeScope(scope) {
  return scope.replace(/\s*\(entire region\)$/i, "").split(",").map(normalize);
}

export function alternateTitles(role) {
  return roles[normalize(role)] ?? [];
}

export function parseJobs(token, rows) {
  const document = new DOMParser();
  // Only a textarea is parsed. Employer markup never becomes rendered DOM.
  const decode = text => document.parseFromString(
    "<!doctype html><textarea>" + text.replaceAll("<", "&lt;") + "</textarea>", "text/html",
  ).querySelector("textarea").value;
  return rows.flatMap(row => {
    if (!row.internal_job_id || typeof row.title !== "string" || typeof row.location?.name !== "string") return [];
    let url;
    try { url = new URL(row.absolute_url); } catch { return []; }
    if (url.protocol !== "https:") return [];
    const text = decode(String(row.content ?? ""))
      .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
      .replace(/<!--[\s\S]*?-->|<\/?[a-z][^>]*>/gi, " ");
    const metadata = Array.isArray(row.metadata) ? row.metadata : [];
    return [{
      id: token + ":" + row.internal_job_id, title: row.title, employer: boards[token], location: row.location.name,
      url: url.href, first_published: validDate(row.first_published), updated: validDate(row.updated_at),
      description: decode(text).replace(/\s+/g, " ").trim().slice(0, 12000),
      employment: normalize(String(metadata.find(item => item?.name?.toLowerCase() === "employment type")?.value ?? "")),
    }];
  });
}

export function matching(snapshot, request, titles, days, now) {
  const oldest = Date.parse(now) - days * day;
  const unique = new Map();
  const ordered = snapshot.slice().sort((a, b) => (b.first_published ?? b.updated ?? "").localeCompare(a.first_published ?? a.updated ?? ""));
  for (const job of ordered) {
    const date = job.first_published ?? job.updated;
    if (date && (Date.parse(date) < oldest || date > now)) continue;
    if (!titles.some(title => has(job.title, title)) || !locationMatches(job.location, request.location)) continue;
    if (request.seniority && !has(job.title, request.seniority)
      && !(normalize(request.seniority) === "senior" && has(job.title, "sr"))) continue;
    if (request.mode && !has(job.location + " " + job.description.slice(0, 2500), request.mode)
      && !(request.mode === "on-site" && has(job.description.slice(0, 2500), "onsite"))) continue;
    if (!unique.has(job.id)) unique.set(job.id, job);
  }
  return [...unique.values()];
}

const skills = {
  Python: ["python"], SQL: ["sql"], PostgreSQL: ["postgres", "postgresql"], JavaScript: ["javascript"],
  TypeScript: ["typescript"], React: ["react", "react.js"], Go: ["golang", "Go"], Java: ["java"],
  "C++": ["c++"], Kubernetes: ["kubernetes", "k8s"], Docker: ["docker"], AWS: ["aws", "amazon web services"],
  Azure: ["azure"], GCP: ["gcp", "google cloud platform"], Terraform: ["terraform"], "CI/CD": ["ci/cd"],
  Linux: ["linux"], "Distributed systems": ["distributed systems"], "Machine learning": ["machine learning"],
  Tableau: ["tableau"], "Power BI": ["power bi"], Looker: ["looker"], Excel: ["excel"], dbt: ["dbt"],
  Snowflake: ["snowflake"], Spark: ["spark", "apache spark"], Kafka: ["kafka"], Airflow: ["airflow"],
  "REST APIs": ["rest api", "rest apis"], Git: ["git"], "A/B testing": ["a/b testing", "experimentation"],
};

const escapeRegex = text => text.replace(/[.*+?^\x24{}()|[\]\\]/g, "\\$&");
export function skillEvidence(text) {
  return Object.fromEntries(Object.entries(skills).flatMap(([name, aliases]) => {
    const quotes = aliases.map(alias => text.match(new RegExp("(?<![\\w+#])" + escapeRegex(alias) + "(?![\\w+#])",
      alias === "Go" ? "" : "i"))?.[0]);
    const quote = quotes.find(Boolean);
    return quote ? [[name, quote]] : [];
  }));
}

const unit = "(?:USD|CAD|GBP|EUR|INR|AUD|US\\$|CA\\$|A\\$|\\$|£|€|₹)";
const amount = "(?:\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d+(?:\\.\\d+)?\\s*[kK]?)";
const context = /\b(base salary|salary|base pay|pay range|hourly rate|compensation range)\b/i;
const currencies = {"£": "GBP", "€": "EUR", "₹": "INR", "US$": "USD", "CA$": "CAD", "A$": "AUD"};
const money = value => Number(value.toLowerCase().replace(/[,\s]+|k$/g, "")) * (/k$/i.test(value) ? 1000 : 1);
export function payEvidence(job, requestedCurrency) {
  const {description, location} = job;
  const disclosed = [...description.matchAll(new RegExp(unit + "\\s*\\d", "gi"))]
    .some(match => context.test(description.slice(Math.max(0, match.index - 100), match.index + 40)));
  const matches = description.matchAll(new RegExp("(" + unit + ")\\s*(" + amount
    + ")\\s*(?:–|—|-|to)\\s*(" + unit + ")?\\s*(" + amount + ")(?![\\d,])", "gi"));
  const candidates = new Map();
  for (const [full, symbol, lowText, otherSymbol, highText] of matches) {
    const offset = description.indexOf(full);
    const before = description.slice(Math.max(0, offset - 95), offset);
    const after = description.slice(offset + full.length, offset + full.length + 26);
    if (!context.test(before + after)) continue;
    const annual = /\b(annual(?:ly)?|yearly|per year|a year)\b|\/\s*(yr|year)\b/i.test(before.slice(-35) + after);
    const hourly = /\b(hourly|per hour|an hour)\b|\/\s*(hr|hour)\b/i.test(before.slice(-35) + after);
    const suffix = after.match(/^\s*(USD|CAD|GBP|EUR|INR|AUD)\b/i)?.[1].toUpperCase();
    const marker = symbol.toUpperCase();
    const localUSD = /\b(?:united states|usa|us|NY|CA|WA|TX|CO|MA|austin|seattle|san francisco|new york)\b/i.test(location);
    const currency = marker === "$" ? (suffix ?? (localUSD ? "USD" : null)) : (currencies[marker] ?? marker);
    const currency2 = otherSymbol && (currencies[otherSymbol.toUpperCase()] ?? otherSymbol.toUpperCase());
    if (!currency || (currency2 && currency2 !== "$" && currency2 !== currency) || (suffix && suffix !== currency)) continue;
    const low = money(lowText), high = money(highText);
    if (annual === hourly || !Number.isFinite(low + high) || low <= 0 || low > high) continue;
    const period = annual ? "year" : "hour";
    candidates.set([low, high, currency, period].join(":"), {low, high, currency, period, excerpt: full + after});
  }
  const range = candidates.size === 1 ? [...candidates.values()][0] : null;
  const comparable = range && range.currency === requestedCurrency
    && (range.period === "year" || ["full time", "fulltime"].includes(job.employment));
  const midpoint = comparable ? Math.round((range.low + range.high) / 2 * (range.period === "hour" ? 2080 : 1)) : null;
  return {disclosed, range, midpoint};
}

const quantile = (sorted, fraction) => {
  const i = fraction * (sorted.length - 1), lower = Math.floor(i);
  return Math.round(sorted[lower] + (sorted[Math.ceil(i)] - sorted[lower]) * (i - lower));
};
const rank = map => [...map].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
const attach = (map, key, id) => map.set(key, [...(map.get(key) ?? []), id]);
export const number = value => new Intl.NumberFormat("en-US").format(value);

export function makeBrief(state) {
  const {postings, request, today, warnings, attempts} = state;
  const employers = new Map(), skillCounts = new Map();
  const since = Date.parse(today) - 30 * day;
  const evidence = postings.map(({description, employment, ...job}) => {
    const pay = payEvidence({...job, description, employment}, request.currency);
    const skills = skillEvidence(description);
    attach(employers, job.employer, job.id);
    for (const name of Object.keys(skills)) attach(skillCounts, name, job.id);
    return {...job, skills, pay: pay.range, pay_disclosed: pay.disclosed, annual_midpoint: pay.midpoint};
  });
  const ids = evidence.map(job => job.id), dated = evidence.filter(job => job.first_published),
    recent = dated.filter(job => Date.parse(job.first_published) >= since && job.first_published <= today);
  const reported = evidence.filter(job => job.pay_disclosed);
  const comparable = evidence.filter(job => job.annual_midpoint !== null);
  const sorted = comparable.map(job => job.annual_midpoint).sort((a, b) => a - b);
  const band = sorted.length >= 3 ? [quantile(sorted, 0.25), quantile(sorted, 0.75)] : null;
  const median = band ? quantile(sorted, 0.5) : null;
  const top = rank(skillCounts).slice(0, 5);
  const sizes = evidence.length || 1;
  const insight = (topic, finding, idList, coverage, allowHigh = true) => ({
    topic, finding, posting_count: idList.length, posting_ids: idList,
    confidence: allowHigh && !warnings.length && !state.capped && idList.length >= 30 && coverage >= 0.60
      ? "High" : idList.length >= 10 && coverage >= 0.25 ? "Medium" : "Low",
  });
  const hard = ids.length >= 60 && recent.length >= 25 && employers.size >= 6 && !warnings.length;
  const light = ids.length >= 10 && ids.length <= 20 && dated.length / sizes >= 0.8
    && employers.size <= 4 && recent.length <= 5 && !warnings.length;
  return {
    summary: "The search found " + ids.length + " matching open postings for " + request.role + " in "
      + request.location + " across the selected employer feeds. " + recent.length
      + " were first published in the last 30 days, and " + comparable.length + " had comparable annual pay.",
    insights: [
      insight("Demand and volume", ids.length + " unique postings. Leading employers "
        + (rank(employers).slice(0, 4).map(([name, jobs]) => name + " (" + jobs.length + ")").join(", ") || "unavailable") + ".",
        ids, state.feedsOk / Object.keys(boards).length),
      insight("Recency", recent.length + " of " + dated.length + " dated postings were first published in the last 30 days.",
        dated.map(job => job.id), dated.length / sizes),
      insight("Pay disclosure", reported.length + " of " + ids.length + " ads had a recognizable pay disclosure.",
        reported.map(job => job.id), reported.length / sizes),
      insight("Compensation", band ? "Median " + request.currency + " " + number(median) + " per year. Middle 50% "
        + number(band[0]) + " to " + number(band[1]) + "." : "Fewer than three comparable ranges. A salary band is unavailable.",
        comparable.map(job => job.id), comparable.length / sizes),
      insight("Skills", top.length ? top.map(([name, jobs]) => name + " (" + jobs.length + ")").join(", ")
        + ". Counted once per ad." : "No skills detected by the hosted skill dictionary.",
        [...new Set(top.flatMap(([, jobs]) => jobs))], evidence.filter(job => Object.keys(job.skills).length).length / sizes, false),
    ],
    recommendations: {job_title: request.role, annual_salary_band: band, currency: request.currency, lead_skills: top.slice(0, 3).map(([name]) => name)},
    hiring_outlook: {rating: hard ? "Hard to fill" : light ? "Favourable" : "Competitive",
      reason: hard ? "Many recent ads across several employers indicate strong demand-side pressure."
        : light ? "Few recent ads in this panel suggest lighter demand-side pressure."
        : ids.length < 10 ? "This sample is too thin for a stronger demand-side classification."
          : "Observed job advertising warrants benchmarked pay and a clear job ad."},
    run_notes: {
      as_of_utc: today, original_request: state.original, resolved_request: request, clarification: state.answers,
      search_attempts: attempts, postings_analysed: ids.length, configured_employer_feeds: Object.values(boards),
      warnings: [...warnings, ...(ids.length < 24 ? ["The final sample was below the target of 24."] : []),
        ...(state.capped ? ["The public demo capped analysis at 150 postings."] : [])],
      assumptions: ["This technology-heavy employer panel measures advertised demand. It cannot establish candidate supply.",
        "Pay percentiles use comparable ad-level range midpoints. Full-time hourly pay uses 2,080 hours per year.",
        "The hosted demo uses a local skill dictionary and AI-assisted search when available."],
    },
    evidence,
  };
}

export function markdown(brief) {
  const note = brief.run_notes, rec = brief.recommendations;
  const salary = rec.annual_salary_band ? rec.currency + " " + rec.annual_salary_band.map(number).join(" to ") + " per year" : "Insufficient comparable evidence";
  return [
    "# Talent market brief", "", brief.summary, "", "## Market insights", "",
    ...brief.insights.map(x => "- **" + x.topic + "** (" + x.confidence + ", " + x.posting_count + " postings). " + x.finding),
    "", "## Recommendations", "", "- Suggested title " + rec.job_title, "- Salary band " + salary,
    "- Lead with " + (rec.lead_skills.join(", ") || "skills verified by the hiring manager."),
    "", "## Hiring outlook", "", "**" + brief.hiring_outlook.rating + ".** " + brief.hiring_outlook.reason,
    "", "## Run notes", "", "- Observed " + note.as_of_utc,
    ...note.search_attempts.map(x => "- " + x.days + " days, " + x.titles.join(" / ") + ", " + x.count + " matches (" + x.source + ")."),
    ...note.clarification.map(x => "- " + x.question + " **Answer:** " + (x.answer || "(blank)")),
    ...note.warnings.map(x => "- " + x), ...note.assumptions.map(x => "- " + x),
    "", "## Posting evidence", "",
    ...brief.evidence.map(x => "- [" + x.title.replace(/[\[\]]/g, "") + " · " + x.employer + "](" + x.url + ") (" + x.id + ")"),
    "",
  ].join("\n");
}
