import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, unlinkSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitChanges, parseNumstat } from "./git-stats.ts";

const roots: string[] = [];
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).toString();
const lines = (n: number, prefix = "line") => Array.from({ length: n }, (_, i) => `${prefix} ${i + 1}\n`).join("");

/** A clone of a bare "server" repo with a.txt (10 lines) and b.txt (5 lines) pushed. */
function repo(): string {
 const root = mkdtempSync(join(tmpdir(), "tm-git-test-"));
 roots.push(root);
 const server = join(root, "server.git"), work = join(root, "work");
 sh(root, "init", "-q", "--bare", "-b", "main", server);
 sh(root, "clone", "-q", server, work);
 sh(work, "checkout", "-q", "-b", "main");
 writeFileSync(join(work, "a.txt"), lines(10));
 writeFileSync(join(work, "b.txt"), lines(5));
 writeFileSync(join(work, ".gitignore"), "ignored.log\n");
 sh(work, "add", ".");
 sh(work, "commit", "-q", "-m", "init");
 sh(work, "push", "-q", "-u", "origin", "main");
 return work;
}
test.after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

const ok = async (cwd: string) => { const r = await gitChanges(cwd); assert.equal(r.kind, "ok"); return r as Extract<typeof r, { kind: "ok" }>; };

test("clean repository has no changes", async () => {
 const r = await ok(repo());
 assert.deepEqual([r.added, r.removed, r.files, r.unpushedCommits, r.base], [0, 0, 0, 0, "upstream"]);
 assert.equal(r.branch, "main");
});

test("edit in a tracked file: 2 lines changed, 1 added", async () => {
 const w = repo();
 writeFileSync(join(w, "a.txt"), lines(10).replace("line 2\n", "two\n").replace("line 5\n", "five\n") + "extra\n");
 const r = await ok(w);
 assert.deepEqual([r.added, r.removed, r.files], [3, 2, 1]);
 assert.deepEqual(r.uncommitted, { added: 3, removed: 2, files: 1 });
});

test("new untracked text file counts its lines; ignored files do not count", async () => {
 const w = repo();
 writeFileSync(join(w, "new.md"), lines(7));
 writeFileSync(join(w, "tail.md"), "one\ntwo");
 writeFileSync(join(w, "ignored.log"), lines(50));
 const r = await ok(w);
 assert.deepEqual([r.added, r.removed, r.files], [9, 0, 2]);
});

test("binary and oversized untracked files count only as files", async () => {
 const w = repo();
 writeFileSync(join(w, "pic.bin"), Buffer.from([0, 1, 2, 3, 0, 10, 10]));
 writeFileSync(join(w, "big.txt"), lines(120000));
 const r = await ok(w);
 assert.deepEqual([r.added, r.removed, r.files], [0, 0, 2]);
});

test("deleted file counts its removed lines", async () => {
 const w = repo();
 unlinkSync(join(w, "b.txt"));
 const r = await ok(w);
 assert.deepEqual([r.added, r.removed, r.files], [0, 5, 1]);
});

test("staged change is counted", async () => {
 const w = repo();
 writeFileSync(join(w, "b.txt"), lines(5) + lines(3, "more"));
 sh(w, "add", "b.txt");
 const r = await ok(w);
 assert.deepEqual([r.added, r.removed, r.files], [3, 0, 1]);
});

test("unpushed commit plus uncommitted edit of the same file is counted once", async () => {
 const w = repo();
 writeFileSync(join(w, "a.txt"), lines(10) + lines(4, "c"));
 sh(w, "commit", "-q", "-am", "four more");
 // Rewrite two of the committed lines on disk: final state vs server = +4 lines (2 of them edited), 0 removed.
 writeFileSync(join(w, "a.txt"), lines(10) + "c 1\nc 2\nX\nY\n");
 const r = await ok(w);
 assert.equal(r.unpushedCommits, 1);
 assert.deepEqual([r.added, r.removed, r.files], [4, 0, 1]);
 assert.deepEqual(r.uncommitted, { added: 2, removed: 2, files: 1 });
});

