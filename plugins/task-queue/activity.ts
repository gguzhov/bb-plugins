// Pure helpers that turn a bb thread timeline into "what is running in the
// background, and what is it doing right now". No SDK imports, so they can be
// exercised with a saved timeline (see tests/activity.test.mjs).
// Working Thread reads background work itself; it needs no other plugin.

/** A timeline row read loosely, so new row kinds never break the card. */
export type Row = Record<string, unknown>;
export type TaskProgress = { data: unknown; createdAt: number };

export interface Step {
  id: string;
  /** Lucide icon name bb suggests for the row, e.g. "Terminal". */
  icon: string | null;
  /** Short verb phrase: "Running command", "Thought", "Read file". */
  label: string;
  /** What the step is about: the command, the path, the thought. */
  text: string;
  status: "pending" | "done" | "error";
  /** The provider's tool name ("Bash", "Edit"), when the row carries one. */
  tool?: string;
}

export interface Activity {
  id: string;
  kind: "agent" | "command" | "other";
  status: "active" | "done" | "error" | "skipped";
  native: boolean;
  /** "Running background agent" — bb's own wording for the row. */
  label: string;
  title: string;
  icon: string | null;
  startedAt: number | null;
  completedAt: number | null;
  update: string | null;
  tokens: number | null;
  toolUses: number | null;
  /** Steps hidden before the returned ones. */
  /** Command: the shell line that was started in the background. */
  command: string | null;
  /** Command: the file its output is written to while it runs, when the provider names one. */
  outputPath: string | null;
  /** Agent: the commands and tool calls it is waiting on right now. Thoughts and finished steps stay in the chat. */
  running: Step[];
  /** Running agent: the id of its timeline row, which names it once it is done. */
  rowId?: string;
}

const MAX_TEXT = 400;

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}
function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
function rec(value: unknown): Row | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Row)
    : null;
}
function rows(value: unknown): Row[] {
  return Array.isArray(value) ? (value.filter((row) => rec(row) !== null) as Row[]) : [];
}
function clip(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > MAX_TEXT ? `${flat.slice(0, MAX_TEXT - 1)}…` : flat;
}

function stepStatus(row: Row): Step["status"] {
  const status = str(row.status);
  if (status === "pending") return "pending";
  if (status === "error") return "error";
  const exitCode = num(row.exitCode);
  return exitCode !== null && exitCode !== 0 ? "error" : "done";
}

/** One nested row of a subagent, as a line the card can print. */
export function toStep(row: Row): Step | null {
  const id = str(row.id);
  if (id === null) return null;
  const status = stepStatus(row);
  const presentation = rec(row.presentation);
  const labels = rec(presentation?.label);
  const icon = str(rec(presentation?.icon)?.glyph);

  if (row.kind === "conversation") {
    const text = str(row.text);
    if (text === null) return null;
    return { id, icon: "MessageSquare", label: "Said", text: clip(text), status };
  }
  if (row.kind === "system") {
    const text = str(row.detail) ?? str(row.title);
    if (text === null) return null;
    const thought = row.operationKind === "reasoning";
    return {
      id,
      icon: thought ? "Brain" : icon,
      label: thought ? (status === "pending" ? "Thinking" : "Thought") : (str(row.title) ?? "Step"),
      text: clip(text),
      status,
    };
  }
  const label =
    str(status === "pending" ? labels?.pending : labels?.completed) ??
    str(row.toolName) ??
    str(row.workKind) ??
    "Step";
  const text =
    str(row.description) ??
    str(presentation?.title) ??
    str(row.command) ??
    str(row.path) ??
    str(row.query) ??
    str(row.url) ??
    "";
  const tool = str(row.toolName);
  return tool === null ? { id, icon, label, text: clip(text), status } : { id, icon, label, text: clip(text), status, tool };
}

function walk(list: Row[], visit: (row: Row) => void): void {
  for (const row of list) {
    visit(row);
    walk(rows(row.children), visit);
  }
}

const LAUNCHED = /running in background/i;
const OUTPUT_PATH = /output is being written to:\s*(\S+?\.output)/i;
/** A launch row and the background item it started are written within moments of each other. */
const LAUNCH_WINDOW_MS = 5000;
const ASYNC_AGENT = /^Async agent launched successfully\b/;

export function hasAsyncAgents(timeline: Row): boolean {
  let found = rows(timeline.activeBackgroundCommands).some((item) => str(item.taskType)?.includes("agent"));
  if (!found) walk(rows(timeline.rows), (row) => {
    if (row.workKind === "delegation" && ASYNC_AGENT.test(str(row.output) ?? "")) found = true;
  });
  return found;
}

/** True for a step that is real work in progress, not a thought or a message. */
function agentDetails(delegation: Row | undefined) {
  const children = rows(delegation?.childRows);
  const message = children.filter((row) => row.kind === "conversation" && row.role === "assistant" && str(row.text)).at(-1);
  const text = str(message?.text);
  return {
    update: text === null ? null : clip(text),
    running: children.filter((row) => row.kind === "work" && row.status === "pending")
      .map(toStep).filter((step): step is Step => step !== null),
  };
}

/**
 * Join bb's list of live background work with the rows that describe it. They
 * share no id: an agent is matched to the newest background delegation with
 * the same description, a command to the launch row written at the same time.
 */
