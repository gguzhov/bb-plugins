import { CODEX_QUESTION_REQUEST, PLUGIN_QUESTION_REQUEST, type NewQuestionTarget, type QuestionKind } from "./question-retry.ts";
import { QUESTION_FORM, restoreQuestionActions, updateQuestionActions, type QuestionActions } from "./question-actions.ts";

const COMPOSER = '[data-promptbox-shell]:not([data-app-composer-role="secondary"])';
const STACK = `${COMPOSER} > .grid`;
const PLUGIN_REQUEST = '[data-testid="plugin-request-banner"]';
const PROVIDER_QUESTION = '[data-testid="user-question-banner"]';
const PLUGIN_QUESTION = `${PLUGIN_REQUEST}:is([data-request-kind="${PLUGIN_QUESTION_REQUEST}"], [data-request-kind="${CODEX_QUESTION_REQUEST}"])`;
const CODEX_QUESTION = `${PLUGIN_REQUEST}[data-request-kind="${CODEX_QUESTION_REQUEST}"]`;
export const QUESTION_BANNER = `:is(${PROVIDER_QUESTION}, ${PLUGIN_QUESTION} > [data-testid="plugin-interaction-shell"]):not([data-presentation="inline"])`;
export const QUESTION_PROMPT = `${QUESTION_FORM} fieldset legend`;
export const QUESTION_TOGGLE = "button[aria-expanded][aria-controls]";
export const QUESTION_PART = "data-genidev-question-part";
const DECK_UI = "data-lg-dock-ui";
const DECK_CHANGE = "liquid-glass:composer-dock-change";

type QuestionRow = {
  header: Element;
  button: HTMLButtonElement;
  label: Element;
  caption: HTMLSpanElement;
  repeatedPrompt: Element | null;
  attribution: Element | null;
  labelledBy: string | null;
  deckItem: Element | null;
  ownsDeckMark: boolean;
  actions: QuestionActions | null;
  clicked: boolean;
  collapsing: boolean;
  rememberClick: (event: Event) => void;
};

function stackItem(banner: Element, stack: Element): Element | null {
  const item = banner.parentElement?.matches(PLUGIN_REQUEST) ? banner.parentElement : banner;
  let parent = item.parentElement;
  while (parent?.classList.contains("contents")) parent = parent.parentElement;
  return parent === stack ? item : null;
}

function prepareRow(
  banner: Element,
  stack: Element,
  header: Element,
  button: HTMLButtonElement,
  label: Element,
): QuestionRow {
  const caption = banner.ownerDocument.createElement("span");
  caption.className = "genidev-question-prompt";
  caption.id = `${button.getAttribute("aria-controls")}-genidev-question`;
  label.after(caption);
  const labelledBy = button.getAttribute("aria-labelledby");
  button.setAttribute("aria-labelledby", caption.id);
  // BB updates the header and label classes on every disclosure toggle.
  label.setAttribute(QUESTION_PART, "original-label");
  header.setAttribute(QUESTION_PART, "header");
  button.classList.add("genidev-question-toggle");
  banner.classList.add("genidev-question-banner");
  const deckItem = stackItem(banner, stack);
  const ownsDeckMark = deckItem !== null && !deckItem.hasAttribute(DECK_UI);
  deckItem?.classList.add("genidev-question-stack-item");
  if (ownsDeckMark) deckItem.setAttribute(DECK_UI, "");
  const row: QuestionRow = {
    header, button, label, caption, repeatedPrompt: null, attribution: null, labelledBy, deckItem, ownsDeckMark, actions: null, clicked: false, collapsing: false,
    rememberClick: (event) => {
      if (!row.collapsing && (event.target as Element | null)?.closest(QUESTION_TOGGLE)) row.clicked = true;
    },
  };
  header.addEventListener("click", row.rememberClick, true);
  return row;
}

function restoreRow(banner: Element, row: QuestionRow): void {
  restoreQuestionActions(row.actions);
  row.header.removeEventListener("click", row.rememberClick, true);
  if (row.button.getAttribute("aria-labelledby") === row.caption.id) {
    if (row.labelledBy === null) row.button.removeAttribute("aria-labelledby");
    else row.button.setAttribute("aria-labelledby", row.labelledBy);
  }
  row.header.removeAttribute(QUESTION_PART);
  row.button.classList.remove("genidev-question-toggle");
  row.label.removeAttribute(QUESTION_PART);
  row.repeatedPrompt?.classList.remove("genidev-question-repeat");
  row.attribution?.classList.remove("genidev-question-attribution");
  row.caption.remove();
  row.deckItem?.classList.remove("genidev-question-stack-item");
  if (row.ownsDeckMark) row.deckItem?.removeAttribute(DECK_UI);
  banner.classList.remove("genidev-question-banner");
}

