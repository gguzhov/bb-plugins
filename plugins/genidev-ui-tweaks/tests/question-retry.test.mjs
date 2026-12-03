import { test } from "node:test";
import assert from "node:assert/strict";
import { requestNewQuestion } from "../question-retry.ts";

const prompt = "Куда сохранить отчёт?";
const question = { id: "save", prompt, allowFreeText: true, required: true };
const provider = { id: "provider-1", threadId: "thread-a", status: "pending", payload: { kind: "user_question", questions: [question] } };
const plugin = { id: "plugin-1", threadId: "thread-a", status: "pending",
  origin: { kind: "plugin", pluginId: "ask-user-question", rendererId: "ask-user-question" },
  payload: { kind: "plugin", data: { questions: [question] } } };
const target = { kind: "provider", prompt, isCurrent: () => true };

function fixture(rows) {
  const calls = [];
  return { calls, sdk: {
    list: async (args) => { calls.push(["list", args]); return rows; },
    resolve: async (args) => { calls.push(["resolve", args]); },
    respond: async (args) => { calls.push(["respond", args]); },
  } };
}

for (const [kind, interaction, method] of [["provider", provider, "resolve"], ["plugin", plugin, "respond"]]) {
  test(`${kind}: новый вопрос передаётся как ответ без выбора варианта`, async () => {
    const { sdk, calls } = fixture([provider, plugin]);
    await requestNewQuestion(sdk, "thread-a", { ...target, kind });
    assert.deepEqual(calls.map(([called]) => called), ["list", method]);
    assert.deepEqual(calls[0][1], { threadId: "thread-a" });
    const args = calls[1][1];
    assert.equal(args.threadId, "thread-a");
    assert.equal(args.interactionId, interaction.id);
    if (kind === "provider") assert.equal(args.resolution.kind, "user_answer");
    const answer = (args.resolution ?? args.value).answers.save;
    assert.deepEqual(answer.selected, []);
    assert.match(answer.freeText, /^Задай новый вопрос/);
    assert.match(answer.freeText, /готовые ответы от моего лица/);
    assert.match(answer.freeText, /самостоятельной фразой без заголовка и отдельного описания/);
  });
}

test("две одинаковые формулировки в одном треде исключают отправку", async () => {
  const { sdk, calls } = fixture([provider, { ...provider, id: "provider-2" }]);
  await assert.rejects(requestNewQuestion(sdk, "thread-a", target), /Текущий вопрос/);
  assert.deepEqual(calls.map(([called]) => called), ["list"]);
});

test("новый вопрос Codex отправляется в форматe ответа асинхронной формы", async () => {
  const codex = {
    ...plugin,
    id: "codex-1",
    origin: { kind: "plugin", pluginId: "provider-codex", rendererId: "async-question" },
    payload: { kind: "plugin", data: { questions: [{ title: "Первый вопрос?" }, { title: prompt, options: null }] } },
  };
  const { sdk, calls } = fixture([provider, plugin, codex]);
  await requestNewQuestion(sdk, "thread-a", { ...target, kind: "codex" });
  assert.deepEqual(calls.map(([called]) => called), ["list", "respond"]);
  const args = calls[1][1];
  assert.equal(args.interactionId, "codex-1");
  assert.deepEqual(Object.keys(args.value.answers), ["question-1", "question-2"]);
  assert.deepEqual(args.value.answers["question-2"].selected, []);
  assert.match(args.value.answers["question-2"].freeText, /^Задай новый вопрос/);
});

test("устаревшая карточка и вопросы в других тредах не получают ответ", async () => {
  let stale = false;
  const { sdk, calls } = fixture([]);
  sdk.list = async () => { stale = true; return [provider]; };
  await requestNewQuestion(sdk, "thread-a", { ...target, isCurrent: () => !stale });
  assert.deepEqual(calls, []);
  const outside = fixture([{ ...provider, threadId: "thread-b" }]);
  await assert.rejects(requestNewQuestion(outside.sdk, "thread-a", target), /Текущий вопрос/);
  assert.deepEqual(outside.calls.map(([called]) => called), ["list"]);
});

test("запрет свободного ответа сохраняет исходный вопрос", async () => {
  const { sdk, calls } = fixture([{ ...provider, payload: { kind: "user_question", questions: [{ ...question, allowFreeText: false }] } }]);
  await assert.rejects(requestNewQuestion(sdk, "thread-a", target), /не принимает запрос/);
  assert.deepEqual(calls.map(([called]) => called), ["list"]);
});
