// Which commit runs on the server. The command comes only from the repository's local git config
// (`git config bb.deployedCommand '<shell command printing the running commit hash>'`), never from tracked files.
// Runs on the environment's host. The only write is `git update-ref --create-reflog -m "bb: server check" refs/bb/deployed <checked full hash>`;
// the ref's reflog is the deploy journal: every move the plugin notices is one line with its time.
import { execFile } from "node:child_process";
import { open } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { DEPLOYED_REF, git, githubRepo, parseLog, publishedBaseRef, type GitCommit } from "./git-stats.ts";

export type ServerFailure = "failed" | "timeout" | "bad-output" | "not-found" | "not-ancestor";
// hash/subject: the deploy mark; checkedAt: last successful check in this host process; error: the last attempt failed.
// history: earlier server commits from the journal, newest first, for the rollback list.
export type DeployEntry = { hash: string; short: string; subject: string | null; since: number | null; until: number | null };
export type ServerInfo = { hash: string | null; subject: string | null; checkedAt: number | null; error: ServerFailure | null; checking: boolean; history: DeployEntry[] };
// The common commit: the tip of the base branch on GitHub. local/server: whether the project folder and the server have it; null when unknown.
// github: the repository page when origin is on github.com. contents: commits since the previous release in the deploy journal, without merges (the newest SHARED_LIMIT of them and how many in all).
export type SharedCommit = { hash: string; short: string; subject: string; local: boolean | null; server: boolean | null; contents?: { commits: GitCommit[]; total: number }; github: string | null };
export const SHARED_LIMIT = 5;
export const DEPLOY_LOG_MESSAGE = "bb: server check";
export const HISTORY_LIMIT = 3;

export const AUTO_INTERVAL_MS = 10 * 60 * 1000;
export const AUTO_AFTER_PUSH_MS = 60 * 1000;
export const COMMAND_TIMEOUT_MS = 15000;
const OUTPUT_LIMIT = 64 * 1024;

type State = { lastAttempt?: number; baseAtAttempt?: string; checkedAt?: number; error?: ServerFailure; running?: Promise<boolean> };
// One state per repository (its common git dir), so every worktree of a project shares one check.
const states = new Map<string, State>();

type Options = { now?: number; timeoutMs?: number };

async function repo(path: string, deadline: number): Promise<{ root: string; key: string } | null> {
 const top = await git(path, ["rev-parse", "--show-toplevel"], deadline);
 if (!top.ok || !top.out.trim()) return null;
 const root = top.out.trim();
 const common = await git(root, ["rev-parse", "--git-common-dir"], deadline);
 return { root, key: resolve(root, common.out.trim() || ".git") };
}

async function command(root: string, deadline: number): Promise<string | null> {
 const r = await git(root, ["config", "--local", "--get", "bb.deployedCommand"], deadline);
 return r.ok && r.out.trim() ? r.out.trim() : null;
}

