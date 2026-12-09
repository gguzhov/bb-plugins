// bb-plugin-task-queue — frontend.
//
// The lead agent's work plan in one card above the composer (the plugin is
// shown as "Working Thread"): closed, one line with the plan, the ticket in
// work, its count, acceptance and time; open, the figures, one tick per
// ticket, the epics ("Очередь N") and their tickets with who does each one
// and its state. Background agents and commands sit inside the card: under the
// ticket they work on, as a «Неон · 12 мин» pill; work tied to no ticket is
// listed at the bottom under "Other background work" and named in the plan
// state's hint. The plugin reads that work itself (activity-source.ts).
// Every word comes from i18n.ts, in the language the `language` setting picks.
import "./app.css";
import React, { createContext, useContext, useEffect, useRef, useState } from "react";
import { definePluginApp, experimental_useSidebarThreads, useComposer, useRealtime, useRpc, useSettings, type PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import type { ActivityDto, PlanDto, rpcContract } from "./server";
import { PLAN_CHANNEL, planShown, progress, type Helper, type StepStatus } from "./plan.ts";
import { placeItems, planItems, ticketHelpers } from "./helpers.ts";
import { percent, planMetrics, type Metrics } from "./metrics.ts";
import { Icon } from "@/components/ui/icon";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { ownerLabel, queueName, ticketView } from "./format.ts";
import { stripCodes } from "./agent-names.ts";
import { DECK_UI, rescanDeck, useDeckOptOut, usePillsMode } from "./deck-opt-out.ts";
import { activeChildren, childNeedsAnswer, coversBackground, coversChildren, nativeCardKind, needsOwnerAnswer, stackItems } from "./deck-aside.ts";
import { epicHint, headerCurrent, nowDoing, planHints, unlinkedLine, spendLine, ticketHint } from "./hint.ts";
import { agentDisplayName, duration, resolveLang, t, type Lang } from "./i18n.ts";

/** The card's language: the setting, or with `auto` the page's then the browser's language. */
const LangContext = createContext<Lang>("en");
function useResolvedLang(): Lang {
  const setting = useSettings().values?.language;
  const page = typeof document === "undefined" ? null : document.documentElement.lang;
  const browser = typeof navigator === "undefined" ? [] : [...(navigator.languages ?? []), navigator.language];
  return resolveLang(setting, [page, ...browser]);
}
const useLang = () => useContext(LangContext);

const OPEN_KEY = "task-queue:open";
/** The plan comes by realtime signal; this reread only covers a missed one. */
const PLAN_POLL_MS = 15_000;

function readOpen(): boolean {
  try {
    const value = window.localStorage.getItem(OPEN_KEY);
    // Older versions kept the same choice under this key.
    return value === null ? window.localStorage.getItem("background-peek:open") === "1" : value === "1";
  } catch {
    return false;
  }
}
function writeOpen(open: boolean): void {
  try {
    window.localStorage.setItem(OPEN_KEY, open ? "1" : "0");
  } catch {
    // Private mode: the choice lasts for this page only.
  }
}

interface ShownPlan {
  threadId: string;
  plan: PlanDto;
  /** Browser time when a finished plan leaves the card; null while it is open. */
  hideAt: number | null;
}

/**
 * The thread's plan as the server picks it: the latest one still open, or
 * finished less than 30 s ago. Refetched on the server's realtime signal for
 * this thread, and every 15 s in case a signal was missed.
 */
function usePlan(threadId: string | null): ShownPlan | null {
  const rpc = useRpc<typeof rpcContract>();
  const [shown, setShown] = useState<ShownPlan | null>(null);
  const [signal, setSignal] = useState(0);
  const current = useRef(threadId);
  current.current = threadId;

  useRealtime(PLAN_CHANNEL, (payload) => {
    const id = typeof payload === "object" && payload !== null ? (payload as { threadId?: unknown }).threadId : null;
    if (id !== null && id === current.current) setSignal((value) => value + 1);
  });

  useEffect(() => {
    if (threadId === null) return;
    let cancelled = false;
    let inFlight = false;
    const load = () => {
      if (inFlight) return;
      inFlight = true;
      rpc
        .call("plan", { threadId })
        .then(
          (result) => {
            if (cancelled) return;
            setShown((previous) => {
              if (result.plan === null) return null;
              // An unchanged plan keeps the old object: the card does not redraw on every reread.
              if (
                previous !== null &&
                previous.threadId === threadId &&
                previous.hideAt === null &&
                result.hideInMs === null &&
                JSON.stringify(previous.plan) === JSON.stringify(result.plan)
              ) {
                return previous;
              }
              return { threadId, plan: result.plan, hideAt: result.hideInMs === null ? null : Date.now() + result.hideInMs };
            });
          },
          () => {
            // Keep what the card shows; the next signal or poll tries again.
          },
        )
        .finally(() => {
          inFlight = false;
        });
    };
    load();
    const timer = window.setInterval(() => {
      if (!document.hidden) load();
    }, PLAN_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [rpc, threadId, signal]);

  // Another thread's plan never shows while this thread's first read is on its way.
  return shown !== null && shown.threadId === threadId ? shown : null;
}

/**
 * The card does not tick: times on screen are LiveTime nodes that rewrite their
 * own text. The card redraws only when its data changes, and once when a
 * finished plan's hide time comes.
 */
function useHideTimer(hideAt: number | null): void {
  const [, bump] = useState(0);
  useEffect(() => {
    if (hideAt === null) return;
    const timer = window.setTimeout(() => bump((value) => value + 1), Math.max(0, hideAt - Date.now()) + 50);
    return () => window.clearTimeout(timer);
  }, [hideAt]);
}

/** A time span that updates itself every 15 s by rewriting one text node; nothing else redraws. */
function LiveTime({ since, until = null }: { since: number; until?: number | null }) {
  const lang = useLang();
  const format = (ms: number) => duration(ms, lang);
  const ref = useRef<HTMLSpanElement | null>(null);
  const text = () => format((until ?? Date.now()) - since);
  useEffect(() => {
    if (until !== null) return;
    const timer = window.setInterval(() => {
      if (document.hidden || ref.current === null) return;
      const next = text();
      if (ref.current.textContent !== next) ref.current.textContent = next;
    }, 15_000);
    return () => window.clearInterval(timer);
  });
  return <span ref={ref} className="tqueue-live">{text()}</span>;
}

/**
 * Phones: when the prompt box takes focus and the on-screen keyboard comes up
 * (the visual viewport shrinks by a quarter or more), an open card folds so
 * the chat stays in view; the closed line stays. The choice is not saved.
 */
function useKeyboardFold(card: React.RefObject<HTMLElement | null>, active: boolean, fold: (open: boolean) => void): void {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!active || viewport === undefined || viewport === null) return;
    const check = () => {
      const focus = document.activeElement;
      const inComposer = focus !== null && focus.closest("[data-app-composer]") !== null && card.current?.contains(focus) !== true;
      const editing = focus !== null && focus.closest('textarea, input, [contenteditable]:not([contenteditable="false"])') !== null;
      if (inComposer && editing && viewport.height < window.innerHeight * 0.75) fold(false);
    };
    viewport.addEventListener("resize", check);
    document.addEventListener("focusin", check);
    return () => {
      viewport.removeEventListener("resize", check);
      document.removeEventListener("focusin", check);
    };
  }, [active, card, fold]);
}