test("no upstream: falls back to the merge-base with origin/HEAD", async () => {
 const w = repo();
 sh(w, "remote", "set-head", "origin", "main");
 sh(w, "checkout", "-q", "-b", "feature");
 writeFileSync(join(w, "c.txt"), lines(6));
 sh(w, "add", "c.txt");
 sh(w, "commit", "-q", "-m", "feature");
 writeFileSync(join(w, "b.txt"), lines(4));
 const r = await ok(w);
 assert.equal(r.base, "merge-base");
 assert.equal(r.branch, "feature");
 assert.equal(r.unpushedCommits, 1);
 assert.deepEqual([r.added, r.removed, r.files], [6, 1, 2]);
});

test("no upstream and no remote: only uncommitted work counts", async () => {
 const root = mkdtempSync(join(tmpdir(), "tm-git-test-")); roots.push(root);
 sh(root, "init", "-q", "-b", "main");
 writeFileSync(join(root, "a.txt"), lines(3));
 sh(root, "add", "."); sh(root, "commit", "-q", "-m", "x");
 writeFileSync(join(root, "a.txt"), lines(4));
 const r = await ok(root);
 assert.equal(r.base, "head");
 assert.deepEqual([r.added, r.removed, r.files, r.unpushedCommits], [1, 0, 1, 0]);
});

test("a folder outside git is reported as not a repository", async () => {
 const root = mkdtempSync(join(tmpdir(), "tm-nogit-")); roots.push(root);
 mkdirSync(join(root, "x"));
 assert.deepEqual(await gitChanges(join(root, "x")), { kind: "not-git" });
});

test("untracked limit marks the result truncated", async () => {
 const w = repo();
 for (let i = 0; i < 5; i++) writeFileSync(join(w, `n${i}.txt`), "a\n");
 const r = await gitChanges(w, { untrackedLimit: 3 });
 assert.equal(r.kind === "ok" && r.truncated, true);
 assert.equal(r.kind === "ok" && r.added, 3);
});

test("numstat parser keeps binary files without line counts", () => {
 const m = parseNumstat("3\t1\ta.txt\0-\t-\tpic.png\0");
 assert.deepEqual(m.get("a.txt"), { added: 3, removed: 1 });
 assert.deepEqual(m.get("pic.png"), { added: null, removed: null });
});

import { topFiles } from "./git-stats.ts";

test("top files: most changed lines first, binary last, at most five", () => {
 const tracked = new Map<string, { added: number | null; removed: number | null }>([["a.ts", { added: 3, removed: 1 }], ["b.ts", { added: 40, removed: 2 }], ["pic.png", { added: null, removed: null }], ["c.ts", { added: 0, removed: 9 }]]);
 const top = topFiles(tracked, [["new.md", 12], ["blob.bin", null], ["x.md", 1]]);
 assert.deepEqual(top.map(f => f.path), ["b.ts", "new.md", "c.ts", "a.ts", "x.md"]);
 assert.deepEqual(top[1], { path: "new.md", added: 12, removed: 0 });
 assert.equal(topFiles(tracked, [], 2).length, 2);
});

test("gitChanges reports the top files of an edited repository", async () => {
 const w = repo();
 writeFileSync(join(w, "a.txt"), lines(10) + "x\ny\n");
 writeFileSync(join(w, "note.md"), lines(3));
 const r = await ok(w);
 assert.deepEqual(r.top?.map(f => [f.path, f.added, f.removed]), [["note.md", 3, 0], ["a.txt", 2, 0]]);
});

test("recent branch commits preserve subjects and include pushed and local commits", async () => {
 const w = repo();
 sh(w, "commit", "-q", "--allow-empty", "-m", "Обновить вкладку Git");
 const r = await ok(w);
 assert.equal(r.unpushedCommits, 1);
 assert.deepEqual(r.recentCommits, [
  { hash: sh(w, "rev-parse", "--short", "HEAD").trim(), subject: "Обновить вкладку Git" },
  { hash: sh(w, "rev-parse", "--short", "HEAD^").trim(), subject: "init" },
 ]);
});

