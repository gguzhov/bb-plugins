import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { hostContract } from "./host-contract";
import { gitChanges } from "./git-stats";
import { commitDetails } from "./commit-details";
import { checkServer, serverInfo, sharedCommit } from "./deploy-check";

const badPath = (path: string) => !path.startsWith("/") || path.split("/").includes("..") || /[\x00-\x1f]/.test(path);

export default experimental_defineHostEntry({
 contract: hostContract,
 handlers: {
  commit: async ({ path, hash }) => badPath(path) ? null : commitDetails(path, hash),
  // Read-only git on the environment's machine, bounded to 10 s.
  gitChanges: async ({ path, branches }) => {
   if (badPath(path)) return { kind: "error" as const, message: "Invalid path" };
   try {
    const [result, server] = await Promise.all([gitChanges(path, { timeoutMs: 10000, branches }), serverInfo(path).catch(() => undefined)]);
    if (result.kind !== "ok") return result;
    const shared = await sharedCommit(path, server).catch(() => undefined);
    return { ...result, ...(server ? { server } : {}), ...(shared ? { shared } : {}) };
   }
   catch (error) { return { kind: "error" as const, message: error instanceof Error ? error.message : String(error) }; }
  },
  // Runs the project's own server command (15 s limit); only its first line is used, as a commit hash.
  checkServer: async ({ path, mode }) => {
   if (badPath(path)) return { ran: false };
   try { return await checkServer(path, mode); } catch { return { ran: false }; }
  },
 },
});
