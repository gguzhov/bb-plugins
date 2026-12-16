// Everything in a working folder that is not on GitHub yet, as exact line
// counts. Runs on the environment's host (host.ts) and in tests. Read-only:
// the only git subcommands used are listed in GIT_COMMANDS.
import { execFile } from "node:child_process";
import { open, lstat } from "node:fs/promises";
import { join } from "node:path";
import type { ServerInfo, SharedCommit } from "./deploy-check.ts";

// added/removed: lines of this commit; set for the project's unreleased commits, whose sums are the block's counts.
// branch: the thread branch the commit was made in; thread: the title of that thread when it is a top-level one, added by the plugin server. at: author time in seconds.
export type GitCommit = { hash: string; subject: string; added?: number; removed?: number; branch?: string; thread?: string; at?: number };
// ref: the base branch on GitHub; counts and commits are what the thread has on top of it (or, when nothing, the latest published commits).
// project: set when the counts cover every live thread branch of the bb project, not only this thread.
// threads: with a deploy mark, commits of the live thread branches that the base branch does not have yet; they are not part of the counts above.
export type ThreadWork = { commits: number; threads: number; added: number; removed: number; list: GitCommit[] };
export type PublishedGit = { ref: string; added: number | null; removed: number | null; commits: GitCommit[]; unreleased: boolean; project?: { commits: number; threads: number; pending?: number }; threads?: ThreadWork };
export type FileCount = { path: string; added: number | null; removed: number | null };
export type GitChanges =
 | { kind: "ok"; branch: string; base: "upstream" | "merge-base" | "head"; baseRef: string | null; added: number; removed: number; files: number; uncommitted: { added: number; removed: number; files: number }; unpushedCommits: number; truncated: boolean; elapsedMs: number; top?: FileCount[]; recentCommits?: GitCommit[]; published?: PublishedGit; server?: ServerInfo; shared?: SharedCommit }
 | { kind: "not-git" }
 | { kind: "error"; message: string };

export const GIT_COMMANDS = ["rev-parse", "symbolic-ref", "merge-base", "rev-list", "diff", "ls-files", "log", "hash-object", "for-each-ref", "patch-id", "update-ref", "config", "remote", "merge-tree"] as const;
export const UNTRACKED_FILE_LIMIT = 2000;
export const UNTRACKED_BYTES_LIMIT = 1024 * 1024;
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

// A thread branch and the top-level thread it belongs to (a child thread's branch belongs to its root thread).
export type ProjectBranch = { name: string; root: string };
// branches: environment branches of the project's live threads; when given, the published block covers all of them.
type Options = { timeoutMs?: number; untrackedLimit?: number; branches?: readonly ProjectBranch[] };

export function git(cwd: string, args: string[], deadline: number, input?: string): Promise<{ ok: boolean; out: string }> {
 if (!(GIT_COMMANDS as readonly string[]).includes(args[0])) throw new Error("git " + args[0] + " is not allowed");
 // The only writes: the deploy mark, to a full commit hash; the only config read: the local server command.
 if (args[0] === "update-ref" && !(args.length === 6 && args[1] === "--create-reflog" && args[2] === "-m" && args[3] === "bb: server check" && args[4] === "refs/bb/deployed" && /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(args[5]!))) throw new Error("git update-ref is only allowed for the deploy mark");
 if (args[0] === "config" && args.join(" ") !== "config --local --get bb.deployedCommand") throw new Error("git config is only allowed to read bb.deployedCommand");
 if (args[0] === "remote" && args.join(" ") !== "remote get-url origin") throw new Error("git remote is only allowed to read the origin address");
 const timeout = Math.max(500, deadline - Date.now());
 return new Promise(resolve => {
  const child = execFile("git", ["-c", "core.quotepath=off", "--no-optional-locks", ...args], { cwd, timeout, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" } }, (error, stdout) => {
   resolve({ ok: !error, out: String(stdout) });
  });
  child.stdin?.on("error", () => {});
  child.stdin?.end(input);
 });
}

