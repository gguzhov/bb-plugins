// Who works on which ticket: every subagent, subagent thread and background
// command of the thread is placed under a ticket, and the place is written
// into the ticket (`helpers`) so it stays after the agent finished, after the
// ticket was accepted and after a reload. Pure functions: the server records,
// the card places the same way to show what runs now.
import { allSteps, LIMITS, type Helper, type Plan, type PlanStep } from "./plan.ts";
import { linkAgents, type Busy } from "./hint.ts";
import { stripCodes } from "./agent-names.ts";

/** A live item as the activity RPC gives it; only what placing and recording read. */
export interface LiveItem extends Busy {
  id: string;
  status: Helper["status"];
  startedAt: number | null;
  completedAt: number | null;
  /** The finished timeline row of a running agent: its id once it is done. */
  rowId?: string;
  name?: string | null;
  nameFromHistory?: boolean;
  model?: string | null;
  href?: string | null;
  waiting?: boolean;
}

const key = (value: string) => value.replace(/\s+/g, " ").trim().toLocaleLowerCase();

/** The record and the live item are the same helper: by id, or by the agent's other id. */
export function sameHelper(record: Pick<Helper, "id" | "alias">, item: Pick<LiveItem, "id" | "rowId">): boolean {
  const ids = [item.id, item.rowId].filter((id): id is string => typeof id === "string" && id !== "");
  return ids.includes(record.id) || (record.alias !== undefined && ids.includes(record.alias));
}

/** When the ticket was last taken into work: its start, or its last return for rework. */
const takenAt = (step: PlanStep) => Math.max(step.startedAt ?? 0, step.reworkAt ?? 0);

/**
 * The ticket a helper tied to none goes under:
 * one ticket in work: that one; several: the one taken into work last by the
 * helper's start (the latest of them if all came later); none in work: the
 * ticket in review or accepted last; a plan nobody started: the first open
 * ticket of the first unfinished queue.
 */
export function autoTicket(plan: Pick<Plan, "stages">, startedAt: number | null): PlanStep | null {
  const steps = allSteps(plan);
  const active = steps.filter((step) => step.status === "active");
  if (active.length === 1) return active[0]!;
  const latest = (list: PlanStep[], at: (step: PlanStep) => number) =>
    list.reduce((best, step) => (at(step) > at(best) ? step : best));
  if (active.length > 1) {
    const before = startedAt === null ? [] : active.filter((step) => takenAt(step) <= startedAt);
    return latest(before.length > 0 ? before : active, takenAt);
  }
  const worked = steps.filter((step) => (step.status === "review" || step.status === "done") && step.startedAt !== undefined);
  if (worked.length > 0) return latest(worked, (step) => Math.max(step.reviewAt ?? 0, step.doneAt ?? 0, takenAt(step)));
  const unfinished = (step: PlanStep) => step.status !== "done" && step.status !== "skipped";
  const stage = plan.stages.find((item) => item.steps.some(unfinished));
  return stage?.steps.find(unfinished) ?? steps.at(-1) ?? null;
}

/**
 * Every item under one or more tickets, in this order: the ticket whose
 * `agent` names it (by description or id, any state; open tickets first);
 * else where it was recorded before; else the old rules of linkAgents (ticket
 * code, one free ticket for one agent); else `autoTicket`. `unplaced` is empty
 * unless the plan has no tickets.
 */
export function placeItems<T extends LiveItem>(plan: Pick<Plan, "stages">, items: readonly T[]): { byTicket: Map<PlanStep, T[]>; unplaced: T[] } {
  const steps = allSteps(plan);
  const byTicket = new Map<PlanStep, T[]>();
  const add = (step: PlanStep, item: T) => byTicket.set(step, [...(byTicket.get(step) ?? []), item]);
  const rest: T[] = [];
  for (const item of items) {
    const keys = [key(item.title), key(stripCodes(item.title)), key(item.id)];
    const named = steps.filter((step) => step.agent !== undefined && keys.includes(key(step.agent)));
    const open = named.filter((step) => step.status === "active" || step.status === "review");
    const recorded = steps.filter((step) => step.helpers?.some((record) => sameHelper(record, item)) === true);
    const targets = named.length > 0 ? (open.length > 0 ? open : named) : recorded;
    if (targets.length === 0) rest.push(item);
    for (const step of targets) add(step, item);
  }
  const { byTicket: linked, unlinked } = linkAgents(plan, rest);
  for (const [step, list] of linked) for (const item of list) add(step, item);
  const unplaced: T[] = [];
  for (const item of unlinked) {
    const step = autoTicket(plan, item.startedAt);
    if (step === null) unplaced.push(item);
    else add(step, item);
  }
  return { byTicket, unplaced };
}

/**
 * The items that belong to the plan: running ones, ones started since the
 * plan began, and ones already recorded on a ticket. Older finished work and
 * idle subagent threads from before the plan stay out of it.
 */
export function planItems<T extends LiveItem>(plan: Pick<Plan, "stages" | "startedAt">, items: readonly T[]): T[] {
  const records = allSteps(plan).flatMap((step) => step.helpers ?? []);
  return items.filter((item) =>
    item.status === "active" || (item.startedAt !== null && item.startedAt >= plan.startedAt) || records.some((record) => sameHelper(record, item)));
}

const cut = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