/** First line of the command's output. Nothing else of stdout or stderr is kept: they may hold addresses and paths. */
function runCommand(cmd: string, cwd: string, timeoutMs: number): Promise<{ line: string } | { error: "failed" | "timeout" }> {
 return new Promise(done => {
  const child = execFile("/bin/sh", ["-c", cmd], { cwd, timeout: timeoutMs, maxBuffer: OUTPUT_LIMIT, killSignal: "SIGKILL" }, (error, stdout) => {
   const e = error as { killed?: boolean; code?: unknown } | null;
   if (e?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return done({ error: "failed" });
   if (e) return done({ error: e.killed ? "timeout" : "failed" });
   done({ line: String(stdout).split("\n")[0]!.trim() });
  });
  child.stdin?.on("error", () => {});
  child.stdin?.end();
 });
}

async function runCheck(root: string, cmd: string, base: string, timeoutMs: number): Promise<ServerFailure | null> {
 const deadline = Date.now() + timeoutMs + 10000;
 const out = await runCommand(cmd, root, timeoutMs);
 if ("error" in out) return out.error;
 if (!/^[0-9a-fA-F]{7,64}$/.test(out.line)) return "bad-output";
 const full = await git(root, ["rev-parse", "--verify", "-q", out.line.toLowerCase() + "^{commit}"], deadline);
 if (!full.ok || !full.out.trim()) return "not-found";
 const sha = full.out.trim();
 if (!(await git(root, ["merge-base", "--is-ancestor", sha, base], deadline)).ok) return "not-ancestor";
 // git skips the reflog line when the mark already points there, so the journal has one line per move.
 return (await git(root, ["update-ref", "--create-reflog", "-m", DEPLOY_LOG_MESSAGE, DEPLOYED_REF, sha], deadline)).ok ? null : "failed";
}

/**
 * Asks the server which commit runs and moves the deploy mark to it. `now` always runs; `auto` runs when the last attempt
 * for this repository is older than 10 minutes, or the base branch moved since then (a push, a deploy may follow) and the
 * last attempt is older than a minute. A check already running is joined, not repeated. Returns whether a check ran.
 */
export async function checkServer(path: string, mode: "auto" | "now", options: Options = {}): Promise<{ ran: boolean }> {
 const deadline = Date.now() + 10000;
 const at = await repo(path, deadline);
 if (!at) return { ran: false };
 const cmd = await command(at.root, deadline);
 if (!cmd) return { ran: false };
 const baseRef = await publishedBaseRef(at.root, deadline);
 const baseTip = baseRef ? await git(at.root, ["rev-parse", "--verify", "-q", baseRef + "^{commit}"], deadline) : null;
 const base = baseTip?.ok ? baseTip.out.trim() : "";
 const state = states.get(at.key) ?? {};
 states.set(at.key, state);
 if (state.running) return { ran: await state.running };
 const now = options.now ?? Date.now();
 if (mode === "auto" && state.lastAttempt !== undefined) {
  const since = now - state.lastAttempt;
  if (since < AUTO_INTERVAL_MS && !(base !== state.baseAtAttempt && since >= AUTO_AFTER_PUSH_MS)) return { ran: false };
 }
 state.lastAttempt = now;
 state.baseAtAttempt = base;
 state.running = (async () => {
  const failure = base ? await runCheck(at.root, cmd, base, options.timeoutMs ?? COMMAND_TIMEOUT_MS) : "not-ancestor";
  if (failure) state.error = failure;
  else { state.error = undefined; state.checkedAt = options.now ?? Date.now(); }
  return true;
 })().finally(() => { state.running = undefined; });
 return { ran: await state.running };
}

const ZERO = /^0+$/;
/**
 * Journal lines (`<old> <new> <ident> <unix time> <tz>\t<message>`, oldest first) -> earlier server commits, newest first,
 * without `current` and each commit once. The first line's old value (a mark set before the journal existed) has no start time.
 */
export function parseDeployLog(log: string, current: string | null): { hash: string; since: number | null; until: number | null }[] {
 const events: { hash: string; since: number | null; until: number | null }[] = [];
 for (const line of log.split("\n")) {
  const m = /^([0-9a-f]{40,64}) ([0-9a-f]{40,64}) [^\t]* (\d+) [+-]\d{4}(?:\t|$)/.exec(line);
  if (!m) continue;
  const at = Number(m[3]) * 1000;
  if (!events.length && !ZERO.test(m[1]!)) events.push({ hash: m[1]!, since: null, until: at });
  if (events.length) events[events.length - 1]!.until = at;
  if (!ZERO.test(m[2]!)) events.push({ hash: m[2]!, since: at, until: null });
 }
 const seen = new Set(current ? [current] : []);
 return events.reverse().filter(e => !seen.has(e.hash) && !!seen.add(e.hash));
}

/** The journal's tail (the last 64 KB); empty when there is none (a mark set by hand, a reftable repository). */
async function readDeployLog(commonDir: string): Promise<string> {
 const file = await open(join(commonDir, "logs", DEPLOYED_REF), "r").catch(() => null);
 if (!file) return "";
 try {
  const { size } = await file.stat();
  const length = Math.min(size, OUTPUT_LIMIT);
  const { buffer } = await file.read(Buffer.alloc(length), 0, length, size - length);
  const text = buffer.toString("utf8");
  return size > length ? text.slice(text.indexOf("\n") + 1) : text;
 } finally { await file.close(); }
}

/** The server line for the block; undefined when the project has no server command. */
export async function serverInfo(path: string): Promise<ServerInfo | undefined> {
 const deadline = Date.now() + 5000;
 const at = await repo(path, deadline);
 if (!at || !(await command(at.root, deadline))) return undefined;
 const mark = await git(at.root, ["log", "-1", "--no-show-signature", "--no-notes", "--encoding=UTF-8", "-z", "--format=%H%x00%h%x00%s", DEPLOYED_REF + "^{commit}", "--"], deadline);
 const [full, hash, subject] = mark.ok && mark.out ? mark.out.split("\0") : [];
 const state = states.get(at.key);
 const log = await readDeployLog(at.key).catch(() => "");
 const history: DeployEntry[] = [];
 for (const entry of parseDeployLog(log, full || null)) {
  if (history.length >= HISTORY_LIMIT) break;
  const c = await git(at.root, ["log", "-1", "--no-show-signature", "--no-notes", "--encoding=UTF-8", "-z", "--format=%h%x00%s", entry.hash + "^{commit}", "--"], deadline);
  if (!c.ok || !c.out) continue; // the commit is gone from the repository: nothing to roll back to
  const [short, title] = c.out.split("\0");
  history.push({ ...entry, short: short!, subject: title ? title.slice(0, 240) : null });
 }
 // After a host restart the last journal line for the current mark is the latest success we know of.
 const last = log.trimEnd().split("\n").at(-1)?.match(/^[0-9a-f]+ ([0-9a-f]+) [^\t]* (\d+) [+-]\d{4}(?:\t|$)/);
 const logged = last && full && last[1] === full ? Number(last[2]) * 1000 : null;
 return { hash: hash || null, subject: subject ? subject.slice(0, 240) : null, checkedAt: state?.checkedAt ?? logged, error: state?.error ?? null, checking: !!state?.running, history };
}

/**
 * The common commit and where it is. The server counts only after a successful check; no command, no check yet or a failed one: unknown.
 * The previous release is the newest commit of the journal (the deploy mark, then earlier server commits) other than the common commit.
 */
export async function sharedCommit(path: string, server: ServerInfo | undefined): Promise<SharedCommit | undefined> {
 const deadline = Date.now() + 5000;
 const at = await repo(path, deadline);
 const ref = at && await publishedBaseRef(at.root, deadline);
 if (!at || !ref) return undefined;
 const tip = await git(at.root, ["log", "-1", "--no-show-signature", "--no-notes", "--encoding=UTF-8", "-z", "--format=%H%x00%h%x00%s", ref + "^{commit}", "--"], deadline);
 const [hash, short, subject] = tip.ok && tip.out ? tip.out.split("\0") : [];
 if (!hash || !short) return undefined;
 const has = async (rev: string) => (await git(at.root, ["merge-base", "--is-ancestor", hash, rev], deadline)).ok;
 // The project folder is the main worktree: the folder holding the common .git directory, not the thread's copy.
 const head = basename(at.key) === ".git" ? await git(dirname(at.key), ["rev-parse", "--verify", "-q", "HEAD"], deadline) : null;
 const local = head?.ok && head.out.trim() ? await has(head.out.trim()) : null;
 const checked = !!server?.hash && !server.error && server.checkedAt !== null;
 const mark = server ? await git(at.root, ["rev-parse", "--verify", "-q", DEPLOYED_REF + "^{commit}"], deadline) : null;
 const previous = [mark?.ok ? mark.out.trim() : "", ...(server?.history ?? []).map(e => e.hash)].find(h => h && h !== hash);
 const [log, count] = previous ? await Promise.all([
  git(at.root, ["log", "--no-merges", "--no-show-signature", "--no-notes", "--encoding=UTF-8", "-z", "-n", String(SHARED_LIMIT), "--format=%h%x00%s", previous + ".." + hash, "--"], deadline),
  git(at.root, ["rev-list", "--count", "--no-merges", previous + ".." + hash], deadline),
 ]) : [];
 const contents = log?.ok && count?.ok ? { commits: parseLog(log.out), total: Number(count.out.trim()) || 0 } : undefined;
 const origin = await git(at.root, ["remote", "get-url", "origin"], deadline);
 return { hash, short, subject: (subject ?? "").slice(0, 240), local, server: checked ? await has(DEPLOYED_REF) : null, ...(contents?.commits.length ? { contents } : {}), github: origin.ok ? githubRepo(origin.out) : null };
}