/** `https://github.com/<owner>/<repo>` for an origin on github.com (https or ssh, with or without .git); null for any other host. Credentials in the address are dropped. */
export function githubRepo(url: string): string | null {
 const m = /^(?:https?:\/\/(?:[^@/]+@)?github\.com(?::443)?\/|ssh:\/\/git@github\.com(?::22)?\/|git@github\.com:\/?)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(url.trim());
 return m && !/^\.+$/.test(m[1]!) && !/^\.+$/.test(m[2]!) ? "https://github.com/" + m[1] + "/" + m[2] : null;
}

/** `git diff --numstat -z` -> per-path counts; binary files have null counts. */
export function parseNumstat(out: string): Map<string, { added: number | null; removed: number | null }> {
 const result = new Map<string, { added: number | null; removed: number | null }>();
 for (const entry of out.split("\0")) {
  const m = /^(-|\d+)\t(-|\d+)\t(.+)$/s.exec(entry.replace(/^\n/, ""));
  if (!m) continue;
  result.set(m[3], { added: m[1] === "-" ? null : Number(m[1]), removed: m[2] === "-" ? null : Number(m[2]) });
 }
 return result;
}

/** Lines in a new text file, the way `git diff --numstat` counts them; null for binary or oversized files. */
async function untrackedLines(path: string): Promise<number | null> {
 try {
  const info = await lstat(path);
  if (!info.isFile() || info.size > UNTRACKED_BYTES_LIMIT) return null;
  if (info.size === 0) return 0;
  const file = await open(path, "r");
  try {
   const buffer = Buffer.alloc(info.size);
   await file.read(buffer, 0, info.size, 0);
   if (buffer.subarray(0, 8000).includes(0)) return null;
   let lines = 0;
   for (const byte of buffer) if (byte === 10) lines++;
   if (buffer[buffer.length - 1] !== 10) lines++;
   return lines;
  } finally {
   await file.close();
  }
 } catch {
  return null;
 }
}

/** The files with the most changed lines (binary last), at most `limit`. */
export function topFiles(tracked: Map<string, { added: number | null; removed: number | null }>, untracked: readonly [string, number | null][], limit = 5): FileCount[] {
 const all = new Map<string, FileCount>();
 for (const [path, v] of tracked) all.set(path, { path, added: v.added, removed: v.removed });
 for (const [path, lines] of untracked) if (!all.has(path)) all.set(path, { path, added: lines, removed: lines === null ? null : 0 });
 const weight = (f: FileCount) => f.added === null && f.removed === null ? -1 : (f.added ?? 0) + (f.removed ?? 0);
 return [...all.values()].sort((a, b) => weight(b) - weight(a) || a.path.localeCompare(b.path)).slice(0, limit);
}

const sum = (m: Map<string, { added: number | null; removed: number | null }>) => {
 let added = 0, removed = 0;
 for (const v of m.values()) { added += v.added ?? 0; removed += v.removed ?? 0; }
 return { added, removed };
};

const remoteRefPrefix = "refs/remotes/";
const publishedRef = (ref: string) => ref.startsWith(remoteRefPrefix) && !ref.endsWith("/HEAD");
const diffFlags = ["--no-renames", "--no-ext-diff", "--no-textconv"];

async function resolveRef(root: string, ref: string, deadline: number): Promise<string> {
 const result = await git(root, ["rev-parse", "--symbolic-full-name", "--verify", "-q", ref], deadline);
 return result.ok ? result.out.trim() : "";
}

export const parseLog = (out: string): GitCommit[] => {
 const commits: GitCommit[] = [];
 const fields = out.split("\0");
 for (let i = 0; i + 1 < fields.length; i += 2) if (fields[i]) commits.push({ hash: fields[i]!, subject: fields[i + 1]!.slice(0, 240) });
 return commits;
};

/** The base branch on GitHub (full ref) and its latest three commits. */
async function readPublished(root: string, preferred: string, deadline: number): Promise<{ ref: string; commits: GitCommit[] } | undefined> {
 let ref = preferred;
 if (!publishedRef(ref)) {
  // Some clones do not have a symbolic origin/HEAD yet.
  for (const candidate of ["refs/remotes/origin/HEAD", "refs/remotes/origin/main", "refs/remotes/origin/master"]) {
   ref = await resolveRef(root, candidate, deadline);
   if (publishedRef(ref)) break;
  }
 }
 if (!publishedRef(ref)) return;
 const log = await git(root, ["log", "--first-parent", "--no-show-signature", "--no-notes", "--encoding=UTF-8",
  "-z", "-n", "3", "--format=%h%x00%s", ref, "--"], deadline);
 return { ref, commits: log.ok ? parseLog(log.out) : [] };
}