/** Same list as before (by content): keep the old array so nothing redraws. */
function sameItems(a: readonly ActivityDto[], b: readonly ActivityDto[]): boolean {
  return a.length === b.length && JSON.stringify(a) === JSON.stringify(b);
}

/** A small rounded label for states and figures; passes props and ref on, so a Hint can wrap it. */
const Pill = React.forwardRef<
  HTMLSpanElement,
  React.HTMLAttributes<HTMLSpanElement> & { tone?: "ok" | "warn" | "bad" | "accent" }
>(function Pill({ className, tone, ...props }, ref) {
  return <span ref={ref} className={className === undefined ? "tqueue-pill" : `tqueue-pill ${className}`} data-tone={tone} {...props} />;
});

/**
 * A hover hint in bb's tooltip: the first line plain, the rest muted. Opens
 * on hover, on keyboard focus, and on touch by press and hold.
 */
function Hint({
  lines,
  children,
  side = "top",
}: {
  /** A function is read when the hint opens, so its times are current. */
  lines: readonly (string | null | undefined)[] | (() => readonly (string | null | undefined)[]);
  children: React.ReactElement;
  side?: "top" | "bottom";
}) {
  const [open, setOpen] = useState(false);
  const timer = useRef<number | null>(null);
  const fired = useRef(false);
  const shown = (typeof lines === "function" ? (open ? lines() : ["…"]) : lines).filter(
    (line): line is string => typeof line === "string" && line !== "",
  );
  const cancel = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => cancel, []);
  if (shown.length === 0) return children;
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger
        asChild
        onPointerDown={(event) => {
          fired.current = false;
          if (event.pointerType !== "touch") return;
          cancel();
          timer.current = window.setTimeout(() => {
            fired.current = true;
            setOpen(true);
          }, 450);
        }}
        onPointerUp={cancel}
        onPointerCancel={cancel}
        onPointerLeave={cancel}
        onContextMenu={(event) => {
          if (fired.current) event.preventDefault();
        }}
        onClickCapture={(event) => {
          // The press that opened the hint is not also a click on the row.
          if (fired.current) {
            fired.current = false;
            event.preventDefault();
            event.stopPropagation();
          }
        }}
      >
        {children}
      </TooltipTrigger>
      <TooltipContent side={side} className="tqueue-tip">
        {shown.map((line, index) => (
          <span key={index} className={index === 0 ? "tqueue-tip-line" : "tqueue-tip-line tqueue-tip-muted"}>
            {line}
          </span>
        ))}
      </TooltipContent>
    </Tooltip>
  );
}

/** Three states for the whole card: working (green), paused (grey), failed (red). Static: the colour carries the state. */
type Tone = "ok" | "paused" | "bad";
function Dot({ tone }: { tone: Tone }) {
  return <span className="tqueue-dot" data-tone={tone} aria-hidden="true" />;
}

const PLAN_TONE: Record<PlanDto["state"], "ok" | "warn" | "bad" | undefined> = {
  running: undefined,
  needs_input: "warn",
  error: "bad",
  done: "ok",
};
const PLAN_ICON = "ListTodo";
const STEP_ICON: Record<StepStatus, string> = {
  pending: "Circle",
  active: "Target",
  review: "CircleDot",
  done: "Check",
  error: "CircleX",
  skipped: "Minus",
};
type Ticket = PlanDto["stages"][number]["steps"][number];


/** Acceptance tone: green from 90%, plain from 70%, yellow below. */
function acceptTone(share: number): "ok" | "warn" | undefined {
  const value = percent(share);
  return value >= 90 ? "ok" : value >= 70 ? undefined : "warn";
}

