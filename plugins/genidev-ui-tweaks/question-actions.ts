import { NewQuestionError } from "./question-retry.ts";

export const QUESTION_FORM = "[data-question-form]";
export const QUESTION_ACTIONS = `${QUESTION_FORM} > div:last-child > button[type="button"]`;

const CANCEL = { Cancel: "Новый вопрос" };
const BACK = { Back: "Назад" };
const FORWARD = { Next: "Далее", Submit: "Ответить", "Submit answer": "Ответить" };
const OPTION_DESCRIPTION = "fieldset button[aria-pressed] > span:nth-child(2) > span:nth-child(2)";
const OPTION_SEPARATOR = "data-genidev-question-separator";
const ENDING_PUNCTUATION = /[.!?…:;,][»”"')\]]*$/u;

// BB's own labels inside the form: the free answer option, its field and the step counter.
const OWN_ANSWER = "fieldset > div > button[aria-pressed]:last-child > span:nth-child(2) > span:first-child, fieldset > div > div:last-child > button[aria-pressed] > span:nth-child(2) > span:first-child";
const STEP_COUNTER = ":scope > div:first-child > span:last-child";
const LABELS: ReadonlyArray<[selector: string, original: string, caption: string]> = [
  [OWN_ANSWER, "Other…", "Свой ответ"],
  [STEP_COUNTER, " of ", " из "],
];
const PLACEHOLDER = { original: "Type your own answer…", caption: "Напишите свой ответ" };

type Action = {
  button: HTMLButtonElement;
  node: Text;
  original: string;
  caption: string;
};

function readAction(button: HTMLButtonElement | null, captions: Record<string, string>, previous?: Action): Action | null {
  if (!button) return null;
  for (const child of Array.from(button.childNodes)) {
    if (child.nodeType !== 3) continue;
    const node = child as Text;
    if (previous?.node === node && node.data === previous.caption) return previous;
    if (Object.hasOwn(captions, node.data)) return { button, node, original: node.data, caption: captions[node.data] };
  }
  return null;
}

export type QuestionActions = {
  form: Element;
  footer: Element;
  cancel: Action;
  back: Action | null;
  forward: Action;
  request: () => Promise<void>;
  intercept: (event: Event) => void;
  error: HTMLElement | null;
  labels: Map<Text, { original: string; caption: string }>;
};

function resetAction(action: Action | null, className: string): void {
  if (!action) return;
  if (action.node.data === action.caption) action.node.data = action.original;
  action.button.classList.remove(className);
}

function joinOptionDescriptions(form: Element): void {
  for (const description of Array.from(form.querySelectorAll(OPTION_DESCRIPTION))) {
    const answer = description.previousElementSibling?.textContent?.trim() ?? "";
    const separator = answer && !ENDING_PUNCTUATION.test(answer) ? "." : "";
    if (description.getAttribute(OPTION_SEPARATOR) !== separator) {
      description.setAttribute(OPTION_SEPARATOR, separator);
    }
  }
}

function translateLabels(form: Element, labels: QuestionActions["labels"]): void {
  for (const [selector, original, caption] of LABELS) {
    for (const element of Array.from(form.querySelectorAll(selector))) {
      for (const node of Array.from(element.childNodes)) {
        if (node.nodeType !== 3 || (node as Text).data !== original) continue;
        labels.set(node as Text, { original, caption });
        (node as Text).data = caption;
      }
    }
  }
  for (const field of Array.from(form.querySelectorAll("textarea"))) {
    if (field.placeholder === PLACEHOLDER.original) field.placeholder = PLACEHOLDER.caption;
  }
}

export function restoreQuestionActions(actions: QuestionActions | null): void {
  if (!actions) return;
  resetAction(actions.cancel, "genidev-question-cancel");
  resetAction(actions.back, "genidev-question-back");
  resetAction(actions.forward, "genidev-question-forward");
  actions.form.classList.remove("genidev-question-form");
  actions.footer.classList.remove("genidev-question-actions");
  actions.cancel.button.removeEventListener("click", actions.intercept, true);
  actions.cancel.button.removeAttribute("aria-busy");
  actions.error?.remove();
  for (const [node, { original, caption }] of actions.labels) {
    if (node.data === caption) node.data = original;
  }
  for (const field of Array.from(actions.form.querySelectorAll("textarea"))) {
    if (field.placeholder === PLACEHOLDER.caption) field.placeholder = PLACEHOLDER.original;
  }
  for (const description of Array.from(actions.form.querySelectorAll(OPTION_DESCRIPTION))) {
    description.removeAttribute(OPTION_SEPARATOR);
  }
}

/** Re-label the native controls only when both the cancel and forward actions are identified. */
export function updateQuestionActions(
  form: Element,
  previous: QuestionActions | null,
  request: () => Promise<void>,
): QuestionActions | null {
  const footer = form.lastElementChild;
  const cancel = readAction(footer?.querySelector<HTMLButtonElement>(':scope > button[type="button"]') ?? null, CANCEL, previous?.cancel);
  const navigation = Array.from(footer?.querySelectorAll<HTMLButtonElement>(':scope > div > button[type="button"]') ?? []);
  const forward = readAction(navigation.at(-1) ?? null, FORWARD, previous?.forward);
  const back = readAction(navigation.at(-2) ?? null, BACK, previous?.back ?? undefined);
  if (!footer || !cancel || !forward) {
    restoreQuestionActions(previous);
    return null;
  }

  if (previous?.form !== form || previous.footer !== footer || previous.cancel.button !== cancel.button) {
    restoreQuestionActions(previous);
    previous = null;
  } else {
    if (previous.forward.button !== forward.button) resetAction(previous.forward, "genidev-question-forward");
    if (previous.back?.button !== back?.button) resetAction(previous.back, "genidev-question-back");
  }

  form.classList.add("genidev-question-form");
  joinOptionDescriptions(form);
  footer.classList.add("genidev-question-actions");
  cancel.button.classList.add("genidev-question-cancel");
  forward.button.classList.add("genidev-question-forward");
  back?.button.classList.add("genidev-question-back");
  for (const action of [cancel, back, forward]) {
    if (action && action.node.data !== action.caption) action.node.data = action.caption;
  }

  if (previous) {
    previous.request = request;
    previous.forward = forward;
    previous.back = back;
    previous.cancel = cancel;
    translateLabels(form, previous.labels);
    return previous;
  }

  let busy = false;
  const actions: QuestionActions = {
    form, footer, cancel, back, forward, request, error: null, labels: new Map(),
    intercept(event) {
      // The native Cancel handler for provider questions stops the turn.
      event.preventDefault();
      event.stopImmediatePropagation();
      const button = actions.cancel.button;
      if (busy || button.disabled) return;
      busy = true;
      actions.error?.remove();
      actions.error = null;
      button.setAttribute("aria-busy", "true");
      void Promise.resolve().then(() => actions.request()).catch((error: unknown) => {
        if (!button.classList.contains("genidev-question-cancel") || !button.isConnected) return;
        const line = form.ownerDocument.createElement("p");
        line.className = "genidev-question-action-error";
        line.setAttribute("role", "alert");
        line.textContent = error instanceof NewQuestionError ? error.message : "Не удалось запросить новый вопрос. Попробуй ещё раз.";
        footer.append(line);
        actions.error = line;
      }).finally(() => {
        busy = false;
        button.removeAttribute("aria-busy");
      });
    },
  };
  translateLabels(form, actions.labels);
  cancel.button.addEventListener("click", actions.intercept, true);
  return actions;
}
