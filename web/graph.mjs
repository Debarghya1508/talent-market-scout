import { Annotation, Command, END, MemorySaver, START, StateGraph, interrupt } from "@langchain/langgraph/web";
import { tool } from "@langchain/core/tools";
import { AsyncLocalStorageProviderSingleton } from "@langchain/core/singletons";
import { z } from "zod";
import { alternateTitles, makeBrief, matching, normalize, questions } from "./market.mjs";

z.config({jitless: true});

const Run = Annotation.Root({
  original: Annotation(), request: Annotation(), pending: Annotation(), answers: Annotation(),
  today: Annotation(), snapshot: Annotation(), postings: Annotation(), warnings: Annotation(),
  feedsOk: Annotation(), plan: Annotation(), attempts: Annotation(), capped: Annotation(), brief: Annotation(),
});
const querySchema = z.object({
  titles: z.array(z.string().min(1).max(100)).min(1).max(4),
  days: z.number().int().min(30).max(90),
});

// The browser runtime has no Node AsyncLocalStorage. The clarification node is
// synchronous, so store its interrupt context only for the synchronous call.
class SynchronousContext {
  #store;
  getStore() { return this.#store; }
  enterWith(store) { this.#store = store; }
  run(store, callback) {
    const previous = this.#store;
    this.#store = store;
    try { return callback(); }
    finally { this.#store = previous; }
  }
}
AsyncLocalStorageProviderSingleton.initializeGlobalInstance(new SynchronousContext());

export function makeGraph({load, choose, progress = () => {}}) {
  const intake = state => ({
    request: state.original, pending: questions(state.original), answers: [], attempts: [],
    postings: [], warnings: [], today: new Date().toISOString().slice(0, 10), capped: false,
  });

  function clarify(state) {
    let pending = state.pending;
    let request = {...state.request};
    const answers = [];
    while (pending.length) {
      const reply = interrupt({questions: pending});
      const accepted = new Set();
      for (const question of pending) {
        const answer = typeof reply?.[question.field] === "string" ? reply[question.field].trim() : "";
        answers.push({field: question.field, question: question.text, answer});
        if (answer && answer.length <= 100) {
          request = {...request, [question.field]: answer};
          accepted.add(question.field);
        }
      }
      const unresolved = new Set(questions(request).map(question => question.field));
      pending = pending.filter(question => !accepted.has(question.field) || unresolved.has(question.field));
    }
    return {request, answers};
  }

  async function plan(state) {
    progress("Planning the search…");
    const original = state.request.role;
    const allowed = [original, ...alternateTitles(original)];
    let titles = [original], days = 90, source = "rules";
    let notes = [];
    try {
      const proposed = querySchema.parse(await choose(state.request, allowed));
      const index = new Map(allowed.map(title => [normalize(title), title]));
      const normalized = [...new Set(proposed.titles.map(normalize))];
      if (!normalized.includes(normalize(original)) || !normalized.every(title => index.has(title))) {
        throw new Error("Search outside the allowed titles");
      }
      titles = normalized.map(title => index.get(title));
      days = proposed.days;
      source = "model tool call";
    } catch {
      notes = ["AI planning was unavailable or suggested an out-of-scope query. The standard plan was used."];
    }
    return {plan: {titles, days, source}, warnings: notes};
  }

  async function fetchJobs(state) {
    progress(state.attempts.length ? "Widening the title and date window…" : "Checking live employer feeds…");
    const data = state.snapshot
      ? {jobs: state.snapshot, warnings: [], feedsOk: state.feedsOk}
      : await load(state.request);
    const searchJobs = tool(({titles}) => matching(data.jobs, state.request, titles, state.plan.days, state.today), {
      name: "search_jobs", description: "Find deduplicated posting evidence from the selected Greenhouse feeds.",
      schema: z.object({titles: z.array(z.string()).min(1).max(8)}),
    });
    const hits = await searchJobs.invoke({titles: state.plan.titles});
    const postings = [...new Map([...state.postings, ...hits].map(job => [job.id, job])).values()];
    return {
      snapshot: data.jobs, feedsOk: data.feedsOk, postings: postings.slice(0, 150), capped: postings.length > 150,
      warnings: [...state.warnings, ...data.warnings],
      attempts: [...state.attempts, {...state.plan, count: postings.length}],
    };
  }

  function broaden(state) {
    const titles = [...new Set([...state.plan.titles, ...alternateTitles(state.request.role)])];
    return {plan: {titles, days: state.attempts.length === 1 ? 150 : 240, source: "broadened"}};
  }

  function brief(state) {
    progress("Checking pay and posting evidence…");
    return {brief: makeBrief(state)};
  }

  return new StateGraph(Run)
    .addNode("intake", intake).addNode("clarify", clarify).addNode("planSearch", plan)
    .addNode("fetchJobs", fetchJobs).addNode("broaden", broaden).addNode("writeBrief", brief)
    .addEdge(START, "intake")
    .addConditionalEdges("intake", state => state.pending.length ? "clarify" : "planSearch", ["clarify", "planSearch"])
    .addEdge("clarify", "planSearch").addEdge("planSearch", "fetchJobs")
    .addConditionalEdges("fetchJobs", state => state.postings.length < 24 && state.attempts.length < 3 && state.feedsOk
      ? "broaden" : "writeBrief", ["broaden", "writeBrief"])
    .addEdge("broaden", "fetchJobs").addEdge("writeBrief", END)
    .compile({checkpointer: new MemorySaver()});
}

export { Command };
