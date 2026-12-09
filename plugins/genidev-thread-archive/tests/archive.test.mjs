import { test } from "node:test";
import assert from "node:assert/strict";
import { zstdCompressSync } from "node:zlib";
import Database from "better-sqlite3";
import plugin, { MAX_COPY_WAITS, parseExport, readExportLines } from "../server.ts";

const storage = (database = new Database(":memory:")) => ({
  database: () => database,
  migrate: (db, statements) => statements.forEach((statement) => db.exec(statement)),
});
const base = { storage: storage(), experimental_hooks: { on() {} }, log: { info() {}, warn() {}, error() {} } };

test("bulk deletion is limited to the confirmed archived snapshot and never cascades", async () => {
  const calls = [];
  const thread = (id, archivedAt) => ({ id, title: id, projectId: "proj", archivedAt, status: "idle", activity: {} });
  const rows = new Map([
    ["thr_root", thread("thr_root", 1)], ["thr_child", thread("thr_child", 2)],
    ["thr_restored", thread("thr_restored", 3)], ["thr_protected", thread("thr_protected", 4)],
  ]);
  let rpc;
  const dependencies = (id) => id === "thr_root" && rows.has("thr_child") ? ["thr_child"] :
    id === "thr_protected" ? ["thr_hidden"] : [];
  plugin({
    sdk: { threads: {
      list: async ({ threadIds }) => [...rows.values()].filter((row) => row.archivedAt !== null && (!threadIds || threadIds.includes(row.id))),
      experimental_listDescendants: async ({ threadIds }) => ({ threads: threadIds.map((id) => ({ threadId: id, descendantIds: dependencies(id) })) }),
      experimental_listCascade: async () => ({ threads: [] }),
      delete: async ({ threadId, childThreadsConfirmed }) => {
        assert.equal(childThreadsConfirmed, false);
        assert.equal(dependencies(threadId).length, 0);
        calls.push(threadId);
        rows.delete(threadId);
      },
    } },
    rpc: { register: (_, handlers) => { rpc = handlers; } },
    agents: { registerTool() {} }, events: { on() {} }, realtime: { publish() {} }, ...base,
  });
  const preparation = await rpc.prepareDelete({ all: true });
  assert.equal(preparation.count, 4);
  assert.deepEqual(calls, []);
  rows.set("thr_new", thread("thr_new", 5));
  rows.get("thr_restored").archivedAt = null;
  const result = await rpc.deleteConfirmed({ token: preparation.token });
  assert.deepEqual(result.deleted, ["thr_child", "thr_root"]);
  assert.deepEqual(result.skipped.map((item) => item.id).sort(), ["thr_protected", "thr_restored"]);
  assert.ok(rows.has("thr_new"));
  await assert.rejects(rpc.deleteConfirmed({ token: preparation.token }), /устарело/);
});

test("agent searches its project and reads only archived user and assistant messages", async () => {
  const tools = new Map();
  const threads = {
    search: async () => ({ archived: { total: 2, totalCapped: false, results: [
      { thread: { id: "thr_a", archivedAt: 1, title: "First", projectId: "proj_a" }, matches: [{ text: "decision", sourceSeq: 42 }] },
      { thread: { id: "thr_b", archivedAt: 2, title: "Second", projectId: "proj_b" }, matches: [] },
    ] } }),
    get: async ({ threadId }) => ({ id: threadId, title: "First", archivedAt: threadId === "thr_a" ? 1 : null }),
    message: async () => ({ before: [], after: [], message: { kind: "conversation", role: "assistant", text: "decision", sourceSeqStart: 42 } }),
  };
  plugin({ sdk: { threads }, rpc: { register() {} }, agents: { registerTool: (tool) => tools.set(tool.name, tool) },
    events: { on() {} }, realtime: { publish() {} }, ...base, storage: storage() });
  const context = { projectId: "proj_a" };
  const search = JSON.parse(await tools.get("thread_archive_search").execute({ query: "decision" }, context));
  assert.deepEqual(search.threads.map((row) => row.threadId), ["thr_a"]);
  assert.equal(search.threads[0].matches[0].link, "@thread:thr_a#msg=42");
  const read = JSON.parse(await tools.get("thread_archive_read").execute({ threadId: "thr_a", seq: 42 }, context));
  assert.equal(read.messages[0].text, "decision");
  assert.match(await tools.get("thread_archive_read").execute({ threadId: "thr_b", seq: 42 }, context), /не в архиве/);
});

