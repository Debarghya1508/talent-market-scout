import {test} from "node:test";
import assert from "node:assert/strict";
import {makeGraph, Command} from "./graph.mjs";
import {locationMatches, markdown, payEvidence, skillEvidence} from "./market.mjs";

const posting = (id, location = "Austin, TX") => ({
  id: "test:" + id, title:"Software Engineer", location, employer:"Test Employer",
  url:"https://example.com/job/" + id, first_published:new Date().toISOString().slice(0,10),
  description:"Annual base salary USD 120,000 to USD 180,000 per year. PostgreSQL, Postgres and Python.",
  employment:"full time",
});
const request = {role:"Engineer", location:"Texas", seniority:"", mode:"", currency:"USD"};
const selected = async () => ({titles:["Software Engineer"], days:90});

test("a vague answer pauses again without fetching; resume keeps the confirmed location", async () => {
  let calls = 0;
  const graph = makeGraph({choose:selected, load:async () => {
    calls++;
    return {jobs:[posting(1),posting(2),posting(3),posting(3),posting(4,"Austin, MN")], warnings:[], feedsOk:18};
  }});
  const config = {configurable:{thread_id:"ambiguous"}};
  let result = await graph.invoke({original:request}, config);
  assert.equal(result.__interrupt__[0].value.questions.length, 2);
  result = await graph.invoke(new Command({resume:{role:"not sure", location:"Austin, TX"}}), config);
  assert.equal(result.__interrupt__[0].value.questions.length, 1);
  assert.equal(calls, 0);
  result = await graph.invoke(new Command({resume:{role:"Software Engineer"}}), config);
  assert.equal(calls, 1);
  assert.equal(result.brief.evidence.length, 3);
  assert.equal(result.brief.run_notes.search_attempts.length, 3);
  assert.equal(result.brief.run_notes.search_attempts[0].source, "model tool call");
  assert.equal(result.brief.run_notes.clarification.length, 3);
  assert.deepEqual(result.brief.recommendations.annual_salary_band, [150000,150000]);
  assert.match(markdown(result.brief), /https:\/\/example.com\/job\/1/);
});

test("a clear request skips the pause, and an out-of-scope model title falls back", async () => {
  const graph = makeGraph({choose:async () => ({titles:["Doctor"], days:90}), load:async () => ({
    jobs:Array.from({length:27},(_,index) => posting(index)), warnings:[], feedsOk:18,
  })});
  const result = await graph.invoke({original:{...request, role:"Software Engineer", location:"Austin, TX"}},
    {configurable:{thread_id:"clear"}});
  assert.equal(result.brief.evidence.length, 27);
  assert.equal(result.brief.run_notes.clarification.length, 0);
  assert.equal(result.brief.run_notes.search_attempts.length, 1);
  assert.equal(result.brief.run_notes.search_attempts[0].source, "rules");
});

test("geography, comparable pay and skill aliases stay evidence based", () => {
  assert.equal(locationMatches("Austin, MN; Dallas, TX", "Austin, TX"), false);
  assert.equal(locationMatches("Austin", "Austin, TX"), true);
  assert.deepEqual(skillEvidence("postgres Postgres and PostgreSQL Python"), {PostgreSQL:"postgres",Python:"Python"});
  assert.equal(payEvidence({...posting(1), location:"Toronto", description:"Base salary $50 to $80 per hour."},"USD").midpoint, null);
  assert.equal(payEvidence({...posting(1), description:"Base salary USD 50 to USD 80 per hour."},"USD").midpoint, 135200);
});