test("recent history is bounded and an unborn branch reports no commits", async () => {
 const root = mkdtempSync(join(tmpdir(), "tm-unborn-test-"));
 roots.push(root);
 sh(root, "init", "-q", "-b", "empty");
 assert.deepEqual((await ok(root)).recentCommits, []);
 for (let i = 1; i <= 21; i++) sh(root, "commit", "-q", "--allow-empty", "-m", "commit " + i);
 const history = (await ok(root)).recentCommits;
 assert.equal(history?.length, 20);
 assert.equal(history?.[0]?.subject, "commit 21");
 assert.equal(history?.at(-1)?.subject, "commit 2");
});

const tip = (w: string, rev: string) => sh(w, "rev-parse", "--short", rev).trim();

test("thread branch with nothing on top of the base shows +0 -0 and the latest published commits", async () => {
 const w = repo();
 sh(w, "checkout", "-q", "-b", "bb/work", "--track", "origin/main");
 const r = await ok(w);
 assert.deepEqual(r.published, { ref: "origin/main", added: 0, removed: 0, unreleased: false, commits: [{ hash: tip(w, "origin/main"), subject: "init" }] });
});

test("own commits and a local edit are counted against the base; after publishing the counts return to zero", async () => {
 const w = repo();
 sh(w, "checkout", "-q", "-b", "bb/work", "--track", "origin/main");
 writeFileSync(join(w, "a.txt"), lines(10).replace("line 2\n", "rewritten\n") + "one\ntwo\n");
 sh(w, "commit", "-q", "-am", "bug: Переписать строку");
 writeFileSync(join(w, "c.txt"), "new\n");
 sh(w, "add", "c.txt");
 sh(w, "commit", "-q", "-m", "фича: Добавить файл");
 unlinkSync(join(w, "b.txt"));
 const mb = sh(w, "merge-base", "HEAD", "origin/main").trim();
 const stat = sh(w, "diff", "--shortstat", mb);
 const r = await ok(w);
 assert.deepEqual([r.published?.added, r.published?.removed, r.published?.unreleased], [Number(/(\d+) insertion/.exec(stat)![1]), Number(/(\d+) deletion/.exec(stat)![1]), true]);
 assert.deepEqual(r.published?.commits.map(c => c.subject), ["фича: Добавить файл", "bug: Переписать строку"]);

 sh(w, "commit", "-q", "-am", "docs: Удалить файл");
 sh(w, "push", "-q", "origin", "HEAD:main");
 sh(w, "fetch", "-q", "origin");
 const after = await ok(w);
 assert.deepEqual([after.published?.added, after.published?.removed, after.published?.unreleased], [0, 0, false]);
 assert.deepEqual(after.published?.commits.map(c => c.subject), ["docs: Удалить файл", "фича: Добавить файл", "bug: Переписать строку"]);
});

test("published default works without an upstream or symbolic origin/HEAD; its counts are unknown", async () => {
 const w = repo();
 sh(w, "checkout", "-q", "-b", "local-only");
 const r = await ok(w);
 assert.equal(r.published?.ref, "origin/main");
 assert.deepEqual([r.published?.added, r.published?.removed, r.published?.commits.length], [null, null, 1]);
});

test("a shallow clone still shows the published tip and zero counts", async () => {
 const w = repo();
 sh(w, "commit", "-q", "--allow-empty", "-m", "tip");
 sh(w, "push", "-q", "origin", "main");
 const origin = sh(w, "remote", "get-url", "origin").trim();
 const root = mkdtempSync(join(tmpdir(), "tm-shallow-test-"));
 roots.push(root);
 sh(root, "clone", "-q", "--depth", "1", `file://${origin}`, "shallow");
 const r = await ok(join(root, "shallow"));
 assert.equal(r.published?.commits[0]?.subject, "tip");
 assert.deepEqual([r.published?.added, r.published?.removed], [0, 0]);
});

import { loadProjectThreads, nameThreads, projectBranches, type ThreadRow } from "./git-stats.ts";