const exportFile = (records) => {
  const lines = records.map((record) => JSON.stringify(record) + "\n");
  const skippable = Buffer.alloc(12);
  skippable.writeUInt32LE(0x184d2a50, 0);
  skippable.writeUInt32LE(4, 4);
  return new Uint8Array(Buffer.concat([zstdCompressSync(Buffer.from(lines[0])), skippable,
    zstdCompressSync(Buffer.from(lines.slice(1).join("")))]));
};
const request = (sequence, createdAt, text, extra = {}) => ({ kind: "event", type: "client/turn/requested", sequence, createdAt,
  data: { initiator: "user", senderThreadId: null, input: [{ type: "text", text }, { type: "image", url: "x" }],
    execution: { model: "claude-haiku-5-5" }, ...extra } });
const threadExport = exportFile([
  { kind: "header", projectName: "Проект", providerId: "claude-code", title: "Старое" },
  { kind: "row", table: "threads", values: { title: null, title_fallback: "Проба копии", provider_id: "claude-code",
    model_override: null, parent_thread_id: "thr_parent", created_at: 10, archived_at: 20, deleted_at: 30, environment_id: "env_1" } },
  request(1, 100, "Первый запрос: Слон"),
  { kind: "event", type: "item/agentMessage/delta", sequence: 2, createdAt: 110, data: { delta: "ответ модели" } },
  request(3, 300, "Третий запрос", { initiator: "agent", senderThreadId: "thr_lead" }),
  request(4, 200, "Второй запрос"),
  request(5, 310, "Третий запрос", { retryOfRequestId: "creq_x" }),
  request(6, 400, "Системное", { initiator: "system" }),
]);

function copyPlugin(exportThread) {
  const database = new Database(":memory:");
  const tools = new Map();
  let hook, rpc;
  plugin({
    sdk: {
      threads: { experimental_export: exportThread,
        search: async () => ({ archived: { total: 0, totalCapped: false, results: [] } }),
        get: async () => { throw new Error("HTTP 404: Thread not found"); } },
      projects: { list: async () => [{ id: "proj_a", name: "Проект А" }] },
      environments: { get: async () => ({ branchName: "bb/thr_x" }) },
    },
    rpc: { register: (_, handlers) => { rpc = handlers; } },
    agents: { registerTool: (tool) => tools.set(tool.name, tool) },
    events: { on() {} }, realtime: { publish() {} }, log: { info() {}, warn() {}, error() {} },
    storage: storage(database), experimental_hooks: { on: (name, handler) => { assert.equal(name, "thread.delete_finalize"); hook = handler; } },
  });
  return { database, tools, hook: () => hook({ threadId: "thr_x", projectId: "proj_a" }), rpc: () => rpc };
}

test("export reader streams every zstd frame and skips skippable ones", async () => {
  const records = [];
  assert.equal(await readExportLines(exportFile([{ a: 1 }, { b: "я".repeat(70000) }, { c: 3 }]), 2 ** 20, (r) => records.push(r)), false);
  assert.deepEqual(records.map((r) => Object.keys(r)[0]), ["a", "b", "c"]);
  assert.equal(records[1].b.length, 70000);
});

