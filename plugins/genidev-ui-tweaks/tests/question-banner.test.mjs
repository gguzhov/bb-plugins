import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { installQuestionBanners } from "../question-banner.ts";

const prompt = "Какой вариант макета использовать?";
const flush = () => new Promise((resolve) => setImmediate(resolve));

function fixture(t) {
  const { window } = new JSDOM('<div data-app-composer data-app-composer-role="primary" data-promptbox-shell><div class="grid"></div></div>');
  t.after(() => window.close());
  const { document } = window;
  const stack = document.querySelector(".grid");

  const mount = (id, { variant = "provider", expanded = true, question = prompt } = {}) => {
    const banner = document.createElement("section");
    banner.dataset.testid = variant === "provider" ? "user-question-banner" : "plugin-interaction-shell";
    banner.innerHTML = `
      <div>
        <button aria-controls="${id}" aria-expanded="${expanded}" aria-label="Question">
          <span><span class="dot"></span><span title="Question">Question</span></span>
        </button>
        <button aria-controls="${id}" aria-expanded="${expanded}" aria-label="Hide details">v</button>
      </div>
      <div id="${id}">
        <div data-question-form>
          <fieldset><legend></legend><label><input type="radio">Вариант А</label></fieldset>
          <button type="button">Submit answer</button>
        </div>
      </div>`;
    const legend = banner.querySelector("legend");
    legend.textContent = question;
    const [main, chevron, submit] = banner.querySelectorAll("button");
    const body = banner.querySelector("[data-question-form]").parentElement;
    const show = (value) => {
      for (const button of [main, chevron]) button.setAttribute("aria-expanded", String(value));
      body.hidden = !value;
    };
    const toggle = () => show(body.hidden);
    for (const button of [main, chevron]) button.addEventListener("click", toggle);
    show(expanded);
    const wrap = variant === "provider" ? banner : document.createElement("div");
    if (variant !== "provider") {
      wrap.dataset.testid = "plugin-request-banner";
      wrap.dataset.requestKind = variant === "plugin" ? "ask-user-question/ask-user-question" : "another-plugin/dialog";
      wrap.append(banner);
    }
    submit.addEventListener("click", () => wrap.remove());
    stack.append(wrap);
    return { banner, wrap, main, chevron, legend, body, submit, show };
  };
  return { window, document, stack, mount };
}

for (const variant of ["provider", "plugin"]) {
  test(`${variant}: свёрнутый вопрос открывается обеими нативными кнопками и исчезает после ответа`, async (t) => {
    const { document, mount } = fixture(t);
    const row = mount("one", { variant });
    const dispose = installQuestionBanners(document);
    t.after(dispose);

    assert.equal(row.body.hidden, true);
    const caption = row.main.querySelector(".genidev-question-prompt");
    assert.equal(caption.textContent, prompt);
    assert.equal(row.main.getAttribute("aria-labelledby"), caption.id);
    assert.equal(row.wrap.hasAttribute("data-lg-dock-ui"), true);

    caption.click();
    await flush();
    assert.equal(row.body.hidden, false);
    row.chevron.click();
    await flush();
    assert.equal(row.body.hidden, true);
    row.chevron.click();
    await flush();
    assert.equal(row.body.hidden, false);

    const choice = row.body.querySelector("input");
    choice.click();
    row.main.click();
    row.main.click();
    assert.equal(choice.checked, true);
    row.submit.click();
    await flush();
    assert.equal(document.querySelector(".genidev-question-banner"), null);
    assert.equal(row.wrap.hasAttribute("data-lg-dock-ui"), false);
  });
}

test("активный текст обновляется, а следующий необработанный вопрос остаётся свёрнут", async (t) => {
  const { document, mount } = fixture(t);
  const dispose = installQuestionBanners(document);
  t.after(dispose);
  const first = mount("one");
  const next = mount("two", { expanded: false, question: "Другой вопрос?" });
  await flush();

  first.main.click();
  first.legend.firstChild.data = "Следующий пункт первого вопроса?";
  await flush();
  assert.equal(first.body.hidden, false);
  assert.equal(first.main.querySelector(".genidev-question-prompt").textContent, "Следующий пункт первого вопроса?");

  first.submit.click();
  next.show(true);
  await flush();
  assert.equal(next.body.hidden, true);
  assert.equal(next.main.querySelector(".genidev-question-prompt").textContent, "Другой вопрос?");
  next.main.click();
  next.legend.textContent = "Уточнение?";
  next.main.querySelector(".genidev-question-prompt").remove();
  await flush();
  assert.equal(next.body.hidden, false);
  assert.equal(next.main.querySelector(".genidev-question-prompt").textContent, "Уточнение?");
});

test("несвязанные формы остаются штатными, а выгрузка плагина убирает его изменения", async (t) => {
  const { document, mount } = fixture(t);
  const unrelated = mount("other", { variant: "other-plugin" });
  const inline = mount("child");
  inline.banner.dataset.presentation = "inline";
  const approval = mount("approval");
  approval.banner.dataset.testid = "approval-banner";
  const question = mount("one");
  const dispose = installQuestionBanners(document);
  t.after(dispose);

  for (const row of [unrelated, inline, approval]) {
    assert.equal(row.body.hidden, false);
    assert.equal(row.main.hasAttribute("aria-labelledby"), false);
    assert.equal(row.wrap.hasAttribute("data-lg-dock-ui"), false);
  }
  question.main.click();
  await flush();
  dispose();
  assert.equal(question.main.hasAttribute("aria-labelledby"), false);
  assert.equal(question.wrap.hasAttribute("data-lg-dock-ui"), false);
  assert.equal(question.main.querySelector(".genidev-question-prompt"), null);
  assert.equal(question.body.hidden, false);
});