/** Reuse BB's disclosure and form, including its answer state and validation. */
export function installQuestionBanners(
  doc: Document,
  askAgain: (target: NewQuestionTarget) => Promise<void> = async () => { throw new Error("Тред вопроса не найден."); },
): () => void {
  const win = doc.defaultView;
  if (!win) return () => {};
  const rows = new Map<Element, QuestionRow>();
  const refresh = () => {
    let updateDeck = false;
    const current = new Set<Element>();
    for (const banner of Array.from(doc.querySelectorAll(QUESTION_BANNER))) {
      const stack = banner.closest(STACK);
      if (!stack) continue;
      const header = banner.firstElementChild;
      const button = header?.querySelector<HTMLButtonElement>(QUESTION_TOGGLE);
      const label = button?.querySelector("span[title]");
      const legend = banner.querySelector(QUESTION_PROMPT);
      const form = legend?.closest(QUESTION_FORM);
      const kind: QuestionKind = banner.matches(PROVIDER_QUESTION) ? "provider" : banner.parentElement?.matches(CODEX_QUESTION) ? "codex" : "plugin";
      // The Codex request title is already available while BB mounts its form.
      const prompt = legend?.textContent?.trim() || (kind === "codex" ? label?.getAttribute("title")?.trim() : "");
      if (!header || !button || !label || !prompt) continue;
      current.add(banner);
      let row = rows.get(banner);
      const clicked = row?.clicked ?? false;
      if (row && (row.button !== button || row.label !== label || !button.contains(row.caption))) {
        restoreRow(banner, row);
        updateDeck ||= row.ownsDeckMark;
        rows.delete(banner);
        row = undefined;
      }
      if (!row) {
        row = prepareRow(banner, stack, header, button, label);
        row.clicked = clicked;
        rows.set(banner, row);
        updateDeck ||= row.ownsDeckMark;
      }
      if (row.caption.textContent !== prompt) {
        row.caption.textContent = prompt;
        row.caption.title = prompt;
      }
      // BB may also render the legend's text as a plain div. Keep the
      // semantic legend for the fieldset and show the prompt in the header.
      const preview = legend?.nextElementSibling;
      const repeatedPrompt = preview?.matches("div") && preview.childElementCount === 0 && preview.textContent?.trim() === prompt ? preview : null;
      if (row.repeatedPrompt !== repeatedPrompt) {
        row.repeatedPrompt?.classList.remove("genidev-question-repeat");
        repeatedPrompt?.classList.add("genidev-question-repeat");
        row.repeatedPrompt = repeatedPrompt;
      }
      const attribution = kind === "codex" ? banner.querySelector(":scope > div[id] > div > p:first-child") : null;
      if (row.attribution !== attribution) {
        row.attribution?.classList.remove("genidev-question-attribution");
        attribution?.classList.add("genidev-question-attribution");
        row.attribution = attribution;
      }
      if (form) {
        row.actions = updateQuestionActions(form, row.actions, () => askAgain({
          kind,
          prompt,
          isCurrent: () => banner.isConnected && banner.querySelector(QUESTION_PROMPT)?.textContent?.trim() === prompt &&
            rows.has(banner),
        }));
      } else if (row.actions) {
        restoreQuestionActions(row.actions);
        row.actions = null;
      }
      // When one of several requests settles, BB can open the next by default.
      // Respect any disclosure the user has already touched.
      if (!row.clicked && button.getAttribute("aria-expanded") === "true") {
        row.collapsing = true;
        button.click();
        row.collapsing = false;
      }
    }
    for (const [banner, row] of rows) {
      if (current.has(banner)) continue;
      restoreRow(banner, row);
      updateDeck ||= row.ownsDeckMark;
      rows.delete(banner);
    }
    if (updateDeck) win.dispatchEvent(new win.Event(DECK_CHANGE));
  };
  const observer = new win.MutationObserver((records) => {
    const affected = records.some((record) => {
      const target = record.target instanceof win.Element ? record.target : record.target.parentElement;
      if (record.type !== "childList") return target?.closest(QUESTION_BANNER) != null;
      if (target?.closest(STACK)) return true;
      return [...Array.from(record.addedNodes), ...Array.from(record.removedNodes)].some(
        (node) => node instanceof win.Element && (node.matches(COMPOSER) || node.querySelector(COMPOSER)),
      );
    });
    if (affected) refresh();
  });
  observer.observe(doc.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["aria-expanded"] });
  refresh();
  return () => {
    observer.disconnect();
    let updateDeck = false;
    for (const [banner, row] of rows) {
      restoreRow(banner, row);
      updateDeck ||= row.ownsDeckMark;
    }
    rows.clear();
    if (updateDeck) win.dispatchEvent(new win.Event(DECK_CHANGE));
  };
}