export type ThreadRow = { id?: string; parentThreadId?: string | null; archivedAt?: number | null; environmentBranchName?: string | null; title?: string | null; titleFallback?: string | null; createdAt?: number };

/** Branches of a project's live threads (not archived, with a branch), each with its top-level thread, without repeats. */
export function projectBranches(threads: readonly ThreadRow[]): ProjectBranch[] {
 const byId = new Map(threads.filter(t => t.id).map(t => [t.id!, t]));
 const rootOf = (t: ThreadRow) => {
  let cur = t;
  for (let i = 0; i < 50 && cur.parentThreadId && byId.has(cur.parentThreadId); i++) cur = byId.get(cur.parentThreadId)!;
  return cur.id ?? "";
 };
 const seen = new Map<string, ProjectBranch>();
 for (const t of threads) {
  if (t.archivedAt || !t.environmentBranchName) continue;
  const entry = { name: t.environmentBranchName, root: rootOf(t) };
  seen.set(entry.name + "\0" + entry.root, entry);
 }
 return [...seen.values()];
}

/** Reads every page of the project's threads; undefined when the list cannot be read, so the caller falls back to the thread's own branch. */
export async function loadProjectThreads(list: (offset: number, limit: number) => Promise<readonly ThreadRow[]>): Promise<ThreadRow[] | undefined> {
 const all: ThreadRow[] = [];
 try {
  for (let page = 0; page < 10; page++) {
   const rows = await list(page * 200, 200);
   all.push(...rows);
   if (rows.length < 200) break;
  }
  return all;
 } catch {
  return undefined;
 }
}

/** Gives each unreleased commit the title of the top-level thread it was made in; a commit made in a child thread gets none. */
export function nameThreads(git: GitChanges, threads: readonly ThreadRow[]): GitChanges {
 if (git.kind !== "ok" || !git.published) return git;
 const titles = new Map<string, string>();
 for (const t of [...threads].sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))) {
  const title = t.title || t.titleFallback;
  if (!t.parentThreadId && t.environmentBranchName && title && !titles.has(t.environmentBranchName)) titles.set(t.environmentBranchName, title.slice(0, 240));
 }
 const named = (list: GitCommit[]) => list.map(c => c.branch && titles.has(c.branch) ? { ...c, thread: titles.get(c.branch)! } : c);
 const { commits, threads: work } = git.published;
 return { ...git, published: { ...git.published, commits: named(commits), ...(work ? { threads: { ...work, list: named(work.list) } } : {}) } };
}

// pending: of the unreleased changes, those already in the base branch on GitHub and waiting to be deployed (only with a deploy mark).
type ProjectUnreleased = { added: number; removed: number; count: number; threads: number; pending: number; deployed: boolean; commits: GitCommit[] };
// Deployed commit: set by the plugin from the server command (deploy-check.ts, with a reflog journal) or by the agent after a checked rollout. Shared by every worktree.
export const DEPLOYED_REF = "refs/bb/deployed";
// Keyed by the base tip, every counted branch tip and its root threads, so it is shared by all worktrees of the repository and recomputed only when one of them moves.
// shortcut: at most 200 unreleased commits are listed; page the list if a project ever keeps more unreleased.
export const UNRELEASED_LIMIT = 200;
const projectCache = new Map<string, Promise<ProjectUnreleased | null>>();

async function inPool<T, R>(items: readonly T[], size: number, run: (item: T) => Promise<R>): Promise<R[]> {
 const out: R[] = new Array(items.length);
 let next = 0;
 await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => { while (next < items.length) { const i = next++; out[i] = await run(items[i]!); } }));
 return out;
}

type Candidate = { hash: string; short: string; at: string; subject: string; added: number; removed: number };

