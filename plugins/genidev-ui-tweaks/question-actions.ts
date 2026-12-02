export const QUESTION_FORM = "[data-question-form]";
export const QUESTION_ACTIONS = `${QUESTION_FORM} > div:last-child > button[type="button"]`;

const CANCEL = { Cancel: "Отменить вопрос" };
const BACK = { Back: "Назад" };
const FORWARD = { Next: "Далее", Submit: "Ответить", "Submit answer": "Ответить" };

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
  note: HTMLElement | null;
  describedBy: string | null;
};

function resetAction(action: Action | null, className: string): void {
  if (!action) return;
  if (action.node.data === action.caption) action.node.data = action.original;
  action.button.classList.remove(className);
}

export function restoreQuestionActions(actions: QuestionActions | null): void {
  if (!actions) return;
  resetAction(actions.cancel, "genidev-question-cancel");
  resetAction(actions.back, "genidev-question-back");
  resetAction(actions.forward, "genidev-question-forward");
  actions.form.classList.remove("genidev-question-form");
  actions.footer.classList.remove("genidev-question-actions");
  if (actions.note) {
    const button = actions.cancel.button;
    if (actions.describedBy === null) button.removeAttribute("aria-describedby");
    else button.setAttribute("aria-describedby", actions.describedBy);
    actions.note.remove();
  }
}

/** Re-label the native controls only when both the cancel and forward actions are identified. */
export function updateQuestionActions(
  form: Element,
  previous: QuestionActions | null,
  stopTurnNoteId: string | null,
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
  footer.classList.add("genidev-question-actions");
  cancel.button.classList.add("genidev-question-cancel");
  forward.button.classList.add("genidev-question-forward");
  back?.button.classList.add("genidev-question-back");
  for (const action of [cancel, back, forward]) {
    if (action && action.node.data !== action.caption) action.node.data = action.caption;
  }

  const describedBy = previous ? previous.describedBy : cancel.button.getAttribute("aria-describedby");
  let note = previous?.note ?? null;
  if (!note && stopTurnNoteId !== null) {
    note = form.ownerDocument.createElement("small");
    note.id = stopTurnNoteId;
    note.className = "genidev-question-cancel-note";
    note.textContent = "Остановит текущий ход";
    note.setAttribute("aria-hidden", "true");
    cancel.button.append(note);
    cancel.button.setAttribute("aria-describedby", [describedBy, note.id].filter(Boolean).join(" "));
  }

  return { form, footer, cancel, back, forward, note, describedBy };
}