/** Base repo plus two thread worktrees on bb/one and bb/two, as bb lays them out. */
function project() {
 const w = repo();
 const add = (branch: string) => {
  const dir = w + "-" + branch.replace("/", "-");
  sh(w, "worktree", "add", "-q", "--track", "-b", branch, dir, "origin/main");
  return dir;
 };
 const one = add("bb/one"), two = add("bb/two");
 writeFileSync(join(one, "one.txt"), lines(4));
 sh(one, "add", "one.txt"); sh(one, "commit", "-q", "-m", "фича: Первый тред");
 writeFileSync(join(two, "a.txt"), lines(10).replace("line 3\n", "three\n"));
 sh(two, "commit", "-q", "-am", "bug: Второй тред");
 writeFileSync(join(two, "two.txt"), lines(2));
 sh(two, "add", "two.txt"); sh(two, "commit", "-q", "-m", "ui: Второй тред ещё");
 return { w, one, two };
}
// Test commits share one second, so the order among them is not fixed: compare subjects as a set.
const two_roots = [{ name: "bb/one", root: "t1" }, { name: "bb/two", root: "t2" }];
const view = (r: Awaited<ReturnType<typeof ok>>) => ({ ...r.published, commits: r.published?.commits.map(c => c.subject).sort() });

test("project block: two thread worktrees show the same counts, label and commits", async () => {
 const { one, two } = project();
 writeFileSync(join(one, "draft.md"), lines(50)); // uncommitted work stays out of the project block
 const branches = [{ name: "bb/one", root: "t1" }, { name: "bb/two", root: "t2" }];
 const a = await gitChanges(one, { branches }), b = await gitChanges(two, { branches });
 assert.ok(a.kind === "ok" && b.kind === "ok");
 assert.deepEqual(view(a), view(b));
 const own = a.published!.commits;
 assert.deepEqual(own.map(c => [c.subject, c.added, c.removed]).sort(), [["bug: Второй тред", 1, 1], ["ui: Второй тред ещё", 2, 0], ["фича: Первый тред", 4, 0]]);
 assert.deepEqual(view(a), { ref: "origin/main", added: 4 + 1 + 2, removed: 1, unreleased: true, project: { commits: 3, threads: 2 }, commits: ["bug: Второй тред", "ui: Второй тред ещё", "фича: Первый тред"] });
});

test("project block: a commit released under another hash is not counted", async () => {
 const { w, one, two } = project();
 sh(w, "cherry-pick", sh(two, "rev-parse", "HEAD~1").trim());
 sh(w, "push", "-q", "origin", "main");
 const r = await gitChanges(one, { branches: two_roots });
 assert.ok(r.kind === "ok");
 assert.deepEqual(view(r), { ref: "origin/main", added: 4 + 2, removed: 0, unreleased: true, project: { commits: 2, threads: 2 }, commits: ["ui: Второй тред ещё", "фича: Первый тред"] });
});

test("project block: a branch released as one squashed commit is not counted", async () => {
 const { w, one } = project();
 sh(w, "merge", "-q", "--squash", "bb/two");
 sh(w, "commit", "-q", "-m", "фича: Второй тред одним коммитом");
 sh(w, "push", "-q", "origin", "main");
 const r = await gitChanges(one, { branches: two_roots });
 assert.ok(r.kind === "ok");
 assert.deepEqual(view(r), { ref: "origin/main", added: 4, removed: 0, unreleased: true, project: { commits: 1, threads: 1 }, commits: ["фича: Первый тред"] });
});

test("project block: a branch that conflicts with the base keeps its commits", async () => {
 const { w, one } = project();
 writeFileSync(join(w, "a.txt"), lines(10).replace("line 3\n", "another three\n"));
 sh(w, "commit", "-q", "-am", "bug: То же место иначе");
 sh(w, "push", "-q", "origin", "main");
 const r = await gitChanges(one, { branches: two_roots });
 assert.ok(r.kind === "ok");
 assert.deepEqual(r.published?.project, { commits: 3, threads: 2 });
});

test("project block: after both branches are merged into the base it is +0 -0 with the latest published commits", async () => {
 const { w, one } = project();
 sh(w, "merge", "-q", "--no-edit", "--no-ff", "bb/one");
 sh(w, "merge", "-q", "--no-edit", "--no-ff", "bb/two");
 sh(w, "push", "-q", "origin", "main");
 const r = await gitChanges(one, { branches: two_roots });
 assert.ok(r.kind === "ok");
 assert.deepEqual([r.published?.added, r.published?.removed, r.published?.unreleased, r.published?.project], [0, 0, false, { commits: 0, threads: 0 }]);
 assert.deepEqual(r.published?.commits, parseLogShort(w));
});
const parseLogShort = (w: string) => sh(w, "log", "--first-parent", "-n", "3", "--format=%h%x09%s", "origin/main").trim().split("\n").map(l => { const [hash, subject] = l.split("\t"); return { hash: hash!, subject: subject! }; });

