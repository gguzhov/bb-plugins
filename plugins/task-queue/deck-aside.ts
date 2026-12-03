// Что остаётся видимым над полем ввода, пока стоит карточка плана: всё, на что владельцу нужно ответить.

/**
 * What must stay visible whatever the rule: anything the owner has to answer.
 * Live in bb's composer stack: the question form of the agent is a section
 * with data-testid="user-question-banner" (inside it data-question-form and
 * radio/checkbox inputs); permission, plan-review and plugin requests are
 * banners with their own data-testid. The allow/deny buttons have no marker
 * of their own, so the banner's testid is the sign, and the button texts
 * (English only) are a last resort.
 */
export const NEEDS_ANSWER_SELECTOR = [
  "[data-child-question-row]",
  "[data-question-form]",
  "[data-question-tabs]",
  '[aria-label="Needs input"]',
  '[data-testid="user-question-banner"]',
  '[data-testid="approval-banner"]',
  '[data-testid="plan-review-banner"]',
  '[data-testid="plugin-request-banner"]',
  '[data-testid="plugin-interaction-shell"]',
  "input:not([type=hidden])",
  "textarea",
  "select",
  '[role="radio"]',
  '[role="radiogroup"]',
  '[role="checkbox"]',
  '[role="dialog"]',
  '[role="alertdialog"]',
].join(",");
const PERMISSION_BUTTONS = /^(Allow once|Allow for session|Deny)$/;
const BACKGROUND_CARD = '[aria-label="Background activity"],[aria-label="Background agents"],[aria-label="Background commands"],[aria-label="Background command"]';
const CHILD_CARD = '[aria-label="Child threads"],[aria-label="Active child threads"]';
const BACKGROUND_TOGGLE = "#thread-background-commands-card-toggle";
const CHILD_TOGGLE = "#thread-prompt-banner-child-threads-toggle";
const NATIVE_BUSY = new Set(["active", "provisioning", "starting", "waiting-for-host"]);

export function needsOwnerAnswer(item: Element): boolean {
  if (item.matches(NEEDS_ANSWER_SELECTOR) || item.querySelector(NEEDS_ANSWER_SELECTOR) !== null) return true;
  return Array.from(item.querySelectorAll("button")).some((button) => PERMISSION_BUTTONS.test(button.textContent?.trim() ?? ""));
}

export function stackItems(grid: Element): Element[] {
  const items: Element[] = [];
  const visit = (element: Element) => {
    if (element.classList.contains("contents")) {
      for (const child of Array.from(element.children)) visit(child);
    } else {
      items.push(element);
    }
  };
  for (const child of Array.from(grid.children)) visit(child);
  return items;
}

export function nativeCardKind(item: Element): "background" | "children" | null {
  if (item.matches("[data-bgpeek-card],[data-tqueue-card]") || item.querySelector("[data-bgpeek-card],[data-tqueue-card]")) return null;
  if (item.matches(CHILD_CARD) || item.querySelector(`${CHILD_CARD},${CHILD_TOGGLE}`)) return "children";
  if (item.matches(BACKGROUND_CARD) || item.querySelector(`${BACKGROUND_CARD},${BACKGROUND_TOGGLE}`)) return "background";
  return null;
}

export function activeChildren<T extends {
  parentThreadId: string | null;
  originKind: string | null;
  runtimeStatus: string;
  hasPendingInteraction: boolean;
  isArchived: boolean;
  isHidden: boolean;
}>(threads: readonly T[], threadId: string | null): T[] {
  if (threadId === null) return [];
  return threads.filter((child) =>
    child.parentThreadId === threadId && child.originKind === null && !child.isArchived && !child.isHidden &&
    (NATIVE_BUSY.has(child.runtimeStatus) || child.hasPendingInteraction),
  );
}

// BB renders each current background item's description in a text span with
// the same title. The model tooltip has a different title and is not an item.
export function coversBackground(card: Element, items: readonly { title: string; kind: string }[]): boolean {
  if (items.length === 0) return false;
  const trigger = card.querySelector(BACKGROUND_TOGGLE);
  const label = trigger?.getAttribute("aria-label") ?? "";
  const agents = items.filter((item) => item.kind === "agent").length;
  const type = agents === 0 ? "command" : agents === items.length ? "agent" : "activity";
  const plural = type === "activity" ? "activities" : type + (items.length === 1 ? "" : "s");
  const summary = `Running ${items.length} background ${plural}`;
  // A collapsed header may name only the first job. Validate its total before comparing names.
  if (/^Running \d+ background /.test(label) && label !== summary && !label.startsWith(`${summary}: `)) return false;
  const unmatched = items.map((item) => item.title.trim());
  const body = card.querySelector("#thread-background-commands-card-body");
  const descriptions = Array.from((body?.querySelector("span[title]") ? body : card).querySelectorAll("span[title]"));
  const names = descriptions
    .map((element) => (element.getAttribute("title") ?? "").trim())
    .filter((title, index) => title !== "" && title === descriptions[index]?.textContent?.trim());
  for (const name of names) {
    const index = unmatched.indexOf(name);
    if (index < 0) return false;
    unmatched.splice(index, 1);
  }
  if (unmatched.length === 0) return true;

  // BB mounts descriptions below the header only after the first opening.
  // The compact header has a count and type; the wide header also has the
  // first item's description and a final count badge.
  if (label === summary) return true;
  // BB 0.51 includes the first description in the wide header's accessible name.
  if (label.startsWith(`${summary}: `)) return items.some((item) => item.title.trim() === label.slice(summary.length + 2).trim());
  const group = type === "activity" ? "activity" : type + "s";
  return names.length === 1 && label.startsWith(`Background ${group}: `) &&
    trigger?.lastElementChild?.textContent?.trim() === String(items.length);
}

export function childNeedsAnswer(card: Element, children: readonly { hasPendingInteraction: boolean }[]): boolean {
  return children.some((child) => child.hasPendingInteraction) ||
    (card.querySelector(CHILD_TOGGLE)?.getAttribute("aria-label") ?? "").includes("needs input") || needsOwnerAnswer(card);
}

export function coversChildren(card: Element, children: readonly { href: string; hasPendingInteraction: boolean }[]): boolean {
  if (children.length === 0 || childNeedsAnswer(card, children)) return false;
  const label = card.querySelector(CHILD_TOGGLE)?.getAttribute("aria-label") ?? "";
  const count = /^([0-9]+) active child threads?$/.exec(label)?.[1];
  if (Number(count) !== children.length) return false;
  const links = Array.from(card.querySelectorAll("a[href]"));
  return links.length === 0 || links.every((link) => children.some((child) => child.href === link.getAttribute("href")));
}
