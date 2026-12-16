// One commit for the right panel: its message, where it is now and the changed files with their patches.
// Runs on the environment's host, read-only.
import { DEPLOYED_REF, git, githubRepo, parseNumstat, publishedBaseRef } from "./git-stats.ts";
import { serverInfo } from "./deploy-check.ts";

export type CommitFile = { path: string; added: number | null; removed: number | null; patch: string | null };
// github/server: whether the base branch on GitHub and the server have the commit; null when unknown. more: files left out of the list.
export type CommitDetails = { hash: string; short: string; author: string; at: number; subject: string; body: string; added: number; removed: number; github: boolean | null; server: boolean | null; repository: string | null; files: CommitFile[]; more: number };
export const FILE_LIMIT = 200, FILE_PATCH_LIMIT = 100_000, PATCH_LIMIT = 600_000;

/** `log -p` output of one commit -> one patch per file, in git's order. Content lines never start with "diff --git". */
export const splitPatch = (out: string): string[] => out.split(/^(?=diff --git )/m).filter(p => p.startsWith("diff --git "));

/** The commit, or null when the repository does not have it. A merge shows what it brought into its first parent. */
export async function commitDetails(path: string, hash: string): Promise<CommitDetails | null> {
 if (!/^[0-9a-f]{4,64}$/.test(hash)) return null;
 const deadline = Date.now() + 10000;
 const head = await git(path, ["log", "-1", "--no-show-signature", "--no-notes", "--encoding=UTF-8", "-z", "--format=%H%x00%h%x00%an%x00%at%x00%s%x00%b", hash + "^{commit}", "--"], deadline);
 if (!head.ok || !head.out) return null;
 const [full, short, author, at, subject, body] = head.out.split("\0") as [string, string, string, string, string, string];
 const top = (await git(path, ["rev-parse", "--show-toplevel"], deadline)).out.trim() || path;
 const shown = ["log", "-1", "-m", "--first-parent", "--no-show-signature", "--no-notes", "--format=", "--no-renames", "--no-ext-diff", "--no-textconv"];
 const [stat, patch, baseRef, server, origin] = await Promise.all([
  git(top, [...shown, "--numstat", "-z", full, "--"], deadline),
  git(top, [...shown, "-p", full, "--"], deadline),
  publishedBaseRef(top, deadline),
  serverInfo(top).catch(() => undefined),
  git(top, ["remote", "get-url", "origin"], deadline),
 ]);
 if (!stat.ok || !patch.ok) throw new Error("git did not answer in time");
 const has = async (rev: string) => (await git(top, ["merge-base", "--is-ancestor", full, rev], deadline)).ok;
 const counts = [...parseNumstat(stat.out)], patches = splitPatch(patch.out);
 let room = PATCH_LIMIT;
 const files = counts.slice(0, FILE_LIMIT).map(([file, v], i): CommitFile => {
  // git lists the same files in the same order in both outputs; if it ever does not, the patches are left out rather than mixed up.
  const text = patches.length === counts.length ? patches[i]! : null;
  const fits = text !== null && v.added !== null && text.length <= FILE_PATCH_LIMIT && text.length <= room;
  if (fits) room -= text.length;
  return { path: file, ...v, patch: fits ? text : null };
 });
 const sum = (k: "added" | "removed") => counts.reduce((n, [, v]) => n + (v[k] ?? 0), 0);
 return {
  hash: full, short, author: author.slice(0, 240), at: Number(at) * 1000, subject: subject.slice(0, 1000), body: body.trim().slice(0, 20_000), added: sum("added"), removed: sum("removed"),
  github: baseRef ? await has(baseRef) : null,
  server: server?.hash && !server.error && server.checkedAt !== null ? await has(DEPLOYED_REF) : null,
  repository: origin.ok ? githubRepo(origin.out) : null, files, more: counts.length - files.length,
 };
}
