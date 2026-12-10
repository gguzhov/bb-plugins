import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

const counts = z.object({ added: z.number(), removed: z.number(), files: z.number() });
const commit = z.object({ hash: z.string().regex(/^[a-f0-9]{4,64}$/), subject: z.string().max(240) });
const published = z.object({ ref: z.string(), added: z.number().nullable(), removed: z.number().nullable(), commits: z.array(commit).max(3), unreleased: z.boolean(), project: z.object({ commits: z.number(), threads: z.number(), pending: z.number().optional() }).optional() });
export const gitChangesSchema = z.discriminatedUnion("kind", [
 z.object({ kind: z.literal("ok"), branch: z.string(), base: z.enum(["upstream", "merge-base", "head"]), baseRef: z.string().nullable(), added: z.number(), removed: z.number(), files: z.number(), uncommitted: counts, unpushedCommits: z.number(), truncated: z.boolean(), recentCommits: z.array(commit).max(20).optional(), published: published.optional(), elapsedMs: z.number(), top: z.array(z.object({ path: z.string(), added: z.number().nullable(), removed: z.number().nullable() })).optional() }),
 z.object({ kind: z.literal("not-git") }),
 z.object({ kind: z.literal("error"), message: z.string() }),
]);

export const hostContract = defineRpcContract({
 gitChanges: {
  input: z.object({ path: z.string().min(1).max(4096), branches: z.array(z.object({ name: z.string().min(1).max(255), root: z.string().max(255) }).strict()).max(2000).optional() }).strict(),
  output: gitChangesSchema,
  experimental_retryable: true,
 },
});
