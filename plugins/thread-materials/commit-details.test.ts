import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commitDetails, splitPatch } from "./commit-details.ts";

const roots: string[] = [];
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe", env: { ...process.env, GIT_AUTHOR_NAME: "Автор", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).toString().trim();
test.after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

test("a commit: message, files with their own patches, and where it is", async () => {
 const root = mkdtempSync(join(tmpdir(), "tm-commit-test-")); roots.push(root);
 const w = join(root, "w");
 sh(root, "init", "-q", "--bare", "-b", "main", "o.git"); sh(root, "clone", "-q", join(root, "o.git"), w); sh(w, "checkout", "-q", "-b", "main");
 mkdirSync(join(w, "папка")); writeFileSync(join(w, "a.txt"), "1\n2\n3\n"); writeFileSync(join(w, "b.txt"), "x\n");
 sh(w, "add", "."); sh(w, "commit", "-q", "-m", "первый"); sh(w, "push", "-q", "-u", "origin", "main"); sh(w, "remote", "set-head", "origin", "main");
 writeFileSync(join(w, "a.txt"), "1\ndiff --git a/x b/x\n3\n"); writeFileSync(join(w, "папка", "новый файл.txt"), "раз\nдва\n"); writeFileSync(join(w, "c.bin"), Buffer.from([0, 1, 2])); rmSync(join(w, "b.txt"));
 sh(w, "add", "-A"); sh(w, "commit", "-q", "-m", "bug: второй", "-m", "- что сделано\n- зачем");
 const c = (await commitDetails(join(w, "папка"), sh(w, "rev-parse", "--short", "HEAD")))!;
 assert.deepEqual([c.subject, c.body, c.author, c.added, c.removed, c.github, c.server, c.more], ["bug: второй", "- что сделано\n- зачем", "Автор", 3, 2, false, null, 0]);
 assert.deepEqual(c.files.map(f => [f.path, f.added, f.removed]).sort(), [["a.txt", 1, 1], ["b.txt", 0, 1], ["c.bin", null, null], ["папка/новый файл.txt", 2, 0]]);
 const of = (p: string) => c.files.find(f => f.path === p)!.patch;
 assert.match(of("a.txt")!, /^diff --git a\/a\.txt[\s\S]*\+diff --git a\/x b\/x/);
 assert.match(of("папка/новый файл.txt")!, /\+раз\n\+два/);
 assert.equal(of("c.bin"), null);
 // The first commit has no parent and is already on GitHub.
 const first = (await commitDetails(w, sh(w, "rev-parse", "HEAD~1")))!;
 assert.deepEqual([first.github, first.files.length], [true, 2]);
 // A merge shows what came with it.
 sh(w, "checkout", "-q", "-b", "side", "HEAD~1"); writeFileSync(join(w, "s.txt"), "s\n"); sh(w, "add", "."); sh(w, "commit", "-q", "-m", "side");
 sh(w, "checkout", "-q", "main"); sh(w, "merge", "-q", "--no-edit", "side");
 assert.deepEqual((await commitDetails(w, sh(w, "rev-parse", "HEAD")))!.files.map(f => f.path), ["s.txt"]);
 for (const bad of ["main", "--all", "ffffffff", "HEAD"]) assert.equal(await commitDetails(w, bad), null, bad);
 assert.deepEqual(splitPatch(""), []);
});
