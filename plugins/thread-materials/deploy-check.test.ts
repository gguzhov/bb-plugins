import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AUTO_AFTER_PUSH_MS, AUTO_INTERVAL_MS, checkServer, serverInfo, sharedCommit } from "./deploy-check.ts";
import { gitChanges } from "./git-stats.ts";

const roots: string[] = [];
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).toString().trim();
test.after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

/** A clone with three pushed commits and a thread worktree on bb/one with one more commit. */
function project() {
 const root = mkdtempSync(join(tmpdir(), "tm-deploy-test-"));
 roots.push(root);
 const server = join(root, "server.git"), w = join(root, "work"), one = join(root, "one");
 sh(root, "init", "-q", "--bare", "-b", "main", server);
 sh(root, "clone", "-q", server, w);
 sh(w, "checkout", "-q", "-b", "main");
 for (const n of [1, 2, 3]) { writeFileSync(join(w, "f" + n + ".txt"), "x\n".repeat(n)); sh(w, "add", "."); sh(w, "commit", "-q", "-m", "commit " + n); }
 sh(w, "push", "-q", "-u", "origin", "main");
 sh(w, "remote", "set-head", "origin", "main");
 sh(w, "worktree", "add", "-q", "--track", "-b", "bb/one", one, "origin/main");
 writeFileSync(join(one, "one.txt"), "a\nb\n"); sh(one, "add", "one.txt"); sh(one, "commit", "-q", "-m", "фича: тред");
 return { w, one, sha: (rev: string) => sh(w, "rev-parse", rev) };
}
const mark = (w: string) => { try { return sh(w, "rev-parse", "-q", "--verify", "refs/bb/deployed"); } catch { return null; } };
const setCommand = (w: string, cmd: string) => sh(w, "config", "--local", "bb.deployedCommand", cmd);

test("success: the button runs the command, moves the mark and the block counts from it", async () => {
 const { w, one, sha } = project();
 const deployed = sha("origin/main~1");
 setCommand(w, "printf '%s\\nignored second line\\n' " + deployed.slice(0, 12));
 assert.deepEqual(await checkServer(one, "now"), { ran: true });
 assert.equal(mark(w), deployed);
 const info = await serverInfo(one);
 assert.deepEqual([info?.hash, info?.subject, info?.error, info?.checking, typeof info?.checkedAt], [deployed.slice(0, 7), "commit 2", null, false, "number"]);
 const r = await gitChanges(one, { branches: [{ name: "bb/one", root: "t1" }] });
 assert.deepEqual(r.kind === "ok" && r.published?.project, { commits: 2, threads: 1, pending: 1 });
});

for (const [name, cmd, reason] of [
 ["command fails", "echo oops >&2; exit 3", "failed"],
 ["command times out", "sleep 5", "timeout"],
 ["output is not a hash", "echo 'deployed fine'", "bad-output"],
 ["commit is not in the project", "echo deadbeefdeadbeef", "not-found"],
] as const) test("failure, " + name + ": the mark stays, the reason is short", async () => {
 const { w, one, sha } = project();
 sh(w, "update-ref", "refs/bb/deployed", sha("origin/main~2"));
 setCommand(w, cmd);
 assert.deepEqual(await checkServer(one, "now", { timeoutMs: 300 }), { ran: true });
 assert.equal(mark(w), sha("origin/main~2"));
 const info = await serverInfo(one);
 assert.deepEqual([info?.error, info?.hash, info?.checkedAt, info?.checking], [reason, sha("origin/main~2").slice(0, 7), null, false]);
});

test("failure, commit is not an ancestor of the base: the mark stays; a later success clears the reason", async () => {
 const { w, one, sha } = project();
 setCommand(w, "echo " + sha("bb/one"));
 assert.deepEqual(await checkServer(one, "now"), { ran: true });
 assert.equal(mark(w), null);
 assert.equal((await serverInfo(one))?.error, "not-ancestor");
 setCommand(w, "echo " + sha("origin/main"));
 await checkServer(one, "now");
 assert.deepEqual([(await serverInfo(one))?.error, mark(w)], [null, sha("origin/main")]);
});