export function buildActivities(timeline: Row, progress: readonly TaskProgress[] = []): Activity[] {
  const delegations: Row[] = [];
  const launches: Row[] = [];
  const timelineRows = rows(timeline.rows);
  const latestTurn = timelineRows.filter((row) => str(row.turnId) !== null).at(-1)?.turnId;
  walk(timelineRows, (row) => {
    if (row.workKind === "delegation") delegations.push(row);
    else if (row.workKind === "command" && LAUNCHED.test(str(row.output) ?? "")) launches.push(row);
  });
  const used = new Set<Row>();
  const taskById = new Map<string, Row>();
  const taskByCall = new Map<string, Row>();
  for (const event of progress) {
    const task = rec(rec(event.data)?.item);
    if (task === null || task.type !== "backgroundTask") continue;
    const id = str(task.id);
    const call = str(task.parentToolCallId);
    const entry = { ...task, eventAt: event.createdAt };
    if (id !== null && !taskById.has(id)) taskById.set(id, entry);
    if (call !== null && !taskByCall.has(call)) taskByCall.set(call, entry);
  }

  const activeItems: Activity[] = rows(timeline.activeBackgroundCommands).map((active, index) => {
    const presentation = rec(active.presentation);
    const title = str(active.description) ?? str(presentation?.title) ?? "Background task";
    const taskType = str(active.taskType) ?? "";
    const kind: Activity["kind"] = taskType.includes("agent")
      ? "agent"
      : taskType.includes("bash")
        ? "command"
        : "other";
    const usage = rec(active.usage);
    const startedAt = num(active.startedAt);

    let details = agentDetails(undefined);
    let rowId: string | null = null;
    let command: string | null = null;
    let outputPath: string | null = null;
    if (kind === "agent") {
      const callId = taskById.get(str(active.id) ?? str(active.itemId) ?? "")?.parentToolCallId;
      const candidates = [...delegations].reverse().filter((row) =>
        !used.has(row) && str(row.description) === title && (!active.turnId || !row.turnId || active.turnId === row.turnId));
      const match = candidates.find((row) => callId !== undefined && row.callId === callId) ??
        candidates.find((row) => {
          const at = num(row.startedAt);
          return startedAt !== null && at !== null && Math.abs(startedAt - at) <= LAUNCH_WINDOW_MS &&
            ASYNC_AGENT.test(str(row.output) ?? "");
        }) ?? candidates.find((row) => row.background === true);
      if (match !== undefined) {
        used.add(match);
        details = agentDetails(match);
        rowId = str(match.id);
      }
    } else if (kind === "command" && startedAt !== null) {
      let best: Row | null = null;
      let bestGap = LAUNCH_WINDOW_MS;
      for (const row of launches) {
        if (used.has(row)) continue;
        const at = num(row.createdAt) ?? num(row.startedAt);
        if (at === null) continue;
        const gap = Math.abs(at - startedAt);
        if (gap <= bestGap) {
          best = row;
          bestGap = gap;
        }
      }
      if (best !== null) {
        used.add(best);
        command = str(best.command);
        outputPath = OUTPUT_PATH.exec(str(best.output) ?? "")?.[1] ?? null;
      }
    }
    return {
      id: str(active.id) ?? str(active.itemId) ?? `item-${index}`,
      kind,
      status: "active",
      native: true,
      label:
        str(rec(presentation?.label)?.pending) ??
        (kind === "agent" ? "Running background agent" : "Running background command"),
      title,
      icon: str(rec(presentation?.icon)?.glyph),
      startedAt,
      completedAt: null,
      tokens: num(usage?.totalTokens),
      toolUses: num(usage?.toolUses),
      command,
      outputPath,
      ...details,
      ...(rowId === null ? {} : { rowId }),
    };
  });

  const recentAgents: Activity[] = [];
  for (const row of delegations) {
    if (used.has(row)) continue;
    const id = str(row.id);
    const title = str(row.description);
    const details = agentDetails(row);
    const async = ASYNC_AGENT.test(str(row.output) ?? "");
    const task = async ? taskByCall.get(str(row.callId) ?? "") : undefined;
    const state = task?.status ?? row.status;
    // A completed launch call only means the background job was queued.
    if (async && (task?.status === "pending" || (!task && details.update === null))) continue;
    const status = state === "pending" ? "active" : state === "completed" ? "done" :
      state === "error" ? "error" : state === "interrupted" ? "skipped" : null;
    if (id === null || title === null || status === null || (status !== "active" && (!latestTurn || row.turnId !== latestTurn))) continue;
    recentAgents.push({
      id, title, status, kind: "agent", native: false, label: "Subagent", icon: null,
      startedAt: num(row.startedAt) ?? num(row.createdAt),
      completedAt: async ? num(task?.eventAt) : num(row.completedAt),
      tokens: null, toolUses: null, command: null, outputPath: null, ...details,
    });
  }
  return [...activeItems, ...recentAgents];
}

/** The last non-empty lines of a command's output, each cut to a printable width. */
export function tailLines(text: string, count: number, width = 240): string[] {
  const lines = text
    .replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "")
    .split(/\r?\n/)
    .map((line) => line.split("\r").pop() ?? "")
    .map((line) => line.replace(/\s+$/, ""))
    .filter((line) => line.trim() !== "");
  return lines.slice(-count).map((line) => (line.length > width ? `${line.slice(0, width - 1)}…` : line));
}