function toRecord(item: LiveItem, before: Helper | undefined): Helper {
  const record: Helper = {
    kind: item.href ? "thread" : item.kind,
    id: before?.id ?? item.id,
    title: cut(item.title, LIMITS.title),
    status: item.status,
  };
  const alias = before?.alias ?? (item.rowId && item.rowId !== record.id ? item.rowId : before !== undefined && item.id !== before.id ? item.id : undefined);
  if (alias) record.alias = alias;
  // A name guessed by order among the running agents may change; the first one seen stays.
  const name = item.name && (item.nameFromHistory !== false || before?.name === undefined) ? item.name : before?.name;
  if (name) record.name = cut(name, 40);
  const startedAt = item.startedAt ?? before?.startedAt;
  if (startedAt !== undefined) record.startedAt = startedAt;
  if (item.status !== "active") {
    const endedAt = item.completedAt ?? before?.endedAt;
    if (endedAt !== undefined) record.endedAt = endedAt;
  }
  if (item.waiting) record.waiting = true;
  const model = item.model ?? before?.model;
  if (model) record.model = cut(model, 40);
  const href = item.href ?? before?.href;
  if (href) record.href = cut(href, 200);
  return record;
}

/** Keeps the newest records; finished ones go first when there are too many. */
function trim(list: Helper[]): Helper[] {
  const out = [...list];
  while (out.length > LIMITS.helpers) {
    const index = out.findIndex((record) => record.status !== "active");
    out.splice(index < 0 ? 0 : index, 1);
  }
  return out;
}

/**
 * The plan with every item recorded under the tickets it is placed on, and
 * moved off the tickets it no longer is. A running record whose item is gone
 * from a list that was read (`read.timeline` for agents and commands,
 * `read.threads` for subagent threads) is closed as done at `now`. Returns null
 * when nothing changed, so the caller writes nothing.
 */
export function recordHelpers(plan: Plan, items: readonly LiveItem[], now: number, read: { timeline: boolean; threads: boolean }): Plan | null {
  const { byTicket } = placeItems(plan, items);
  let changed = false;
  const stages = plan.stages.map((stage) => ({
    ...stage,
    steps: stage.steps.map((step) => {
      const here = byTicket.get(step) ?? [];
      const before = step.helpers ?? [];
      const next: Helper[] = [];
      for (const record of before) {
        const live = items.find((item) => sameHelper(record, item));
        if (live !== undefined) {
          if (here.includes(live)) next.push(toRecord(live, record));
          continue;
        }
        const seen = record.kind === "thread" ? read.threads : read.timeline;
        next.push(seen && record.status === "active" ? { ...record, status: "done", endedAt: now, waiting: undefined } : record);
      }
      for (const item of here) if (!before.some((record) => sameHelper(record, item))) next.push(toRecord(item, undefined));
      const kept = trim(next.map((record) => JSON.parse(JSON.stringify(record)) as Helper));
      if (JSON.stringify(kept) === JSON.stringify(before)) return step;
      changed = true;
      const copy: PlanStep = { ...step };
      if (kept.length === 0) delete copy.helpers;
      else copy.helpers = kept;
      return copy;
    }),
  }));
  return changed ? { ...plan, stages } : null;
}

/**
 * What the card shows under a ticket: its records, each replaced by the live
 * item when that one is still in the list, then live items placed here that
 * have no record yet. `fromRecord` turns a record into the card's item shape.
 */
export function ticketHelpers<T extends LiveItem>(step: PlanStep, live: readonly T[], fromRecord: (record: Helper) => T): T[] {
  const out: T[] = [];
  for (const record of step.helpers ?? []) {
    const item = live.find((entry) => sameHelper(record, entry));
    out.push(item ?? fromRecord(record));
  }
  for (const item of live) if (!out.includes(item)) out.push(item);
  return out;
}

const THREAD_BUSY = new Set(["active", "pending", "provisioning", "starting", "stopping", "waiting-for-host"]);

/** A row of `threads.list({parentThreadId})`, read loosely. */
export interface ThreadRow {
  id: string;
  projectId: string;
  title: string | null;
  titleFallback: string | null;
  status: string;
  runtime?: { displayStatus?: string } | null;
  hasPendingInteraction?: boolean;
  originKind?: string | null;
  visibility?: string;
  archivedAt?: number | null;
  createdAt: number;
  updatedAt: number;
  statusChangedAt?: number;
}

/**
 * A subagent thread (started with `bb thread spawn --parent-self`) as an item
 * of the helper list: a subagent with the thread's address. Forks, hidden and
 * archived threads are not helpers: null.
 */
export function threadItem(row: ThreadRow): LiveItem & { native: false; href: string } | null {
  if ((row.originKind ?? null) !== null || row.visibility === "hidden" || (row.archivedAt ?? null) !== null) return null;
  const state = row.runtime?.displayStatus ?? row.status;
  const waiting = row.hasPendingInteraction === true;
  const status: Helper["status"] = waiting || THREAD_BUSY.has(state) ? "active" : state === "error" ? "error" : "done";
  return {
    id: row.id,
    kind: "agent",
    native: false,
    status,
    title: row.title ?? row.titleFallback ?? row.id,
    command: null,
    running: [],
    startedAt: row.createdAt,
    completedAt: status === "active" ? null : (row.statusChangedAt ?? row.updatedAt),
    href: `/projects/${encodeURIComponent(row.projectId)}/threads/${encodeURIComponent(row.id)}`,
    ...(waiting ? { waiting: true } : {}),
  };
}
