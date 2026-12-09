import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { autoTicket, placeItems, planItems, recordHelpers, ticketHelpers, threadItem } from "../helpers.ts";
import { allSteps, applyOp, parseOp, readStored } from "../plan.ts";
import { createPlanService } from "../plan-service.ts";

const MIN = 60_000;
const run = (plans, raw, now) => applyOp(plans, parseOp(raw), now);
const read = { timeline: true, threads: true };
const fromRecord = (record) => ({ ...record, fromRecord: true, rowId: record.alias, completedAt: record.endedAt ?? null, startedAt: record.startedAt ?? null });
const threadRow = (id, extra = {}) => ({
  id, projectId: "proj_1", title: "Проверка правил", titleFallback: null, status: "active", runtime: { displayStatus: "active" },
  hasPendingInteraction: false, originKind: null, visibility: "visible", archivedAt: null, createdAt: 10 * MIN, updatedAt: 11 * MIN, ...extra,
});
const agent = (id, title, extra = {}) => ({ id, kind: "agent", title, status: "active", startedAt: 10 * MIN, completedAt: null, command: null, running: [], ...extra });
const step = (plan, title) => allSteps(plan).find((item) => item.title === title);
/** Record, then store and read back, as the server and a reload do. */
const record = (plan, items, now) => readStored(JSON.parse(JSON.stringify({ plans: [recordHelpers(plan, items, now, read) ?? plan] })))[0];

function planWith(ticketAgent) {
  let { plans } = run([], { id: "p", title: "План", epics: [{ name: "Очередь 1: проверка", tickets: ["Правила", "Карточка"] }] }, 0);
  ({ plans } = run(plans, { id: "p", start: [{ ticket: "Правила", agent: ticketAgent }] }, 5 * MIN));
  return plans;
}

test("a subagent thread tied by its thr_ id stands under its ticket, as a subagent with a link", () => {
  const [plan] = planWith("thr_abc");
  const item = threadItem(threadRow("thr_abc"));
  assert.equal(item.kind, "agent");
  assert.equal(item.status, "active");
  assert.equal(item.href, "/projects/proj_1/threads/thr_abc");
  const { byTicket, unplaced } = placeItems(plan, [item]);
  assert.deepEqual(byTicket.get(step(plan, "Правила")), [item]);
  assert.deepEqual(unplaced, []);
  const shown = ticketHelpers(step(plan, "Правила"), byTicket.get(step(plan, "Правила")), fromRecord);
  assert.deepEqual(shown, [item], "the live item itself, drawn by the same row as a subagent");
  // By its title too, with the same normalisation.
  const [byTitle] = planWith("  проверка ПРАВИЛ ");
  assert.deepEqual(placeItems(byTitle, [item]).byTicket.get(step(byTitle, "Правила")), [item]);
});

test("the helper stays under its ticket after review and after acceptance", () => {
  let plans = planWith("thr_abc");
  const live = threadItem(threadRow("thr_abc"));
  plans = [record(plans[0], [live], 12 * MIN)];
  assert.equal(step(plans[0], "Правила").helpers.length, 1);

  ({ plans } = run(plans, { id: "p", review: ["Правила"] }, 20 * MIN));
  let ticket = step(plans[0], "Правила");
  assert.equal(ticket.status, "review");
  assert.deepEqual(placeItems(plans[0], [live]).byTicket.get(ticket), [live], "still placed while it runs");
  assert.equal(ticketHelpers(ticket, [], fromRecord)[0].id, "thr_abc", "and recorded when it is gone from the list");

  ({ plans } = run(plans, { id: "p", accept: [{ ticket: "Правила", confirmed: 2, total: 2 }] }, 30 * MIN));
  ticket = step(plans[0], "Правила");
  assert.equal(ticket.status, "done");
  const shown = ticketHelpers(ticket, [], fromRecord);
  assert.equal(shown.length, 1);
  assert.equal(shown[0].href, "/projects/proj_1/threads/thr_abc");
  // Sending the epics again keeps the records.
  ({ plans } = run(plans, { id: "p", epics: [{ name: "Очередь 1: проверка", tickets: ["Правила", "Карточка", "Новый"] }] }, 31 * MIN));
  assert.equal(step(plans[0], "Правила").helpers.length, 1);
});