// ── Background work, read through task-queue's `activity` RPC ─────────────

const STACK = ":is([data-app-composer], [data-promptbox-shell]) > .grid";
const CLOSED_MS = 5000;
const OPEN_MS = 2000;
const NO_ACTIVITY: ActivityDto[] = [];

/**
 * The thread's background agents and commands (this plugin's `activity` RPC).
 * Read once when entering the thread, then refresh while an agent or native
 * background task is running. Read once more when the activity ends.
 *
 * The hidden anchor is mounted even while there is no plan or activity;
 * successful reads are scoped to the current thread.
 */
function useActivity(threadId: string | null, root: React.RefObject<HTMLElement | null>, open: boolean, runningThread: boolean, childKey: string): ActivityDto[] {
  const rpc = useRpc<typeof rpcContract>();
  const [read, setRead] = useState<{ threadId: string; items: ActivityDto[] } | null>(null);
  useEffect(() => {
    if (threadId === null) return;
    let cancelled = false;
    let inFlight = false;
    let lastFetch = 0;
    let had = false;
    const hostCard = () => {
      const grid = root.current?.closest(STACK);
      return grid ? stackItems(grid).find((item) => nativeCardKind(item) === "background") : undefined;
    };
    const tick = () => {
      if (document.hidden) return;
      const busy = runningThread || childKey !== "" || !!hostCard();
      if (inFlight || (lastFetch !== 0 && !had && !busy) ||
        (had && busy && Date.now() - lastFetch < (open ? OPEN_MS : CLOSED_MS))) return;
      had = busy;
      inFlight = true;
      lastFetch = Date.now();
      rpc
        .call("activity", { threadId })
        .then(
          (result) => {
            if (cancelled || !result.available) return;
            const items = result.items;
            setRead((previous) => previous?.threadId === threadId && sameItems(previous.items, items)
              ? previous
              : { threadId, items });
          },
          () => {},
        )
        .finally(() => {
          inFlight = false;
        });
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [rpc, threadId, root, open, runningThread, childKey]);
  return read !== null && read.threadId === threadId ? read.items : NO_ACTIVITY;
}

/** What an agent or command does now, with its time and tokens. */
function AgentDetail({ item, now, named }: { item: ActivityDto; now: number; named: boolean }) {
  const lang = useLang();
  const words = t(lang);
  const spend = spendLine(item, item.completedAt ?? now, lang);
  const state = item.waiting ? words.needsAnswer : item.status === "active" ? null : words.stepWord[activityWord[item.status]];
  const meta = [state, spend].filter((part) => part !== null && part !== "").join(" · ");
  return (
    <div className="tqueue-agent" data-status={item.status}>
      {named ? (
        <p className="tqueue-agent-name" title={item.title}>
          {item.kind === "agent" && item.name ? `${itemName(item, lang)} · ` : ""}
          {stripCodes(item.title)}
        </p>
      ) : null}
      {item.update === null ? null : <p className="tqueue-agent-note">{item.update}</p>}
      {item.kind === "command" && item.command !== null ? (
        <pre className="tqueue-agent-cmd" title={item.command}>
          <span aria-hidden="true">$ </span>
          {item.command}
        </pre>
      ) : null}
      {item.running.length > 0 ? (
        <ul className="tqueue-agent-steps">
          {item.running.map((step) => (
            <li key={step.id}>
              <Icon name={step.icon ?? "Terminal"} className="size-3 shrink-0" />
              <span className="tqueue-agent-label">{step.tool === "Bash" || step.icon === "Terminal" ? words.commandLabel : (step.tool ?? step.label)}</span>
              {step.text === "" ? null : <code title={step.text}>{step.text}</code>}
            </li>
          ))}
        </ul>
      ) : item.kind === "agent" && item.status === "active" && item.update === null ? (
        <p className="tqueue-agent-note">{words.thinkingLine}</p>
      ) : null}
      {item.output.length > 0 ? <pre className="tqueue-agent-out">{item.output.join("\n")}</pre> : null}
      {meta === "" ? null : <p className="tqueue-agent-meta">{meta}</p>}
      {item.href ? (
        <a className="tqueue-agent-link" href={item.href}>
          <Icon name="MessageSquare" className="size-3 shrink-0" />
          {words.openThread}
        </a>
      ) : null}
    </div>
  );
}

/** The figures under the plan row: time left and acceptance; nothing without data. */
function MetricsRow({ plan, metrics, now }: { plan: PlanDto; metrics: Metrics; now: number }) {
  const lang = useLang();
  const hints = planHints(plan, now, lang);
  const eta = metrics.etaMs !== null && metrics.etaMs > 0 ? metrics.etaMs : null;
  if (eta === null && metrics.acceptance === null) return null;
  return (
    <div className="tqueue-metrics">
      {eta === null ? null : (
        <Hint lines={[hints.eta(eta)]}>
          <Pill className="tqueue-metric" tabIndex={0}>
            ~{duration(eta, lang)}
          </Pill>
        </Hint>
      )}
      {metrics.acceptance === null ? null : (
        <Hint lines={[hints.acceptance]}>
          <Pill className="tqueue-metric" tone={acceptTone(metrics.acceptance)} tabIndex={0}>
            {t(lang).acceptancePill(percent(metrics.acceptance))}
          </Pill>
        </Hint>
      )}
    </div>
  );
}

/** Closed row: a thin track. */
function PlanBar({ plan }: { plan: PlanDto }) {
  const { done, total } = progress(plan);
  if (total <= 1) return null;
  const share = Math.round((done / total) * 100);
  return (
    <span className="tqueue-bar tqueue-opt-bar" data-state={plan.state} aria-hidden="true">
      <span className="tqueue-bar-fill" style={{ width: `${share}%` }} />
    </span>
  );
}

/** Opened plan: one tick per ticket, as wide as its size; a solid track past 40 tickets; none for one ticket. */
function Ticks({ plan, metrics }: { plan: PlanDto; metrics: Metrics }) {
  const TICKS_HINT = t(useLang()).ticksHint;
  const steps = plan.stages.flatMap((stage) => stage.steps);
  if (steps.length <= 1) return null;
  const track =
    steps.length > 40 ? (
      <span className="tqueue-ticks" data-solid="" tabIndex={0} role="img" aria-label={TICKS_HINT}>
        <span className="tqueue-ticks-fill" style={{ width: `${(metrics.progress ?? 0) * 100}%` }} />
      </span>
    ) : (
      <span className="tqueue-ticks" tabIndex={0} role="img" aria-label={TICKS_HINT}>
        {steps.map((step, index) => (
          <span key={index} className="tqueue-tick" data-status={step.status} style={{ flexGrow: step.points ?? ticketView(step).points ?? 1 }} />
        ))}
      </span>
    );
  return <Hint lines={[TICKS_HINT]}>{track}</Hint>;
}

/** "claude-opus-5-5" -> "Opus 5.5"; other ids stay as they are. */
function modelName(model: string | null | undefined): string | null {
  if (model === null || model === undefined || model === "") return null;
  const match = /(opus|sonnet|haiku|fable)[-_ ]?(\d+)(?:[-_.](\d+))?/i.exec(model);
  // Already a label ("Opus 5.5", "как у ведущего (…)") or a bare alias ("opus").
  if (match === null) return /^(opus|sonnet|haiku|fable)$/i.test(model) ? model[0]!.toUpperCase() + model.slice(1).toLowerCase() : model;
  return `${match[1]![0]!.toUpperCase()}${match[1]!.slice(1).toLowerCase()} ${match[2]}${match[3] === undefined ? "" : `.${match[3]}`}`;
}

/** The name the card prints for an agent («Неон» / "Neon"), else its description without codes. */
function itemName(item: ActivityDto, lang: Lang): string {
  return item.kind === "agent" && item.name != null ? agentDisplayName(item.name, lang) : stripCodes(item.title);
}

const activityWord = { active: "running", done: "done", error: "failed", skipped: "cancelled" } as const;

/** A helper recorded on the ticket, drawn like a live one once it left the thread's lists. */
function fromRecord(record: Helper): ActivityDto {
  return {
    id: record.id,
    ...(record.alias === undefined ? {} : { rowId: record.alias }),
    kind: record.kind === "thread" ? "agent" : record.kind,
    status: record.status,
    native: false,
    label: "Subagent",
    title: record.title,
    icon: null,
    startedAt: record.startedAt ?? null,
    completedAt: record.endedAt ?? null,
    update: null,
    tokens: null,
    toolUses: null,
    command: null,
    output: [],
    running: [],
    name: record.name ?? null,
    model: record.model ?? null,
    ...(record.href === undefined ? {} : { href: record.href }),
    ...(record.waiting ? { waiting: true } : {}),
  };
}

/** «Неон — субагент, модель Opus 5.5. Работает 12 мин. Сейчас: думает» / "Neon: subagent, Opus 5.5. Running for 12 min. Now: thinking". */
function agentLine(item: ActivityDto, since: number, lang: Lang): string {
  return t(lang).agentLine(
    itemName(item, lang),
    item.kind === "agent" ? "agent" : "command",
    modelName(item.model),
    duration((item.completedAt ?? Date.now()) - since, lang),
    item.update ?? (item.status === "active" ? nowDoing(item, lang) : t(lang).stepWord[activityWord[item.status]]),
    item.kind === "agent" && item.nameFromHistory === false,
  );
}

const FUTURE_SHOWN = 3;
const FUTURE_FOLD = 4;

function TicketRow({
  step,
  waiting,
  withBadges,
  agents,
  now,
}: {
  step: Ticket;
  waiting: boolean;
  withBadges: boolean;
  agents: readonly ActivityDto[];
  now: number;
}) {
  const [open, setOpen] = useState(false);
  const lang = useLang();
  const words = t(lang);
  const view = ticketView(step);
  const isWaiting = step.status === "active" && waiting;
  const accepted = step.status === "done" && step.accepted !== undefined && step.criteria !== undefined;
  const owner = view.owner === undefined ? null : ownerLabel(view.owner);
  // The left pill says who does the ticket (the model), in full; codes are never shown.
  const badge = owner;
  // Everyone who worked on the ticket opens under it, in any state; the pill names those running now.
  const expandable = agents.length > 0;
  const running = agents.filter((item) => item.status === "active");
  const working = running.filter((item) => item.kind === "agent");
  const commands = running.filter((item) => item.kind !== "agent");
  // Time on this ticket: since the later of the ticket's start and the agent's start.
  const since =
    step.status !== "active" || isWaiting
      ? null
      : Math.max(step.startedAt ?? 0, ...working.map((item) => item.startedAt ?? 0)) || null;
  const names = [
    ...working.map((item) => itemName(item, lang)),
    ...(commands.length === 0 ? [] : [words.commandsCount(commands.length)]),
  ].join(", ");
  const hintLines = () => {
    const hint = ticketHint(step, { now: Date.now(), waiting, agent: null, lang });
    const who = agents.map((item) =>
      agentLine(item, since === null || item.status !== "active" ? (item.startedAt ?? Date.now()) : Math.max(since, item.startedAt ?? since), lang));
    return [hint.title, hint.state, ...who];
  };

  // At most two pills on the right: the agent and its time, then the state word;
  // without an agent pill, the state word, then acceptance or reworks.
  const pills: React.ReactNode[] = [];
  if (since !== null) {
    pills.push(
      <Pill key="who" className="tqueue-agent-pill">
        {names === "" ? null : <span className="tqueue-agent-names">{names}</span>}
        <span className={names === "" ? "tqueue-agent-time tqueue-agent-alone" : "tqueue-agent-time"}>
          {names === "" ? null : "\u00a0· "}
          <LiveTime since={since} />
        </span>
      </Pill>,
    );
  }
  const reworking = step.status === "active" && step.rework !== undefined && step.rework > 0;
  const word = words.stepWord;
  if (step.status === "pending") pills.push(<Pill key="s">{word.queued}</Pill>);
  else if (step.status === "active")
    pills.push(
      <Pill key="s" tone={isWaiting || reworking ? "warn" : "accent"}>
        {isWaiting ? word.waiting : reworking ? word.rework : word.running}
      </Pill>,
    );
  else if (step.status === "review") pills.push(<Pill key="s" tone="warn">{word.review}</Pill>);
  else if (step.status === "error") pills.push(<Pill key="s" tone="bad">{word.failed}</Pill>);
  else if (step.status === "skipped") pills.push(<Pill key="s">{word.cancelled}</Pill>);
  else if (step.status === "done") pills.push(<Pill key="s" tone="ok">{word.done}</Pill>);
  if (accepted && step.accepted !== step.criteria) {
    const share = step.criteria! > 0 ? step.accepted! / step.criteria! : 1;
    pills.push(
      <Pill key="a" tone={acceptTone(share)}>
        {step.accepted}/{step.criteria}
      </Pill>,
    );
  }
  if (step.rework !== undefined && step.rework > 0) pills.push(<Pill key="r">↺{step.rework}</Pill>);

  const toggle = () => setOpen((value) => !value);
  return (
    <>
      <Hint lines={hintLines}>
        <li
          className="tqueue-ticket"
          data-status={step.status}
          data-current={step.status === "active" || step.status === "review" ? "" : undefined}
          data-agent={since !== null && names !== "" ? "" : undefined}
          data-expandable={expandable ? "" : undefined}
          data-open={expandable && open ? "" : undefined}
          tabIndex={0}
          aria-expanded={expandable ? open : undefined}
          onClick={expandable ? toggle : undefined}
          onKeyDown={
            expandable
              ? (event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    toggle();
                  }
                }
              : undefined
          }
        >
          <Icon name={isWaiting ? "CircleQuestion" : STEP_ICON[step.status]} fallback="Circle" className="tqueue-ticket-icon size-3 shrink-0" />
          {withBadges ? (
            <span className="tqueue-who" data-owner={owner === null ? undefined : ""} data-empty={badge === null ? "" : undefined}>
              {badge === null ? null : (
                <>
                  <span className="tqueue-who-full">{badge}</span>
                  <span className="tqueue-who-short" aria-hidden="true">
                    {badge.startsWith("Lead") ? "Lead" : badge.split(" ")[0]}
                  </span>
                </>
              )}
            </span>
          ) : null}
          <span className="tqueue-ticket-title">{view.name}</span>
          <span className="tqueue-ticket-pills">
            {pills.slice(0, 2)}
            {agents.length > 1 ? (
              <Pill className="tqueue-helpers-count" aria-label={words.helpersCount(agents.length)} title={words.helpersCount(agents.length)}>
                <Icon name="Bot" className="size-3 shrink-0" />
                {agents.length}
              </Pill>
            ) : null}
            {expandable ? <Icon name="ChevronDown" className="tqueue-ticket-chevron size-3 shrink-0" /> : null}
          </span>
        </li>
      </Hint>
      {expandable && open ? (
        <li className="tqueue-ticket-detail">
          {agents.map((item) => (
            <AgentDetail key={item.id} item={item} now={now} named={agents.length > 1} />
          ))}
        </li>
      ) : null}
    </>
  );
}

function StageBlock({
  stage,
  plan,
  single,
  withBadges,
  open,
  onToggle,
  agentsOf,
  now,
}: {
  stage: PlanDto["stages"][number];
  plan: PlanDto;
  /** The plan's only epic: its counts are the plan row's, so they are not repeated. */
  single: boolean;
  withBadges: boolean;
  open: boolean;
  onToggle: () => void;
  agentsOf: (step: Ticket) => readonly ActivityDto[];
  now: number;
}) {
  const [more, setMore] = useState(false);
  const lang = useLang();
  const finished = stage.steps.filter((step) => step.status === "done" || step.status === "skipped").length;
  const complete = finished === stage.steps.length;
  const futures = stage.steps.filter((step) => step.status === "pending");
  const fold = !more && futures.length > FUTURE_FOLD;
  let futureSeen = 0;
  const visible = stage.steps.filter((step) => {
    if (!fold || step.status !== "pending") return true;
    futureSeen += 1;
    return futureSeen <= FUTURE_SHOWN;
  });
  const hidden = stage.steps.length - visible.length;
  const waiting = plan.state === "needs_input";
  const name = queueName(stage.name);
  const list = (
    <ul className="tqueue-tickets" data-badges={withBadges ? "" : undefined}>
      {visible.map((step, index) => (
        <TicketRow key={index} step={step} waiting={waiting} withBadges={withBadges} agents={agentsOf(step)} now={now} />
      ))}
      {hidden > 0 ? (
        <li className="tqueue-more">
          <button type="button" className="tqueue-more-button" onClick={() => setMore(true)}>
            {t(lang).moreQueued(hidden)}
          </button>
        </li>
      ) : null}
    </ul>
  );
  if (stage.name === "") return <li className="tqueue-group">{list}</li>;
  return (
    <li className="tqueue-group" data-complete={complete ? "" : undefined}>
      <Hint lines={[name, epicHint(stage, lang)]}>
        <button type="button" className="tqueue-group-head" aria-expanded={open} onClick={onToggle}>
          <Icon name="ChevronRight" className="tqueue-group-chevron size-3 shrink-0" />
          <span className="tqueue-group-name">{name}</span>
          {single ? null : complete ? (
            <Pill tone="ok">
              ✓ {finished} / {stage.steps.length}
            </Pill>
          ) : (
            <Pill>
              {finished} / {stage.steps.length}
            </Pill>
          )}
        </button>
      </Hint>
      {open ? list : null}
    </li>
  );
}

/** The opened plan: its row, the figures, the ticks and the epics with their tickets. */
function PlanBlock({ plan, now, items }: { plan: PlanDto; now: number; items: readonly ActivityDto[] }) {
  const lang = useLang();
  const { done, total, current } = progress(plan);
  const metrics = planMetrics(plan, now);
  const hints = planHints(plan, now, lang);
  const root = useRef<HTMLDivElement | null>(null);
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const withBadges = plan.stages.some((stage) =>
    stage.steps.some((step) => {
      const view = ticketView(step);
      return view.owner !== undefined;
    }),
  );
  const currentKey = current === null ? "" : `${plan.id}:${current.title}:${current.status}`;
  const single = plan.stages.length === 1;
  const title = queueName(plan.title);
  // Every helper stands under a ticket: recorded, tied by `agent`, or placed by the plan's rules.
  const { byTicket, unplaced } = placeItems(plan, planItems(plan, items));
  const none: ActivityDto[] = [];

  // Bring the current ticket into view when it changes; scrolling by hand is left alone otherwise.
  useEffect(() => {
    const row = root.current?.querySelector<HTMLElement>("[data-current]") ?? null;
    const box = root.current?.closest<HTMLElement>(".tqueue-body") ?? null;
    if (row === null || box === null || box.scrollHeight <= box.clientHeight) return;
    const rowBox = row.getBoundingClientRect();
    const boxBox = box.getBoundingClientRect();
    if (rowBox.top < boxBox.top) box.scrollTop += rowBox.top - boxBox.top - 12;
    else if (rowBox.bottom > boxBox.bottom) box.scrollTop += rowBox.bottom - boxBox.bottom + 28;
  }, [currentKey]);

  return (
    <div ref={root} className="tqueue-plan">
      <div className="tqueue-plan-head">
        <Icon name={PLAN_ICON} fallback="Circle" className="size-3.5 shrink-0" />
        <span className="tqueue-row-title" title={title}>
          {title}
        </span>
        <Hint lines={[hints.state, unlinkedLine(unplaced, lang)]}>
          <Pill tone={PLAN_TONE[plan.state]} tabIndex={0}>
            {t(lang).planWord[plan.state]}
          </Pill>
        </Hint>
        <Hint lines={[hints.count]}>
          <Pill tabIndex={0}>
            {done} / {total}
          </Pill>
        </Hint>
        <Hint lines={[hints.time]}>
          <Pill className="tqueue-opt-time" tabIndex={0}>
            <LiveTime since={plan.startedAt} until={plan.state === "done" ? plan.finishedAt : null} />
          </Pill>
        </Hint>
      </div>
      <MetricsRow plan={plan} metrics={metrics} now={now} />
      <Ticks plan={plan} metrics={metrics} />
      {plan.note === null ? null : (
        <p className="tqueue-plan-note" data-state={plan.state}>
          {plan.note}
        </p>
      )}
      <ol className="tqueue-stages">
        {plan.stages.map((stage, index) => {
          const finished = stage.steps.every((step) => step.status === "done" || step.status === "skipped");
          const holdsCurrent = current !== null && stage.steps.includes(current);
          const defaultOpen = holdsCurrent || !finished;
          const key = `${plan.id}:${index}`;
          return (
            <StageBlock
              key={index}
              stage={stage}
              plan={plan}
              single={single}
              withBadges={withBadges}
              open={toggled[key] ?? defaultOpen}
              onToggle={() => setToggled((value) => ({ ...value, [key]: !(value[key] ?? defaultOpen) }))}
              agentsOf={(step) => ticketHelpers(step, byTicket.get(step) ?? none, fromRecord)}
              now={now}
            />
          );
        })}
      </ol>
      {/* Only a plan without tickets leaves anything unplaced. */}
      <OtherWork items={unplaced} now={now} />
    </div>
  );
}

/** Background work tied to no ticket: one short row each at the bottom of the open card, opened for details. */
function OtherWork({ items, now, standalone = false }: { items: readonly ActivityDto[]; now: number; standalone?: boolean }) {
  const lang = useLang();
  if (items.length === 0) return null;
  const heading = standalone ? t(lang).backgroundWork : t(lang).otherWork;
  return (
    <section className="tqueue-other" aria-label={heading}>
      <p className="tqueue-other-head">
        {heading} · {items.length}
      </p>
      <ul className="tqueue-tickets">
        {items.map((item) => (
          <OtherRow key={item.id} item={item} now={now} />
        ))}
      </ul>
    </section>
  );
}

function OtherRow({ item, now }: { item: ActivityDto; now: number }) {
  const lang = useLang();
  const [open, setOpen] = useState(false);
  const toggle = () => setOpen((value) => !value);
  const words = t(lang);
  const icon = item.status === "done" ? "Check" : item.status === "error" ? "AlertCircle" :
    item.kind === "agent" ? "Bot" : "Terminal";
  return (
    <>
      <Hint lines={() => [agentLine(item, item.startedAt ?? Date.now(), lang)]}>
        <li
          className="tqueue-ticket"
          data-status={item.status}
          data-expandable=""
          data-open={open ? "" : undefined}
          tabIndex={0}
          aria-expanded={open}
          onClick={toggle}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              toggle();
            }
          }}
        >
          <Icon name={icon} fallback="Circle" className="tqueue-ticket-icon size-3 shrink-0" />
          <span className="tqueue-ticket-title">
            {stripCodes(item.title)}
            {item.update === null || open ? null : <span className="tqueue-activity-preview" title={item.update}>{item.update}</span>}
          </span>
          <span className="tqueue-ticket-pills">
            <Pill className="tqueue-agent-pill" tone={item.waiting ? "warn" : item.status === "done" ? "ok" : item.status === "error" ? "bad" : undefined}>
              <span className="tqueue-agent-names">{item.name ? `${itemName(item, lang)} · ` : ""}{item.waiting ? words.needsAnswer : words.stepWord[activityWord[item.status]]}</span>
              {item.startedAt === null || (item.status !== "active" && item.completedAt === null) ? null : (
                <span className="tqueue-agent-time">
                  {"\u00a0· "}
                  <LiveTime since={item.startedAt} until={item.completedAt} />
                </span>
              )}
            </Pill>
            <Icon name="ChevronDown" className="tqueue-ticket-chevron size-3 shrink-0" />
          </span>
        </li>
      </Hint>
      {open ? (
        <li className="tqueue-ticket-detail">
          <AgentDetail item={item} now={now} named={false} />
        </li>
      ) : null}
    </>
  );
}

