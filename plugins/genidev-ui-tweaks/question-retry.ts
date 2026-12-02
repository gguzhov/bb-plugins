import type { PluginBrowserBbSdk } from "@get-bb/plugin-sdk/app";

type Interactions = Pick<PluginBrowserBbSdk["threads"]["interactions"], "list" | "resolve" | "respond">;
export type QuestionKind = "provider" | "plugin";
export type NewQuestionTarget = {
  kind: QuestionKind;
  prompt: string;
  isCurrent: () => boolean;
};
type Prompt = { id: string; prompt: string; allowFreeText: boolean; required?: boolean };

export class NewQuestionError extends Error {}

const askAgain = "Задай новый вопрос вместо текущего. Спроси простыми словами. Предложи различные готовые ответы от моего лица, которые можно отправить как есть. Пиши каждый вариант одной самостоятельной фразой без заголовка и отдельного описания.";

function pluginPrompts(data: unknown): Prompt[] {
  if (typeof data !== "object" || data === null || !("questions" in data) || !Array.isArray(data.questions)) return [];
  const questions: unknown[] = data.questions;
  return questions.every((question): question is Prompt =>
    typeof question === "object" && question !== null && "id" in question && typeof question.id === "string" &&
    "prompt" in question && typeof question.prompt === "string" && "allowFreeText" in question && typeof question.allowFreeText === "boolean" &&
    (!("required" in question) || typeof question.required === "boolean")) ? questions : [];
}

/** A deliberate user action on the visible question. Native cancellation is never called. */
export async function requestNewQuestion(interactions: Interactions, threadId: string, target: NewQuestionTarget): Promise<void> {
  if (!target.isCurrent()) return;
  const pending = await interactions.list({ threadId });
  if (!target.isCurrent()) return;
  const matches = pending.flatMap((interaction) => {
    if (interaction.threadId !== threadId || interaction.status !== "pending") return [];
    const { payload, origin } = interaction;
    let questions: Prompt[];
    if (target.kind === "provider" && payload.kind === "user_question") {
      questions = payload.questions;
    } else if (target.kind === "plugin" && payload.kind === "plugin" && origin?.kind === "plugin" &&
               origin.pluginId === "ask-user-question" && origin.rendererId === "ask-user-question") {
      questions = pluginPrompts(payload.data);
    } else {
      return [];
    }
    return questions.some((question) => question.prompt.trim() === target.prompt)
      ? [{ interactionId: interaction.id, questions }] : [];
  });
  if (matches.length !== 1) throw new NewQuestionError("Текущий вопрос уже изменился или открыт в другом треде.");
  const [{ interactionId, questions }] = matches;
  const required = questions.filter((question) => question.required !== false || question.prompt.trim() === target.prompt);
  if (!required.every((question) => question.allowFreeText)) {
    throw new NewQuestionError("Этот вопрос не принимает запрос в свободной форме.");
  }
  const answers = Object.fromEntries(required.map((question) => [question.id, { selected: [], freeText: askAgain }]));
  if (target.kind === "provider") {
    await interactions.resolve({ threadId, interactionId, resolution: { kind: "user_answer", answers } });
  } else {
    await interactions.respond({ threadId, interactionId, value: { answers } });
  }
}