/** `log --numstat --format=%x01%H%x09%h%x09%at%x09%s` -> commits in output order with their line counts. */
export function parseCandidates(out: string): Candidate[] {
 const list: Candidate[] = [];
 for (const line of out.split("\n")) {
  if (line.startsWith("\x01")) {
   const [hash, short, at, ...rest] = line.slice(1).split("\t");
   list.push({ hash: hash!, short: short!, at: at!, subject: rest.join("\t"), added: 0, removed: 0 });
   continue;
  }
  const m = /^(-|\d+)\t(-|\d+)\t/.exec(line), c = list.at(-1);
  if (m && c) { c.added += m[1] === "-" ? 0 : Number(m[1]); c.removed += m[2] === "-" ? 0 : Number(m[2]); }
 }
 return list;
}

/**
 * Ordinary commits of the project's branches that the base branch does not have. With a deploy mark (an ancestor of the base) the
 * block counts the base branch alone: its commits after the deployed one; thread branches are left out. Without a mark a commit is released when the base has the same
 * change (patch-id) or a commit with the same author time and subject (a transplant whose conflicts were resolved keeps both).
 * The same rules merge copies of one change across branches (an executor's commit and its copy in the parent thread's branch).
 * A whole branch is released when merging it into the target leaves the target's tree as it is.
 * `ignoreMark` gives the count without the mark: what the thread branches have on top of the base branch.
 */