test("an export above the size cap keeps header metadata and the prompts read so far", async () => {
  const big = exportFile([
    { kind: "header", projectName: "Проект", providerId: "claude-code", title: "Большой" },
    { kind: "row", table: "threads", values: { title: "Большой", created_at: 1, deleted_at: 2 } },
    request(1, 100, "Ранний запрос"),
    { kind: "event", type: "item/completed", sequence: 2, createdAt: 110, data: { output: "x".repeat(300000) } },
    request(3, 300, "Поздний запрос"),
  ]);
  const copy = await parseExport(big, 100000);
  assert.equal(copy.title, "Большой");
  assert.deepEqual(copy.prompts.map((p) => p.text), ["Ранний запрос"]);
  assert.match(copy.incomplete, /больше/);
  assert.equal((await parseExport(big)).incomplete, null);
});

test("delete hook stores metadata and requested prompts once, without answers", async () => {
  let exports = 0;
  const plug = copyPlugin(async () => { exports++; return threadExport; });
  assert.deepEqual(await plug.hook(), { action: "proceed" });
  assert.deepEqual(await plug.hook(), { action: "proceed" });
  assert.equal(exports, 1);
  assert.equal(plug.database.prepare("SELECT count(*) n FROM deleted_threads").get().n, 1);
  const copy = await plug.rpc().deletedRead({ id: "thr_x" });
  assert.deepEqual({ ...copy, copiedAt: 0 }, {
    id: "thr_x", title: "Проба копии", projectId: "proj_a", project: "Проект", deletedAt: 30, promptCount: 3, incomplete: null,
    providerId: "claude-code", model: "claude-haiku-5-5", branch: "bb/thr_x", parentThreadId: "thr_parent",
    createdAt: 10, archivedAt: 20, copiedAt: 0, prompts: [
      { createdAt: 100, text: "Первый запрос: Слон", fromThreadId: null },
      { createdAt: 200, text: "Второй запрос", fromThreadId: null },
      { createdAt: 300, text: "Третий запрос", fromThreadId: "thr_lead" },
    ] });
  assert.doesNotMatch(plug.database.prepare("SELECT prompts FROM deleted_threads").get().prompts, /ответ модели|Системное/);
  assert.deepEqual((await plug.rpc().deletedList(null)).map((row) => [row.id, row.promptCount]), [["thr_x", 3]]);
});

test("delete hook waits a bounded number of times, then saves a partial copy and proceeds", async () => {
  const plug = copyPlugin(async () => { throw new Error("HTTP 404: Thread not found"); });
  for (let i = 1; i < MAX_COPY_WAITS; i++) assert.deepEqual(await plug.hook(), { action: "wait" });
  assert.deepEqual(await plug.hook(), { action: "proceed" });
  const rows = plug.database.prepare("SELECT * FROM deleted_threads").all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].attempts, MAX_COPY_WAITS);
  assert.equal(rows[0].project_name, "Проект А");
  assert.match(rows[0].incomplete, /404/);
});

test("delete hook never throws when its own database fails", async () => {
  const plug = copyPlugin(async () => threadExport);
  plug.database.close();
  for (let i = 1; i < MAX_COPY_WAITS; i++) assert.deepEqual(await plug.hook(), { action: "wait" });
  assert.deepEqual(await plug.hook(), { action: "proceed" });
});

test("agent finds and reads a deleted thread copy by a word from a prompt", async () => {
  const plug = copyPlugin(async () => threadExport);
  await plug.hook();
  const search = JSON.parse(await plug.tools.get("thread_archive_search").execute({ query: "слон" }, { projectId: "proj_a" }));
  assert.deepEqual(search.deletedThreads.map((row) => [row.threadId, row.prompts[0].text]), [["thr_x", "Первый запрос: Слон"]]);
  assert.match(search.deletedThreads[0].status, /deleted/);
  const other = JSON.parse(await plug.tools.get("thread_archive_search").execute({ query: "слон" }, { projectId: "proj_b" }));
  assert.equal(other.deletedThreads.length, 0);
  const read = JSON.parse(await plug.tools.get("thread_archive_read").execute({ threadId: "thr_x" }, {}));
  assert.match(read.status, /deleted/);
  assert.equal(read.prompts.length, 3);
});