test("a subagent that finished in an earlier turn shows after a reload as finished, with its time", () => {
  const plans = planWith("Проверить ссылки");
  // Running: bb's background task id, matched to its timeline row.
  const running = agent("task_1", "Проверить ссылки", { rowId: "row_1", name: "Неон", nameFromHistory: true, model: "claude-sonnet-5-5" });
  let plan = record(plans[0], [running], 11 * MIN);
  // Done in the same turn: the timeline row's id.
  const done = agent("row_1", "Проверить ссылки", { status: "done", completedAt: 22 * MIN });
  plan = record(plan, [done], 23 * MIN);
  let [saved] = step(plan, "Правила").helpers;
  assert.deepEqual(
    { id: saved.id, alias: saved.alias, status: saved.status, startedAt: saved.startedAt, endedAt: saved.endedAt, name: saved.name },
    { id: "task_1", alias: "row_1", status: "done", startedAt: 10 * MIN, endedAt: 22 * MIN, name: "Неон" },
    "one record, not two",
  );
  // Next turn: the agent is in no list any more; the reloaded plan still has it.
  assert.equal(recordHelpers(plan, [], 40 * MIN, read), null, "nothing to write");
  const [shown] = ticketHelpers(step(plan, "Правила"), [], fromRecord);
  assert.equal(shown.status, "done");
  assert.equal(shown.completedAt - shown.startedAt, 12 * MIN);

  // A running record whose agent vanished from a list that was read is closed at that time.
  plan = record(plans[0], [running], 11 * MIN);
  plan = record(plan, [], 15 * MIN);
  [saved] = step(plan, "Правила").helpers;
  assert.equal(saved.status, "done");
  assert.equal(saved.endedAt, 15 * MIN);
  // Not when its list could not be read.
  const thread = record(planWith("thr_abc")[0], [threadItem(threadRow("thr_abc"))], 11 * MIN);
  assert.equal(recordHelpers(thread, [], 15 * MIN, { timeline: true, threads: false }), null);
});

test("an idle subagent thread stays under its ticket as finished", () => {
  const plans = planWith("thr_abc");
  let plan = record(plans[0], [threadItem(threadRow("thr_abc"))], 11 * MIN);
  const idle = threadItem(threadRow("thr_abc", { status: "idle", runtime: { displayStatus: "idle" }, statusChangedAt: 25 * MIN }));
  assert.equal(idle.status, "done");
  plan = record(plan, [idle], 26 * MIN);
  const [saved] = step(plan, "Правила").helpers;
  assert.equal(saved.kind, "thread");
  assert.equal(saved.status, "done");
  assert.equal(saved.endedAt, 25 * MIN);
  assert.deepEqual(ticketHelpers(step(plan, "Правила"), [idle], fromRecord), [idle]);
  // Failed and waiting threads.
  assert.equal(threadItem(threadRow("t", { status: "error", runtime: { displayStatus: "error" } })).status, "error");
  const waiting = threadItem(threadRow("t", { status: "idle", runtime: { displayStatus: "idle" }, hasPendingInteraction: true }));
  assert.equal(waiting.status, "active");
  assert.equal(waiting.waiting, true);
  // Forks, hidden and archived threads are not helpers.
  assert.equal(threadItem(threadRow("t", { originKind: "fork" })), null);
  assert.equal(threadItem(threadRow("t", { visibility: "hidden" })), null);
  assert.equal(threadItem(threadRow("t", { archivedAt: 1 })), null);
});