async function projectUnreleased(root: string, baseRef: string, branches: readonly ProjectBranch[], current: { name: string; sha: string }, deadline: number, ignoreMark = false): Promise<ProjectUnreleased | null> {
 const [refs, baseTip] = await Promise.all([
  git(root, ["for-each-ref", "--format=%(objectname) %(refname)", "refs/heads/"], deadline),
  git(root, ["rev-parse", "--verify", "-q", baseRef + "^{commit}"], deadline),
 ]);
 if (!refs.ok || !baseTip.ok || !baseTip.out.trim()) return null;
 const base = baseTip.out.trim();
 // A mark that is not a commit or not an ancestor of the base is ignored: the block falls back to the base branch.
 const mark = ignoreMark ? { ok: false, out: "" } : await git(root, ["rev-parse", "--verify", "-q", DEPLOYED_REF + "^{commit}"], deadline);
 const deployed = mark.ok && mark.out.trim() && (await git(root, ["merge-base", "--is-ancestor", mark.out.trim(), base], deadline)).ok ? mark.out.trim() : null;
 const target = deployed ?? base;
 const tips = new Map<string, string>();
 for (const line of refs.out.split("\n")) {
  const m = /^([0-9a-f]{40,64}) refs\/heads\/(.+)$/.exec(line);
  if (m) tips.set(m[2]!, m[1]!);
 }
 // branch name -> tip and the top-level threads it counts for
 const named = new Map<string, { sha: string; roots: Set<string> }>();
 for (const b of branches) {
  const sha = tips.get(b.name);
  if (!sha) continue;
  const entry = named.get(b.name) ?? { sha, roots: new Set<string>() };
  entry.roots.add(b.root || "branch:" + b.name);
  named.set(b.name, entry);
 }
 if (current.sha && !named.has(current.name)) named.set(current.name, { sha: current.sha, roots: new Set(["branch:" + current.name]) });
 const key = base + " " + (deployed ?? "no-mark") + " " + [...named].map(([n, e]) => n + "=" + e.sha + ":" + [...e.roots].sort().join(",")).sort().join(" ");
 const cached = projectCache.get(key);
 if (cached) return cached;
 const value = (async (): Promise<ProjectUnreleased | null> => {
  // With a deploy mark only the base branch counts: what is on GitHub and not on the server yet. Thread branches are counted apart, by a call with ignoreMark.
  const shas = deployed ? [] : [...new Set([...named.values()].map(e => e.sha))];
  // One symmetric range per branch: git drops its commits whose change the base got after that branch's fork point.
  const [lists, onBase] = await Promise.all([
   inPool(shas, 8, sha => git(root, ["rev-list", "--cherry-pick", "--right-only", "--no-merges", target + "..." + sha], deadline)),
   // Base commits after the deploy mark count even when their thread branch is archived.
   deployed ? git(root, ["rev-list", "--no-merges", deployed + ".." + base], deadline) : Promise.resolve({ ok: true, out: "" }),
  ]);
  if (lists.some(l => !l.ok) || !onBase.ok) return null;
  const perSha = new Map(shas.map((sha, i) => [sha, lists[i]!.out.split("\n").filter(Boolean)]));
  // A branch whose merge into the target changes nothing is released, however its commits were squashed or rewritten on the way.
  // merge-tree adds no refs; a conflict or a git older than 2.38 fails the command and the branch keeps its commits.
  const pendingShas = shas.filter(sha => perSha.get(sha)!.length);
  const targetTree = pendingShas.length ? (await git(root, ["rev-parse", "--verify", "-q", target + "^{tree}"], deadline)).out.trim() : "";
  const merged = await inPool(pendingShas, 8, sha => git(root, ["merge-tree", "--write-tree", "--no-messages", target, sha], deadline));
  pendingShas.forEach((sha, i) => { if (targetTree && merged[i]!.ok && merged[i]!.out.trim() === targetTree) perSha.set(sha, []); });
  const baseHashes = new Set(onBase.out.split("\n").filter(Boolean));
  const hashes = [...new Set([...[...perSha.values()].flat(), ...baseHashes])];
  if (!hashes.length) return { added: 0, removed: 0, count: 0, threads: 0, pending: 0, deployed: !!deployed, commits: [] };
  // no -n with --no-walk: it turns the list back into a history walk
  const [info, patch] = await Promise.all([
   git(root, ["log", "--no-walk=sorted", "--no-show-signature", "--no-notes", "--encoding=UTF-8", "--numstat", "--format=%x01%H%x09%h%x09%at%x09%s", ...diffFlags, ...hashes, "--"], deadline),
   git(root, ["log", "--no-walk", "--no-show-signature", "--no-notes", "-p", "--format=commit %H", ...diffFlags, ...hashes, "--"], deadline),
  ]);
  if (!info.ok || !patch.ok) return null;
  const candidates = parseCandidates(info.out);
  const ids = await git(root, ["patch-id", "--stable"], deadline, patch.out);
  if (!ids.ok || !candidates.length) return null;
  const patchOf = new Map<string, string>();
  for (const line of ids.out.split("\n")) { const [id, hash] = line.split(" "); if (id && hash) patchOf.set(hash, id); }
  // Author time + subject of base commits since the oldest candidate; a transplant is committed no earlier than it was authored.
  const since = Math.min(...candidates.map(c => Number(c.at) || 0));
  const baseLog = await git(root, ["log", "--no-merges", "--no-show-signature", "--no-notes", "--encoding=UTF-8", "--format=%at%x09%s", "--since=" + new Date(since * 1000).toISOString(), target, "--"], deadline);
  if (!baseLog.ok) return null;
  const inBase = new Set(baseLog.out.split("\n").filter(Boolean));
  // Group copies of one change: union by patch-id or by author time + subject.
  const parent = candidates.map((_, i) => i);
  const find = (i: number): number => parent[i] === i ? i : (parent[i] = find(parent[i]!));
  const firstBy = new Map<string, number>();
  candidates.forEach((c, i) => {
   for (const k of [patchOf.has(c.hash) ? "p:" + patchOf.get(c.hash) : "", "a:" + c.at + "\t" + c.subject]) {
    if (!k) continue;
    const j = firstBy.get(k);
    if (j === undefined) firstBy.set(k, i); else parent[find(i)] = find(j);
   }
  });
  const released = new Set<number>();
  candidates.forEach((c, i) => { if (inBase.has(c.at + "\t" + c.subject)) released.add(find(i)); });
  // Candidates come newest first, so the first member of a group stands for it.
  const kept: { commit: Candidate; group: number }[] = [], live = new Set<string>(), groups = new Set<number>(), pendingGroups = new Set<number>();
  candidates.forEach((c, i) => {
   const g = find(i);
   if (released.has(g)) return;
   if (baseHashes.has(c.hash)) pendingGroups.add(g);
   live.add(c.hash);
   if (!groups.has(g)) { groups.add(g); kept.push({ commit: c, group: g }); }
  });
  const roots = new Set<string>();
  for (const e of named.values()) if (perSha.get(e.sha)?.some(h => live.has(h))) for (const r of e.roots) roots.add(r);
  // Where a commit was made: that branch's reflog has a "commit" line for it, a merge into another branch leaves none there.
  // After a rebase there is no such line either: then the branch with the fewest unreleased commits that holds it.
  const madeIn = new Map<string, string>(), branchOf = new Map<number, string>();
  await inPool([...named.keys()], 8, async name => {
   const log = await git(root, ["log", "-g", "--format=%H%x09%gs", "refs/heads/" + name, "--"], deadline);
   if (log.ok) for (const line of log.out.split("\n")) { const m = /^([0-9a-f]{40,64})\tcommit\b/.exec(line); if (m && live.has(m[1]!)) madeIn.set(m[1]!, name); }
  });
  const holders = [...named].map(([name, e]) => ({ name, own: perSha.get(e.sha) ?? [] })).sort((a, b) => a.own.length - b.own.length);
  candidates.forEach((c, i) => { if (madeIn.has(c.hash)) branchOf.set(find(i), madeIn.get(c.hash)!); });
  candidates.forEach((c, i) => { const g = find(i), holder = !branchOf.has(g) && holders.find(h => h.own.includes(c.hash)); if (holder) branchOf.set(g, holder.name); });
  return {
   added: kept.reduce((s, k) => s + k.commit.added, 0), removed: kept.reduce((s, k) => s + k.commit.removed, 0),
   count: kept.length, threads: roots.size, pending: pendingGroups.size, deployed: !!deployed, commits: kept.slice(0, UNRELEASED_LIMIT).map(({ commit: c, group }) => ({ hash: c.short, subject: c.subject.slice(0, 240), added: c.added, removed: c.removed, at: Number(c.at) || 0, ...(branchOf.has(group) ? { branch: branchOf.get(group)! } : {}) })),
  };
 })();
 if (projectCache.size >= 20) projectCache.delete(projectCache.keys().next().value!);
 projectCache.set(key, value);
 value.then(r => { if (!r) projectCache.delete(key); }, () => projectCache.delete(key));
 return value;
}