/** Fades the body's bottom edge while there is more to scroll to. */
function useScrollFade(): [React.RefObject<HTMLDivElement | null>, boolean] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [more, setMore] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (el === null) return;
    const update = () => setMore(el.scrollHeight - el.scrollTop - el.clientHeight > 4);
    update();
    el.addEventListener("scroll", update, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(el);
    for (const child of Array.from(el.children)) observer?.observe(child);
    return () => {
      el.removeEventListener("scroll", update);
      observer?.disconnect();
    };
  });
  return [ref, more];
}

const ASIDE_ATTR = "data-tqueue-aside";
const KEEP_ATTR = "data-tqueue-native-visible";

/** Keep one visible place to inspect BB's background work. */
function useDeckAside(
  root: React.RefObject<HTMLElement | null>,
  threadId: string | null,
  hasPlan: boolean,
  items: readonly ActivityDto[],
  children: readonly PluginSidebarThread[],
): void {
  useEffect(() => {
    if (threadId === null) return;
    const grid = root.current?.closest(STACK);
    if (!grid) return;
    const nativeWork = items.filter((work) => work.native);
    const marked = new Map<Element, { attr: string; ownsDeck: boolean }>();
    const clear = (item: Element, mark: { attr: string; ownsDeck: boolean }) => {
      item.removeAttribute(mark.attr);
      if (mark.ownsDeck) item.removeAttribute(DECK_UI);
    };
    const tick = () => {
      const want = new Map<Element, string>();
      for (const item of stackItems(grid)) {
        if (item.matches("[data-tqueue-card],[data-tqueue-anchor]") || item.querySelector("[data-tqueue-card],[data-tqueue-anchor]")) continue;
        const kind = nativeCardKind(item);
        if (kind === "children") {
          if (childNeedsAnswer(item, children)) want.set(item, KEEP_ATTR);
          else if (coversChildren(item, children)) want.set(item, ASIDE_ATTR);
        } else if (kind === "background") {
          want.set(item, !needsOwnerAnswer(item) && coversBackground(item, nativeWork) ? ASIDE_ATTR : KEEP_ATTR);
        } else if (hasPlan && !needsOwnerAnswer(item) && (!item.hasAttribute(DECK_UI) || marked.has(item))) {
          want.set(item, ASIDE_ATTR);
        }
      }
      let changed = false;
      for (const [item, mark] of marked) {
        if (want.get(item) === mark.attr) continue;
        clear(item, mark);
        marked.delete(item);
        changed = true;
      }
      for (const [item, attr] of want) {
        if (marked.has(item)) continue;
        const ownsDeck = !item.hasAttribute(DECK_UI);
        if (ownsDeck) item.setAttribute(DECK_UI, "");
        item.setAttribute(attr, "");
        marked.set(item, { attr, ownsDeck });
        changed = true;
      }
      if (changed) rescanDeck();
    };
    tick();
    const observer = new MutationObserver(tick);
    observer.observe(grid, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["aria-label", "title", "data-child-question-row"] });
    return () => {
      observer.disconnect();
      for (const [item, mark] of marked) clear(item, mark);
      if (marked.size > 0) rescanDeck();
    };
  }, [root, threadId, hasPlan, items, children]);
}

