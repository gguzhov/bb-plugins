import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

const counts = z.object({ added: z.number(), removed: z.number(), files: z.number() });
const commit = z.object({ hash: z.string().regex(/^[a-f0-9]{4,64}$/), subject: z.string().max(240), added: z.number().optional(), removed: z.number().optional(), branch: z.string().max(255).optional(), thread: z.string().max(240).optional(), at: z.number().optional() });
export const deployEntry = z.object({ hash: z.string().regex(/^[a-f0-9]{40}([a-f0-9]{24})?$/), short: z.string().regex(/^[a-f0-9]{4,64}$/), subject: z.string().max(240).nullable(), since: z.number().nullable(), until: z.number().nullable() });
const sharedCommit = z.object({ hash: z.string().regex(/^[a-f0-9]{40}([a-f0-9]{24})?$/), short: z.string().regex(/^[a-f0-9]{4,64}$/), subject: z.string().max(240), local: z.boolean().nullable(), server: z.boolean().nullable(), github: z.string().regex(/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/).nullable() });
const published = z.object({ ref: z.string(), added: z.number().nullable(), removed: z.number().nullable(), commits: z.array(commit).max(200), unreleased: z.boolean(), project: z.object({ commits: z.number(), threads: z.number(), pending: z.number().optional() }).optional(), threads: z.object({ commits: z.number(), threads: z.number(), added: z.number(), removed: z.number(), list: z.array(commit).max(200) }).optional() });
export const gitChangesSchema = z.discriminatedUnion("kind", [
 z.object({ kind: z.literal("ok"), branch: z.string(), base: z.enum(["upstream", "merge-base", "head"]), baseRef: z.string().nullable(), added: z.number(), removed: z.number(), files: z.number(), uncommitted: counts, unpushedCommits: z.number(), truncated: z.boolean(), recentCommits: z.array(commit).max(20).optional(), published: published.optional(), server: z.object({ hash: z.string().regex(/^[a-f0-9]{4,64}$/).nullable(), subject: z.string().max(240).nullable(), checkedAt: z.number().nullable(), error: z.enum(["failed", "timeout", "bad-output", "not-found", "not-ancestor"]).nullable(), checking: z.boolean(), history: z.array(deployEntry).max(3) }).optional(), shared: sharedCommit.optional(), elapsedMs: z.number(), top: z.array(z.object({ path: z.string(), added: z.number().nullable(), removed: z.number().nullable() })).optional() }),
 z.object({ kind: z.literal("not-git") }),
 z.object({ kind: z.literal("error"), message: z.string() }),
]);

export const commitHash = z.string().regex(/^[a-f0-9]{4,64}$/);
export const commitDetailsSchema = z.object({ hash: commitHash, short: commitHash, author: z.string(), at: z.number(), subject: z.string(), body: z.string(), added: z.number(), removed: z.number(), github: z.boolean().nullable(), server: z.boolean().nullable(), repository: z.string().regex(/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/).nullable(), files: z.array(z.object({ path: z.string(), added: z.number().nullable(), removed: z.number().nullable(), patch: z.string().nullable() })), more: z.number() }).nullable();

export const hostContract = defineRpcContract({
 // One commit for the right panel; null when the repository does not have it.
 commit: {
  input: z.object({ path: z.string().min(1).max(4096), hash: commitHash }).strict(),
  output: commitDetailsSchema,
  experimental_retryable: true,
 },
 gitChanges: {
  input: z.object({ path: z.string().min(1).max(4096), branches: z.array(z.object({ name: z.string().min(1).max(255), root: z.string().max(255) }).strict()).max(2000).optional() }).strict(),
  output: gitChangesSchema,
  experimental_retryable: true,
 },
 // Ask the server which commit runs (command from the local git config) and move refs/bb/deployed; `auto` is rate-limited per repository; `task` (a thread finished) skips when the server already runs the base tip.
 checkServer: {
  input: z.object({ path: z.string().min(1).max(4096), mode: z.enum(["auto", "now", "task"]) }).strict(),
  output: z.object({ ran: z.boolean() }),
 },
});