/** Full ref of the base branch on GitHub, found the same way as for the published block. */
export async function publishedBaseRef(root: string, deadline: number): Promise<string | undefined> {
 const upstream = await resolveRef(root, "@{upstream}", deadline);
 return (await readPublished(root, upstream || await resolveRef(root, "refs/remotes/origin/HEAD", deadline), deadline))?.ref;
}

export async function gitChanges(cwd: string, options: Options = {}): Promise<GitChanges> {
 const started = Date.now();
 const deadline = started + (options.timeoutMs ?? 10000);
 const limit = options.untrackedLimit ?? UNTRACKED_FILE_LIMIT;
 const inside = await git(cwd, ["rev-parse", "--is-inside-work-tree"], deadline);
 if (!inside.ok || inside.out.trim() !== "true") return { kind: "not-git" };
 const root = (await git(cwd, ["rev-parse", "--show-toplevel"], deadline)).out.trim() || cwd;
 const head = await git(root, ["rev-parse", "--verify", "-q", "HEAD"], deadline);
 const hasHead = head.ok && !!head.out.trim();
 const symbolic = await git(root, ["symbolic-ref", "--short", "-q", "HEAD"], deadline);
 const branch = symbolic.ok && symbolic.out.trim() ? symbolic.out.trim() : hasHead ? head.out.trim().slice(0, 7) : "HEAD";

 // Base: the fork point with the branch on the server; without one, with origin's default branch; else HEAD.
 let base: "upstream" | "merge-base" | "head" = "head", baseRef: string | null = null, baseSha = hasHead ? head.out.trim() : EMPTY_TREE;
 let compareRef = "";
 if (hasHead) {
  const upstream = await resolveRef(root, "@{upstream}", deadline);
  compareRef = upstream || await resolveRef(root, "refs/remotes/origin/HEAD", deadline);
  const target = compareRef ? { ref: compareRef, kind: upstream ? "upstream" as const : "merge-base" as const } : null;
  if (target) {
   const mb = await git(root, ["merge-base", "HEAD", target.ref], deadline);
   if (mb.ok && mb.out.trim()) { base = target.kind; baseRef = target.ref.replace(/^refs\/(remotes|heads)\//, ""); baseSha = mb.out.trim(); }
  }
 }

 // Final state of the working folder (index + work tree) against the base: a file changed in a commit and again on disk counts once.
 const [total, uncommitted, untrackedList, commits, history, publishedBase, ahead] = await Promise.all([
  git(root, ["diff", "--numstat", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", baseSha], deadline),
  hasHead ? git(root, ["diff", "--numstat", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", "HEAD"], deadline) : Promise.resolve({ ok: true, out: "" }),
  git(root, ["ls-files", "--others", "--exclude-standard", "-z"], deadline),
  hasHead && baseSha !== head.out.trim() ? git(root, ["rev-list", "--count", baseSha + "..HEAD"], deadline) : Promise.resolve({ ok: true, out: "0" }),
  hasHead ? git(root, ["log", "--no-show-signature", "--no-notes", "--encoding=UTF-8", "-z", "-n", "20", "--format=%h%x00%s", head.out.trim(), "--"], deadline) : Promise.resolve({ ok: true, out: "" }),
  readPublished(root, compareRef, deadline),
  hasHead && baseSha !== head.out.trim() ? git(root, ["log", "--no-show-signature", "--no-notes", "--encoding=UTF-8", "-z", "-n", "3", "--format=%h%x00%s", baseSha + "..HEAD", "--"], deadline) : Promise.resolve({ ok: true, out: "" }),
 ]);
 if (!total.ok || !untrackedList.ok) return { kind: "error", message: Date.now() >= deadline ? "git did not answer in time" : "git diff failed" };
 const recentCommits: GitCommit[] = [];
 if (history.ok) {
  recentCommits.push(...parseLog(history.out));
 }
 const tracked = parseNumstat(total.out);
 const local = parseNumstat(uncommitted.out);
 const untracked = untrackedList.out.split("\0").filter(Boolean);
 const truncated = untracked.length > limit;
 const counted = untracked.slice(0, limit);
 const lines = await Promise.all(counted.map(p => untrackedLines(join(root, p))));
 const newLines = lines.reduce<number>((s, n) => s + (n ?? 0), 0);
 const t = sum(tracked), u = sum(local);
 const files = new Set([...tracked.keys(), ...counted]).size;
 const own = ahead.ok ? parseLog(ahead.out) : [];
 // shortcut: counts are from the thread's own base; if the base branch is another ref than that base (local upstream), they are unknown.
 const sameBase = !!publishedBase && publishedBase.ref === compareRef && base !== "head";
 const count = (ignoreMark: boolean) => publishedBase && options.branches && hasHead
  ? projectUnreleased(root, publishedBase.ref, options.branches, { name: symbolic.ok && symbolic.out.trim() ? symbolic.out.trim() : "HEAD", sha: head.out.trim() }, deadline, ignoreMark)
  : null;
 // Without a mark both calls have the same cache key and are one computation.
 const [project, work] = await Promise.all([count(false), count(true)]);
 const published: PublishedGit | undefined = publishedBase && (project ? {
  ref: publishedBase.ref.slice(remoteRefPrefix.length),
  added: project.added, removed: project.removed,
  commits: project.count ? project.commits : publishedBase.commits, unreleased: project.count > 0,
  project: { commits: project.count, threads: project.threads, ...(project.deployed ? { pending: project.pending } : {}) },
  ...(project.deployed && work?.count ? { threads: { commits: work.count, threads: work.threads, added: work.added, removed: work.removed, list: work.commits } } : {}),
 } : {
  ref: publishedBase.ref.slice(remoteRefPrefix.length),
  added: sameBase ? t.added + newLines : null, removed: sameBase ? t.removed : null,
  commits: own.length ? own : publishedBase.commits, unreleased: own.length > 0 || files > 0,
 });
 return {
  kind: "ok", branch, base, baseRef,
  added: t.added + newLines, removed: t.removed, files,
  uncommitted: { added: u.added + newLines, removed: u.removed, files: new Set([...local.keys(), ...counted]).size },
  unpushedCommits: Number(commits.out.trim()) || 0,
  recentCommits: history.ok ? recentCommits : undefined, published,
  truncated,
  elapsedMs: Date.now() - started,
  top: topFiles(tracked, counted.map((p, i) => [p, lines[i] ?? null] as [string, number | null])),
 };
}