test("project branches: archived threads and threads without a branch are left out", async () => {
 assert.deepEqual(projectBranches([
  { id: "t1", archivedAt: null, environmentBranchName: "bb/one" },
  { id: "t2", archivedAt: 1700000000000, environmentBranchName: "bb/two" },
  { id: "t3", archivedAt: null, environmentBranchName: null },
  { id: "t1", archivedAt: null, environmentBranchName: "bb/one" },
 ]), [{ name: "bb/one", root: "t1" }]);
 const { one } = project();
 const r = await gitChanges(one, { branches: [{ name: "bb/one", root: "t1" }, { name: "bb/missing", root: "t3" }] });
 assert.deepEqual(r.kind === "ok" && r.published?.project, { commits: 1, threads: 1 });
});

test("project branches: an unreadable thread list falls back to the thread's own branch", async () => {
 assert.equal(await loadProjectThreads(async () => { throw new Error("no access"); }), undefined);
 const pages: number[] = [];
 const all = await loadProjectThreads(async offset => { pages.push(offset); return offset === 0 ? Array.from({ length: 200 }, (_, i) => ({ id: "t" + i, archivedAt: null, environmentBranchName: "bb/" + i })) : [{ id: "last", archivedAt: null, environmentBranchName: "bb/last" }]; });
 assert.deepEqual([pages, all?.length, all?.at(-1)], [[0, 200], 201, { id: "last", archivedAt: null, environmentBranchName: "bb/last" }]);
 const { one } = project();
 writeFileSync(join(one, "draft.md"), lines(5));
 const r = await gitChanges(one, { branches: undefined });
 assert.ok(r.kind === "ok");
 assert.equal(r.published?.project, undefined);
 assert.deepEqual([r.published?.added, r.published?.removed, r.published?.unreleased, r.published?.commits.map(c => c.subject)], [9, 0, true, ["фича: Первый тред"]]);
});

const shAt = (cwd: string, date: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_AUTHOR_DATE: date } }).toString();

test("project block: the same change in two branches under different hashes and subjects counts once", async () => {
 const { w, one, two } = project();
 const kid = w + "-bb-kid";
 sh(w, "worktree", "add", "-q", "--track", "-b", "bb/kid", kid, "origin/main");
 writeFileSync(join(kid, "kid.txt"), lines(3));
 sh(kid, "add", "kid.txt"); sh(kid, "commit", "-q", "-m", "фича: Исполнитель");
 // The parent thread takes the same change with its own subject (patch-id matches, subject does not).
 writeFileSync(join(two, "kid.txt"), lines(3));
 sh(two, "add", "kid.txt"); sh(two, "commit", "-q", "-m", "фича: Перенос от исполнителя");
 const branches = [...two_roots, { name: "bb/kid", root: "t2" }];
 const r = await gitChanges(one, { branches });
 assert.ok(r.kind === "ok");
 assert.deepEqual([r.published?.added, r.published?.removed, r.published?.project], [4 + 1 + 2 + 3, 1, { commits: 4, threads: 2 }]);
});

test("project block: a base commit with the same author time and subject but another patch counts as released", async () => {
 const { w, one } = project();
 const at = sh(one, "log", "-1", "--format=%ad", "--date=raw").trim();
 // Released after a conflict was resolved: the content differs, author time and subject are kept.
 writeFileSync(join(w, "one.txt"), lines(5));
 sh(w, "add", "one.txt"); shAt(w, at, "commit", "-q", "-m", "фича: Первый тред");
 sh(w, "push", "-q", "origin", "main");
 const r = await gitChanges(one, { branches: two_roots });
 assert.ok(r.kind === "ok");
 assert.deepEqual(view(r), { ref: "origin/main", added: 1 + 2, removed: 1, unreleased: true, project: { commits: 2, threads: 1 }, commits: ["bug: Второй тред", "ui: Второй тред ещё"] });
});

