import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");

test("background work is read from the thread's timeline, not from another plugin", () => {
  const server = read("../server.ts");
  const handler = server.slice(server.indexOf("activity: async"), server.indexOf("cli: async"));
  assert.match(handler, /activity\.read\(threadId\)/);
  assert.doesNotMatch(handler, /callRpc|LEGACY_PLUGIN/);
  assert.match(server, /bb\.sdk\.threads\.timeline\(/);
  // The only calls to the older companion plugin are the optional plan import.
  const calls = [...server.matchAll(/pluginId: (\w+)/g)].map((match) => match[1]);
  assert.deepEqual([...new Set(calls)], ["LEGACY_PLUGIN"]);
  assert.equal([...server.matchAll(/method: "(\w+)"/g)].filter((match) => match[1] !== "exportPlans" && match[1] !== "agentNames").length, 0);
});

test("the names the older companion plugin calls stay: plan, cli and tool RPCs", () => {
  const server = read("../server.ts");
  for (const name of ["plan:", "cli:", "tool:", "activity:"]) assert.ok(server.includes(`  ${name}`), name);
});

test("the package declares no other plugin as a requirement", () => {
  const pkg = JSON.parse(read("../package.json"));
  assert.doesNotMatch(JSON.stringify(pkg), /background-peek/i);
});

test("every other banner above the plan card goes, except an item with a child's question", () => {
  const css = read("../app.css");
  const rule = css.match(/:has\(\[data-tqueue-card\]\) \[data-tqueue-aside\][^{]*\{[^}]*\}/);
  assert.ok(rule, "rule present");
  assert.match(rule[0], /display: none !important/);
  const app = read("../app.tsx");
  assert.match(app, /useDeckAside\(anchor, threadId, plan !== null, items, children\)/);
  assert.match(app, /coversBackground\(item, nativeWork\) \? ASIDE_ATTR : KEEP_ATTR/);
  assert.match(app, /hasPlan && !needsOwnerAnswer\(item\)/);
  assert.doesNotMatch(app.slice(app.indexOf("function useDeckAside")), /composer-predictions/);
});

test("an item the owner has to answer is never hidden; a plain pill is", async () => {
  const { JSDOM } = await import("jsdom");
  const { needsOwnerAnswer } = await import("../deck-aside.ts");
  const doc = new JSDOM("<body></body>").window.document;
  const item = (html) => {
    const el = doc.createElement("div");
    el.innerHTML = html;
    return el.firstElementChild;
  };
  const keep = {
    "question form": '<section data-testid="user-question-banner"><div data-question-form="true"><fieldset><input type="radio"></fieldset></div></section>',
    "question tabs": '<section><div data-question-tabs="true"></div></section>',
    "permission request": '<section data-testid="approval-banner"><button>Allow once</button><button>Deny</button></section>',
    "permission buttons by text only": "<section><button>Allow for session</button></section>",
    "text field": "<section><textarea></textarea></section>",
    "checkbox role": '<section><div role="checkbox"></div></section>',
    "dialog": '<section role="alertdialog"></section>',
    "needs input mark": '<section><svg aria-label="Needs input"></svg></section>',
    "child question row": "<section><div data-child-question-row></div></section>",
  };
  for (const [name, html] of Object.entries(keep)) assert.equal(needsOwnerAnswer(item(html)), true, name);
  const hide = {
    "suggestion pill": '<span class="sr-only" role="status" data-composer-prediction-bridge>Suggestion available. Press Tab</span>',
    "plain card": "<section><div>Uncommitted · 6 files</div><button>Open</button></section>",
    "hidden input only": '<section><input type="hidden"></section>',
  };
  for (const [name, html] of Object.entries(hide)) assert.equal(needsOwnerAnswer(item(html)), false, name);
});

test("native cards step aside only with equivalent work, and child questions stay accessible", async () => {
  const { JSDOM } = await import("jsdom");
  const { activeChildren, childNeedsAnswer, coversBackground, coversChildren, nativeCardKind, stackItems } = await import("../deck-aside.ts");
  const doc = new JSDOM(`<div class="grid"><div class="contents">
    <div aria-label="Background commands"><span>Running background command:</span><span title="Check build">Check build</span></div>
    <div><button id="thread-prompt-banner-child-threads-toggle" aria-label="1 active child thread"></button><a href="/projects/demo/threads/thr_child">Check reports</a></div>
  </div></div>`).window.document;
  const [background, childCard] = stackItems(doc.querySelector(".grid"));
  const child = { parentThreadId: "thr_parent", originKind: null, runtimeStatus: "active", hasPendingInteraction: false, isArchived: false, isHidden: false, href: "/projects/demo/threads/thr_child" };
  assert.deepEqual(activeChildren([child, { ...child, originKind: "fork" }, { ...child, runtimeStatus: "idle" }], "thr_parent"), [child]);
  assert.equal(nativeCardKind(background), "background");
  assert.equal(nativeCardKind(childCard), "children");
  assert.equal(coversBackground(background, []), false);
  assert.equal(coversBackground(background, [{ title: "Something else", kind: "command" }]), false);
  assert.equal(coversBackground(background, [{ title: "Check build", kind: "command" }]), true);
  assert.equal(coversChildren(childCard, []), false);
  assert.equal(coversChildren(childCard, [{ ...child, href: "/other" }]), false);
  assert.equal(coversChildren(childCard, [child]), true);
  assert.equal(coversChildren(childCard, [{ ...child, hasPendingInteraction: true }]), false);
  childCard.querySelector("button").setAttribute("aria-label", "1 active child thread, needs input: Check reports");
  assert.equal(childNeedsAnswer(childCard, [child]), true);
  assert.equal(coversChildren(childCard, [child]), false);
});

test("collapsed background cards match BB's exact accessible count and kind", async () => {
  const { JSDOM } = await import("jsdom");
  const { coversBackground } = await import("../deck-aside.ts");
  const doc = new JSDOM('<section><button id="thread-background-commands-card-toggle" aria-label="Running 2 background commands"></button><section aria-hidden="true"></section></section>').window.document;
  const card = doc.querySelector("section");
  const trigger = card.querySelector("button");
  const items = [{ title: "First", kind: "command" }, { title: "Second", kind: "other" }];
  assert.equal(coversBackground(card, items), true);
  assert.equal(coversBackground(card, items.slice(0, 1)), false);
  assert.equal(coversBackground(card, [items[0], { ...items[1], kind: "agent" }]), false);
  trigger.setAttribute("aria-label", "Background commands: First");
  trigger.innerHTML = '<span><span title="First">First</span></span><span><span>2</span></span>';
  assert.equal(coversBackground(card, items), true);
  trigger.querySelector("[title]").textContent = "Different";
  trigger.querySelector("[title]").title = "Different";
  assert.equal(coversBackground(card, items), false);
});

test("BB 0.51's wide agent header is covered once its count and description match", async () => {
  const { JSDOM } = await import("jsdom");
  const { coversBackground } = await import("../deck-aside.ts");
  const { document } = new JSDOM(`<section aria-label="Background agents">
    <button id="thread-background-commands-card-toggle" aria-label="Running 2 background agents: Dashboard data">
      <span title="Dashboard data">Dashboard data</span>
    </button>
  </section>`).window;
  const card = document.querySelector("section");
  const agents = [{ title: "Dashboard data", kind: "agent" }, { title: "Dashboard UI", kind: "agent" }];
  assert.equal(coversBackground(card, agents), true);
  assert.equal(coversBackground(card, agents.slice(0, 1)), false);
  assert.equal(coversBackground(card, [{ ...agents[0], title: "Unrelated" }, agents[1]]), false);
  card.insertAdjacentHTML("beforeend", '<div id="thread-background-commands-card-body"><span title="Dashboard data">Dashboard data</span><span title="Dashboard UI">Dashboard UI</span></div>');
  assert.equal(coversBackground(card, agents), true);
});