function TaskQueueBanner() {
  const composer = useComposer();
  const lang = useResolvedLang();
  const words = t(lang);
  const scope = composer?.scope;
  const threadId = scope !== undefined && scope.kind === "thread" ? scope.threadId : null;
  const [open, setOpen] = useState(readOpen);
  const shownPlan = usePlan(threadId);
  // No ticking clock: a finished plan's hide time redraws the card once.
  useHideTimer(shownPlan?.hideAt ?? null);
  const now = Date.now();
  const [body, fade] = useScrollFade();
  const card = useRef<HTMLElement | null>(null);
  const anchor = useRef<HTMLSpanElement | null>(null);
  const sidebar = experimental_useSidebarThreads();
  const children = React.useMemo(
    () => sidebar.status === "ready" ? activeChildren(sidebar.threads, threadId) : [],
    [sidebar.status, sidebar.threads, threadId],
  );
  const plan = planShown(shownPlan, now) ? shownPlan!.plan : null;
  // A running or waiting subagent thread keeps the list fresh like a running turn.
  const childKey = children.map((child) => `${child.id}:${child.runtimeStatus}:${child.hasPendingInteraction}`).join(",");
  const read = useActivity(threadId, anchor, open, composer?.isRunning === true, childKey);
  // Without a plan, subagent threads show while they run or wait, as bb's own card did.
  const items = React.useMemo(() => (plan === null ? read.filter((item) => !item.href || item.status === "active") : read), [plan, read]);
  const shown = plan !== null || items.length > 0;
  // Phones (liquid-glass "pills"): the card stays a full-width card above the prompt box, not a pill.
  const pillsDeck = usePillsMode();
  useDeckOptOut(card, pillsDeck, shown);
  useDeckAside(anchor, threadId, plan !== null, items, children);
  useKeyboardFold(card, shown && open && pillsDeck, setOpen);

  if (threadId === null) return null;
  const hostAnchor = <span ref={anchor} data-tqueue-anchor="" data-lg-dock-ui="" hidden />;
  if (!shown) return hostAnchor;
  const toggle = () => {
    setOpen((value) => {
      writeOpen(!value);
      return !value;
    });
  };

  const tone: Tone = plan?.state === "needs_input" ? "paused" : plan?.state === "error" ? "bad" : "ok";
  const counts = plan === null ? null : progress(plan);
  const active = items.find((item) => item.status === "active");
  const step = plan !== null && counts !== null ? headerCurrent(plan, counts.current, lang) : stripCodes(active?.title ?? "");
  const title = plan === null ? words.cardLabel : queueName(plan.title);
  const heading = step === "" ? title : `${title} · ${step}`;

  // Closed: count, acceptance, time. Open, the plan row below carries them, so the header drops them.
  const pills: React.ReactNode[] = [];
  if (!open && plan !== null && counts !== null) {
    const acceptance = planMetrics(plan, now).acceptance;
    const hints = planHints(plan, now, lang);
    pills.push(
      <Pill key="count" title={hints.count}>
        {counts.done} / {counts.total}
      </Pill>,
    );
    if (acceptance !== null) {
      pills.push(
        <Pill key="acc" tone={acceptTone(acceptance)} title={hints.acceptance ?? undefined}>
          {percent(acceptance)}%
        </Pill>,
      );
    }
    pills.push(
      <Pill key="time" className="tqueue-opt-time" title={hints.time}>
        <LiveTime since={plan.startedAt} until={plan.state === "done" ? plan.finishedAt : null} />
      </Pill>,
    );
  } else if (!open && plan === null) {
    const finished = items.filter((item) => item.status !== "active").length;
    const total = items.length;
    pills.push(<Pill key="activity">{finished} / {total}</Pill>);
  }

  return (
    <LangContext.Provider value={lang}>
    {hostAnchor}
    <TooltipProvider delayDuration={300}>
      <section ref={card} data-tqueue-card="" data-tqueue-open={open ? "true" : "false"} aria-label={words.cardLabel} lang={lang} className="tqueue-card">
        <button
          type="button"
          className="tqueue-header"
          aria-expanded={open}
          aria-controls="tqueue-body"
          title={plan === null ? (open ? words.closeWork : words.openWork) : (open ? words.closePlan(heading) : words.openPlan(heading))}
          onClick={toggle}
        >
          <Dot tone={tone} />
          <span className="tqueue-header-title">{heading}</span>
          {pills.slice(0, 1)}
          {open || plan === null ? null : <PlanBar plan={plan} />}
          {pills.slice(1, 3)}
          <Icon name="ChevronUp" className="tqueue-chevron size-3.5 shrink-0" />
        </button>
        <div className="tqueue-reveal" aria-hidden={!open} inert={!open}>
          <div className="tqueue-clip">
            <div className="tqueue-scroller" data-fade={fade ? "" : undefined}>
              <div id="tqueue-body" ref={body} className="tqueue-body">
                {plan === null ? <OtherWork items={items} now={now} standalone /> : <PlanBlock plan={plan} now={now} items={items} />}
              </div>
            </div>
          </div>
        </div>
      </section>
    </TooltipProvider>
    </LangContext.Provider>
  );
}

export default definePluginApp((app) => {
  app.composer.customize({
    id: "task-queue",
    scopes: ["thread"],
    banners: [{ id: "task-queue-card", chrome: "bare", component: TaskQueueBanner }],
  });
});