test("project block: the label counts top-level threads, not branches", async () => {
 assert.deepEqual(projectBranches([
  { id: "root", parentThreadId: null, archivedAt: null, environmentBranchName: "bb/root" },
  { id: "kid", parentThreadId: "root", archivedAt: null, environmentBranchName: "bb/kid" },
  { id: "grandkid", parentThreadId: "kid", archivedAt: null, environmentBranchName: "bb/grandkid" },
  { id: "orphan", parentThreadId: "archived-parent", archivedAt: null, environmentBranchName: "bb/orphan" },
 ]), [{ name: "bb/root", root: "root" }, { name: "bb/kid", root: "root" }, { name: "bb/grandkid", root: "root" }, { name: "bb/orphan", root: "orphan" }]);
 const { one } = project();
 const same = await gitChanges(one, { branches: [{ name: "bb/one", root: "general" }, { name: "bb/two", root: "general" }] });
 assert.deepEqual(same.kind === "ok" && same.published?.project, { commits: 3, threads: 1 });
 // One branch shared by two top-level threads counts for each of them.
 const shared = await gitChanges(one, { branches: [{ name: "bb/one", root: "a" }, { name: "bb/one", root: "b" }, { name: "bb/two", root: "a" }] });
 assert.deepEqual(shared.kind === "ok" && shared.published?.project, { commits: 3, threads: 2 });
});

test("deploy mark behind the base: only base commits after it count, thread branches do not", async () => {
 const { w, one } = project();
 sh(w, "update-ref", "refs/bb/deployed", "origin/main");
 sh(w, "merge", "-q", "--no-edit", "--no-ff", "bb/one");
 writeFileSync(join(w, "hotfix.txt"), lines(2));
 sh(w, "add", "hotfix.txt"); sh(w, "commit", "-q", "-m", "bug: Срочная правка");
 sh(w, "push", "-q", "origin", "main");
 // bb/one is now on GitHub but not deployed; the hotfix has no thread branch at all; bb/two is still only a thread branch.
 const r = await gitChanges(one, { branches: two_roots });
 assert.ok(r.kind === "ok");
 const { commits, threads, ...counts } = view(r);
 // What bb/two has on top of the base is shown apart and is not part of the counts.
 assert.deepEqual({ ...threads, list: threads?.list.map(c => c.subject).sort() }, { commits: 2, threads: 1, added: 1 + 2, removed: 1, list: ["bug: Второй тред", "ui: Второй тред ещё"] });
 assert.deepEqual(counts, { ref: "origin/main", added: 4 + 2, removed: 0, unreleased: true, project: { commits: 2, threads: 0, pending: 2 } });
 // The whole list, and its lines add up to the counts above.
 assert.deepEqual(commits, ["bug: Срочная правка", "фича: Первый тред"]);
 const listed = r.published!.commits;
 assert.deepEqual([listed.reduce((n, c) => n + c.added!, 0), listed.reduce((n, c) => n + c.removed!, 0)], [counts.added, counts.removed]);
});

test("deploy mark equal to the base and empty thread branches: +0 -0, all deployed", async () => {
 const w = repo();
 sh(w, "worktree", "add", "-q", "--track", "-b", "bb/one", w + "-bb-one", "origin/main");
 sh(w, "update-ref", "refs/bb/deployed", "origin/main");
 const r = await gitChanges(w + "-bb-one", { branches: [{ name: "bb/one", root: "t1" }] });
 assert.ok(r.kind === "ok");
 assert.deepEqual([r.published?.added, r.published?.removed, r.published?.unreleased, r.published?.project], [0, 0, false, { commits: 0, threads: 0, pending: 0 }]);
 assert.deepEqual(r.published?.commits, parseLogShort(w));
});

