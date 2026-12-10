// Which commit runs on the server. The command comes only from the repository's local git config
// (`git config bb.deployedCommand '<shell command printing the running commit hash>'`), never from tracked files.
// Runs on the environment's host. The only write is `git update-ref refs/bb/deployed <checked full hash>`.
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { DEPLOYED_REF, git, publishedBaseRef } from "./git-stats.ts";

export type ServerFailure = "failed" | "timeout" | "bad-output" | "not-found" | "not-ancestor";
// hash/subject: the deploy mark; checkedAt: last successful check in this host process; error: the last attempt failed.
export type ServerInfo = { hash: string | null; subject: string | null; checkedAt: number | null; error: ServerFailure | null; checking: boolean };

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
 return (await git(root, ["update-ref", DEPLOYED_REF, sha], deadline)).ok ? null : "failed";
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

/** The server line for the block; undefined when the project has no server command. */
export async function serverInfo(path: string): Promise<ServerInfo | undefined> {
 const deadline = Date.now() + 5000;
 const at = await repo(path, deadline);
 if (!at || !(await command(at.root, deadline))) return undefined;
 const mark = await git(at.root, ["log", "-1", "--no-show-signature", "--no-notes", "--encoding=UTF-8", "-z", "--format=%h%x00%s", DEPLOYED_REF + "^{commit}", "--"], deadline);
 const [hash, subject] = mark.ok && mark.out ? mark.out.split("\0") : [];
 const state = states.get(at.key);
 return { hash: hash || null, subject: subject ? subject.slice(0, 240) : null, checkedAt: state?.checkedAt ?? null, error: state?.error ?? null, checking: !!state?.running };
}