test("helpers tied to no ticket are placed: one ticket in work, several, none", () => {
  const thread = threadItem(threadRow("thr_free", { createdAt: 8 * MIN }));
  const sub = agent("task_free", "Без привязки", { startedAt: 8 * MIN });

  // One ticket in work.
  let { plans } = run([], { id: "p", title: "План", epics: [{ name: "Очередь 1", tickets: ["А", "Б"] }, { name: "Очередь 2", tickets: ["В"] }] }, 0);
  let { byTicket, unplaced } = placeItems(plans[0], [thread, sub]);
  assert.deepEqual(byTicket.get(step(plans[0], "А")), [thread, sub]);
  assert.deepEqual(unplaced, []);

  // Several in work: the one taken into work last by the helper's start.
  ({ plans } = run(plans, { id: "p", start: ["Б"] }, 5 * MIN));
  ({ plans } = run(plans, { id: "p", start: ["В"] }, 9 * MIN));
  ({ byTicket } = placeItems(plans[0], [thread, sub]));
  assert.deepEqual(byTicket.get(step(plans[0], "Б")), [thread, sub], "В was started after them");
  assert.equal(autoTicket(plans[0], 9.5 * MIN), step(plans[0], "В"));
  // The place is recorded and stays when another ticket starts later.
  let plan = record(plans[0], [thread, sub], 9 * MIN);
  ({ plans } = run([plan], { id: "p", rework: [] , start: ["А"] }, 12 * MIN));
  ({ byTicket } = placeItems(plans[0], [thread, sub]));
  assert.deepEqual(byTicket.get(step(plans[0], "Б")), [thread, sub]);

  // None in work: the ticket in review or accepted last.
  ({ plans } = run([], { id: "q", title: "План", tickets: ["А", "Б", "В"] }, 0));
  ({ plans } = run(plans, { id: "q", review: ["А"] }, 2 * MIN));
  ({ plans } = run(plans, { id: "q", start: ["Б"] }, 3 * MIN));
  ({ plans } = run(plans, { id: "q", accept: [{ ticket: "Б", confirmed: 1, total: 1 }] }, 4 * MIN));
  assert.equal(allSteps(plans[0]).some((s) => s.status === "active"), false);
  ({ byTicket, unplaced } = placeItems(plans[0], [sub]));
  assert.deepEqual(byTicket.get(step(plans[0], "Б")), [sub], "Б was accepted after А went to review");
  assert.deepEqual(unplaced, []);

  // Nobody started the plan: the first open ticket of the first unfinished queue.
  const fresh = { stages: [{ name: "Очередь 1", steps: [{ title: "x", status: "done" }] }, { name: "Очередь 2", steps: [{ title: "y", status: "pending" }, { title: "z", status: "pending" }] }] };
  assert.equal(autoTicket(fresh, null).title, "y");
});

test("an explicit tie moves a helper off the ticket it was placed on", () => {
  let { plans } = run([], { id: "p", title: "План", tickets: ["А", "Б"] }, 0);
  const sub = agent("task_1", "Ссылки");
  let plan = record(plans[0], [sub], 1 * MIN);
  assert.equal(step(plan, "А").helpers.length, 1);
  ({ plans } = run([plan], { id: "p", assign: [{ ticket: "Б", agent: "Ссылки" }] }, 2 * MIN));
  plan = record(plans[0], [sub], 3 * MIN);
  assert.equal(step(plan, "А").helpers, undefined);
  assert.equal(step(plan, "Б").helpers[0].id, "task_1");
});

test("only work of this plan is placed: running, started since the plan, or recorded", () => {
  const plan = { ...planWith("x")[0], startedAt: 5 * MIN };
  const old = threadItem(threadRow("thr_old", { status: "idle", runtime: { displayStatus: "idle" }, createdAt: 0, statusChangedAt: 1 }));
  const fresh = threadItem(threadRow("thr_new", { status: "idle", runtime: { displayStatus: "idle" }, createdAt: plan.startedAt + 1 }));
  const busy = threadItem(threadRow("thr_busy", { createdAt: 0 }));
  assert.deepEqual(planItems(plan, [old, fresh, busy]).map((item) => item.id), ["thr_new", "thr_busy"]);
});

test("the shown plan is touched in place, and only when helpers changed", async () => {
  let stored;
  let writes = 0;
  const service = createPlanService({ store: { load: async () => stored, save: async (_, value) => { writes += 1; stored = value; } }, now: () => 1000 });
  await service.apply("thr", { id: "p", title: "План", tickets: ["А"] });
  const before = writes;
  const sub = agent("task_1", "Ссылки");
  assert.equal(await service.touch("thr", (plan) => recordHelpers(plan, [sub], 2000, read)), true);
  assert.equal(await service.touch("thr", (plan) => recordHelpers(plan, [sub], 3000, read)), false);
  assert.equal(writes, before + 1);
  const [plan] = await service.list("thr");
  assert.equal(plan.updatedAt, 1000, "recording does not move the plan's time");
  assert.equal(plan.stages[0].steps[0].helpers[0].id, "task_1");
});

test("one word for helpers: the card names no separate kind of thread and has no list of its own for them", () => {
  const i18n = readFileSync(new URL("../i18n.ts", import.meta.url), "utf8");
  assert.doesNotMatch(i18n, /дочерн|child thread/i);
  const app = readFileSync(new URL("../app.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(app, /ChildWork|childThreads/);
});