test("a commit is named after the thread it was made in, not the one it was merged into", async () => {
 const { w, one, two } = project();
 sh(w, "update-ref", "refs/bb/deployed", "origin/main");
 sh(one, "merge", "-q", "--no-edit", "bb/two");
 const threads: ThreadRow[] = [
  { id: "r", parentThreadId: "t2", environmentBranchName: "bb/two", title: "Ревью", createdAt: 1 },
  { id: "t2", environmentBranchName: "bb/two", title: "Второй", createdAt: 2 },
  { id: "t1", environmentBranchName: "bb/one", title: null, titleFallback: "Первый", createdAt: 1 },
 ];
 const read = async () => {
  const r = nameThreads(await gitChanges(one, { branches: projectBranches(threads) }), threads);
  assert.ok(r.kind === "ok");
  return r.published?.threads?.list.map(c => [c.subject, c.thread]).sort();
 };
 const expected = [["bug: Второй тред", "Второй"], ["ui: Второй тред ещё", "Второй"], ["фича: Первый тред", "Первый"]];
 assert.deepEqual(await read(), expected);
 // Without the line in the reflog: the branch with the fewest commits that holds it.
 sh(two, "reflog", "expire", "--expire=now", "refs/heads/bb/two");
 sh(two, "commit", "-q", "--allow-empty", "-m", "пусто");
 assert.deepEqual((await read())?.filter(([s]) => s !== "пусто"), expected);
 // Made in a child thread: no name.
 threads[1]!.parentThreadId = "t1"; threads[0]!.parentThreadId = "t1";
 assert.deepEqual((await read())?.filter(([s]) => s !== "пусто"), [["bug: Второй тред", undefined], ["ui: Второй тред ещё", undefined], ["фича: Первый тред", "Первый"]]);
});

test("no deploy mark: counts against the base branch as before", async () => {
 const { w, one } = project();
 // With a mark equal to the base the thread branches do not count; removing it must not reuse that cached answer.
 sh(w, "update-ref", "refs/bb/deployed", "origin/main");
 const marked = await gitChanges(one, { branches: two_roots });
 assert.deepEqual(marked.kind === "ok" && [marked.published?.unreleased, marked.published?.project], [false, { commits: 0, threads: 0, pending: 0 }]);
 assert.deepEqual(marked.kind === "ok" && [marked.published?.threads?.commits, marked.published?.threads?.threads], [3, 2], "the thread work is still shown");
 sh(w, "update-ref", "-d", "refs/bb/deployed");
 const r = await gitChanges(one, { branches: two_roots });
 assert.deepEqual(r.kind === "ok" && r.published?.project, { commits: 3, threads: 2 });
 assert.equal(r.kind === "ok" && r.published?.threads, undefined, "without a mark the same commits are the unreleased ones");
});

test("a deploy mark that is not an ancestor of the base or not a commit is ignored", async () => {
 const { w, one, two } = project();
 sh(w, "update-ref", "refs/bb/deployed", sh(two, "rev-parse", "HEAD").trim());
 const off = await gitChanges(one, { branches: two_roots });
 assert.deepEqual(off.kind === "ok" && off.published?.project, { commits: 3, threads: 2 });
 sh(w, "update-ref", "refs/bb/deployed", sh(w, "rev-parse", "origin/main^{tree}").trim());
 const tree = await gitChanges(one, { branches: two_roots });
 assert.deepEqual(tree.kind === "ok" && tree.published?.project, { commits: 3, threads: 2 });
});

test("github page from origin: https and git@, with and without .git; any other host gives none", async () => {
 const { githubRepo } = await import("./git-stats.ts");
 for (const url of ["https://github.com/acme/widgets.git", "https://github.com/acme/widgets", "https://github.com/acme/widgets/", "https://user:secret@github.com/acme/widgets.git",
  "git@github.com:acme/widgets.git", "git@github.com:acme/widgets", "ssh://git@github.com/acme/widgets.git", "HTTPS://GitHub.com/acme/widgets\n"])
  assert.equal(githubRepo(url), "https://github.com/acme/widgets", url);
 for (const url of ["https://gitlab.com/acme/widgets.git", "git@gitlab.com:acme/widgets.git", "https://github.com.evil.com/acme/widgets", "https://evil.com/github.com/acme/widgets",
  "/Volumes/repo/server.git", "https://github.com/acme", "https://github.com/../x", "https://github.com/a/b/c", "https://github.com/a b/c", ""])
  assert.equal(githubRepo(url), null, url);
});