test("no command in the local config: no check, no server line, the block is as before", async () => {
 const { w, one } = project();
 const before = await gitChanges(one, { branches: [{ name: "bb/one", root: "t1" }] });
 assert.deepEqual(await checkServer(one, "now"), { ran: false });
 assert.equal(await serverInfo(one), undefined);
 assert.equal(mark(w), null);
 assert.deepEqual(before.kind === "ok" && before.published?.project, { commits: 1, threads: 1 });
});

test("the command is read only from the repository's local config", async () => {
 const { w, one, sha } = project();
 const global = join(roots.at(-1)!, "global.gitconfig");
 writeFileSync(global, "[bb]\n\tdeployedCommand = echo " + sha("origin/main") + "\n");
 const saved = process.env.GIT_CONFIG_GLOBAL;
 process.env.GIT_CONFIG_GLOBAL = global;
 try {
  assert.deepEqual(await checkServer(one, "now"), { ran: false });
  assert.equal(mark(w), null);
 } finally {
  if (saved === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = saved;
 }
});

test("auto: once per project (shared by worktrees), at most every 10 minutes, sooner after the base branch moved", async () => {
 const { w, one, sha } = project();
 setCommand(w, "echo " + sha("origin/main"));
 const t0 = 1_000_000_000_000;
 assert.deepEqual(await checkServer(one, "auto", { now: t0 }), { ran: true });
 assert.deepEqual(await checkServer(w, "auto", { now: t0 + 1000 }), { ran: false }, "another worktree of the project shares the state");
 assert.deepEqual(await checkServer(one, "auto", { now: t0 + AUTO_INTERVAL_MS - 1 }), { ran: false });
 assert.deepEqual(await checkServer(one, "auto", { now: t0 + AUTO_INTERVAL_MS }), { ran: true });
 // A push moves the base: checked again after a minute, not before.
 writeFileSync(join(w, "f4.txt"), "4\n"); sh(w, "add", "f4.txt"); sh(w, "commit", "-q", "-m", "commit 4"); sh(w, "push", "-q", "origin", "main");
 const t1 = t0 + AUTO_INTERVAL_MS;
 assert.deepEqual(await checkServer(one, "auto", { now: t1 + AUTO_AFTER_PUSH_MS - 1 }), { ran: false });
 assert.deepEqual(await checkServer(one, "auto", { now: t1 + AUTO_AFTER_PUSH_MS }), { ran: true });
 assert.deepEqual(await checkServer(one, "auto", { now: t1 + AUTO_AFTER_PUSH_MS + 1000 }), { ran: false });
 // The button is not rate-limited; two presses at once share one run.
 const [a, b] = await Promise.all([checkServer(one, "now"), checkServer(w, "now")]);
 assert.deepEqual([a, b], [{ ran: true }, { ran: true }]);
});

test("git refuses any other write or config read", async () => {
 const { git } = await import("./git-stats.ts");
 const { w } = project();
 assert.throws(() => git(w, ["update-ref", "refs/heads/main", "0".repeat(40)], Date.now() + 1000), /only allowed for the deploy mark/);
 assert.throws(() => git(w, ["update-ref", "refs/bb/deployed", "HEAD"], Date.now() + 1000), /only allowed for the deploy mark/);
 assert.throws(() => git(w, ["update-ref", "--create-reflog", "-m", "bb: server check", "refs/heads/main", "0".repeat(40)], Date.now() + 1000), /only allowed for the deploy mark/);
 assert.throws(() => git(w, ["update-ref", "--create-reflog", "-m", "other", "refs/bb/deployed", "0".repeat(40)], Date.now() + 1000), /only allowed for the deploy mark/);
 assert.throws(() => git(w, ["update-ref", "-d", "refs/bb/deployed"], Date.now() + 1000), /only allowed for the deploy mark/);
 assert.throws(() => git(w, ["config", "core.hooksPath", "/tmp"], Date.now() + 1000), /only allowed to read/);
 for (const args of [["remote", "add", "x", "/tmp"], ["remote", "set-url", "origin", "/tmp"], ["remote", "get-url", "upstream"], ["remote", "get-url", "--push", "origin"], ["remote"]])
  assert.throws(() => git(w, args, Date.now() + 1000), /only allowed to read the origin address/, args.join(" "));
 assert.ok((await git(w, ["remote", "get-url", "origin"], Date.now() + 5000)).ok);
});

test("journal: a move of the server commit is one line; the rollback list has the earlier commits, newest first, without the current one", async () => {
 const { w, one, sha } = project();
 const [a, b, c] = [sha("origin/main~2"), sha("origin/main~1"), sha("origin/main")];
 // A mark set by hand before the journal existed: it shows up as the first entry, "until" the first noticed move.
 sh(w, "update-ref", "refs/bb/deployed", a);
 setCommand(w, "echo " + b);
 await checkServer(one, "now");
 await checkServer(one, "now"); // same commit again: no new line
 setCommand(w, "echo " + c);
 await checkServer(one, "now");
 const log = sh(w, "reflog", "show", "--format=%H %gs", "refs/bb/deployed").split("\n");
 assert.deepEqual(log, [c + " bb: server check", b + " bb: server check"]);
 const info = await serverInfo(one);
 assert.equal(info?.hash, c.slice(0, 7));
 assert.deepEqual(info?.history.map(e => [e.hash, e.short, e.subject, e.since === null, e.until === null]), [[b, b.slice(0, 7), "commit 2", false, false], [a, a.slice(0, 7), "commit 1", true, false]]);
 // Rolled back to b: b leaves the list, c appears, nothing repeats.
 setCommand(w, "echo " + b);
 await checkServer(one, "now");
 assert.deepEqual((await serverInfo(one))?.history.map(e => e.hash), [c, a]);
});

test("journal parsing: oldest first in, newest first out, without the current commit and repeats; junk lines skipped", async () => {
 const { parseDeployLog } = await import("./deploy-check.ts");
 const [z, a, b, c] = ["0", "a", "b", "c"].map(x => x.repeat(40));
 const line = (o: string, n: string, t: number, msg = "bb: server check") => o + " " + n + " Some One <s@o> " + t + " +0300\t" + msg;
 const log = [line(z, a, 100), "garbage", line(a, b, 200), line(b, a, 300, "manual 999 +0000\tx"), line(a, c, 400)].join("\n");
 assert.deepEqual(parseDeployLog(log, c), [{ hash: a, since: 300000, until: 400000 }, { hash: b, since: 200000, until: 300000 }]);
 assert.deepEqual(parseDeployLog(line(a, b, 100), b), [{ hash: a, since: null, until: 100000 }]);
 assert.deepEqual(parseDeployLog("", null), []);
});

test("after a host restart the last journal line stands in for the time of the last successful check", async () => {
 const { w, one, sha } = project();
 setCommand(w, "echo " + sha("origin/main"));
 const before = Date.now();
 await checkServer(one, "now");
 // A fresh module instance has no in-memory state: what a restarted host sees.
 const fresh = await import("./deploy-check.ts?restart=" + Date.now());
 const info = await fresh.serverInfo(one);
 assert.ok(info?.checkedAt && info.checkedAt >= Math.floor(before / 1000) * 1000 && info.checkedAt <= Date.now());
});

const shared = async (one: string) => sharedCommit(one, await serverInfo(one));

test("common commit: on GitHub, in the project folder and on the server, read from a thread's worktree", async () => {
 const { w, one, sha } = project();
 setCommand(w, "echo " + sha("origin/main"));
 await checkServer(one, "now");
 const s = await shared(one);
 assert.deepEqual(s && [s.hash, s.short, s.subject, s.local, s.server], [sha("origin/main"), sha("origin/main").slice(0, 7), "commit 3", true, true]);
});

test("common commit: the project folder is behind GitHub and the server runs the previous commit", async () => {
 const { w, one, sha } = project();
 setCommand(w, "echo " + sha("origin/main"));
 await checkServer(one, "now");
 // The thread publishes its commit; the project folder and the server stay on the old tip.
 sh(one, "push", "-q", "origin", "HEAD:main");
 const s = await shared(one);
 assert.deepEqual(s && [s.hash, s.local, s.server], [sha("bb/one"), false, false]);
});

test("common commit: no command, not checked yet or a failed check: the server is unknown, not a cross", async () => {
 const { w, one, sha } = project();
 assert.equal((await shared(one))?.server, null, "no command");
 setCommand(w, "echo " + sha("origin/main"));
 assert.equal((await shared(one))?.server, null, "not checked yet");
 await checkServer(one, "now");
 assert.equal((await shared(one))?.server, true);
 setCommand(w, "exit 3");
 await checkServer(one, "now");
 const info = await serverInfo(one);
 assert.equal(info?.error, "failed");
 assert.equal((await sharedCommit(one, info))?.server, null, "failed check");
});

test("contents of the common commit: five commits since the previous release, the merge left out", async () => {
 const { w, one, sha } = project();
 setCommand(w, "echo " + sha("origin/main"));
 await checkServer(one, "now");
 const commit = (n: string) => { writeFileSync(join(w, n + ".txt"), n + "\n"); sh(w, "add", n + ".txt"); sh(w, "commit", "-q", "-m", "фича: " + n); };
 sh(w, "checkout", "-q", "-b", "side"); commit("s1"); commit("s2");
 sh(w, "checkout", "-q", "main"); commit("m1"); commit("m2"); commit("m3");
 sh(w, "merge", "-q", "--no-ff", "-m", "Merge side", "side");
 sh(w, "push", "-q", "origin", "main");
 const s = await shared(one);
 assert.equal(s?.contents?.total, 5);
 assert.deepEqual(s?.contents?.commits.map(c => c.subject).sort(), ["фича: m1", "фича: m2", "фича: m3", "фича: s1", "фича: s2"]);
 assert.ok(s?.contents?.commits.every(c => /^[0-9a-f]{7,}$/.test(c.hash)));
 // More than the limit: the newest five and the total.
 commit("m4"); commit("m5"); sh(w, "push", "-q", "origin", "main");
 const more = await shared(one);
 assert.deepEqual([more?.contents?.commits.length, more?.contents?.total, more?.contents?.commits[0]?.subject], [5, 7, "фича: m5"]);
});

test("contents of the common commit: no previous release in the journal, no list and no error", async () => {
 const { w, one, sha } = project();
 assert.equal((await shared(one))?.contents, undefined, "no command, no journal");
 setCommand(w, "echo " + sha("origin/main"));
 await checkServer(one, "now");
 const s = await shared(one);
 assert.deepEqual([s?.server, s?.contents], [true, undefined], "the only release is the common commit itself");
});

test("contents of the common commit: after a new release the previous server commit opens the list", async () => {
 const { w, one, sha } = project();
 setCommand(w, "echo " + sha("origin/main~1"));
 await checkServer(one, "now");
 setCommand(w, "echo " + sha("origin/main"));
 await checkServer(one, "now");
 const s = await shared(one);
 assert.deepEqual([s?.server, s?.contents?.total, s?.contents?.commits[0]?.subject], [true, 1, "commit 3"]);
});

test("common commit: the GitHub page comes from origin only when it is on github.com", async () => {
 const { w, one } = project();
 assert.equal((await shared(one))?.github, null, "origin is a local folder");
 sh(w, "remote", "set-url", "origin", "git@github.com:acme/widgets.git");
 assert.equal((await shared(one))?.github, "https://github.com/acme/widgets");
 sh(w, "remote", "set-url", "origin", "https://token@gitlab.com/acme/widgets.git");
 assert.equal((await shared(one))?.github, null);
});
