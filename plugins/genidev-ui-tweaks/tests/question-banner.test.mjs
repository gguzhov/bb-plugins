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

  const mount = (id, { variant = "provider", expanded = true, question = prompt, loadForm = true } = {}) => {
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
          <div><fieldset><legend></legend><div></div><div><button type="button" aria-pressed="false"><span></span><span><span>Вариант А</span><span>Описание существующего варианта.</span></span></button></div></fieldset></div>
          <div><button type="button">Cancel</button><div><button type="button" disabled><svg></svg>Submit answer</button></div></div>
        </div>
      </div>`;
    const legend = banner.querySelector("legend");
    legend.textContent = question;
    const expandedPrompt = legend.nextElementSibling;
    expandedPrompt.textContent = question;
    expandedPrompt.dataset.markdownPreview = "";
    const [main, chevron, choice, cancel, submit] = banner.querySelectorAll("button");
    const form = banner.querySelector("[data-question-form]");
    const body = form.parentElement;
    if (variant === "codex" || variant === "plugin") {
      const label = main.querySelector("span[title]");
      label.title = question;
      label.textContent = question;
      const content = document.createElement("div");
      const attribution = document.createElement("p");
      attribution.textContent = "Requested by Codex provider";
      const fieldset = document.createElement("fieldset");
      fieldset.append(form);
      content.append(attribution, fieldset);
      body.append(content);
    }
    if (!loadForm) form.remove();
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
      wrap.dataset.requestKind = {
        plugin: "ask-user-question/ask-user-question",
        codex: "provider-codex/async-question",
      }[variant] ?? "another-plugin/dialog";
      wrap.append(banner);
    }
    const actions = [];
    choice.addEventListener("click", () => {
      choice.setAttribute("aria-pressed", "true");
      submit.disabled = false;
    });
    cancel.addEventListener("click", () => {
      actions.push(variant === "provider" ? "stop thread" : "cancel interaction");
      wrap.remove();
    });
    submit.addEventListener("click", () => {
      actions.push("submit answer");
      wrap.remove();
    });
    stack.append(wrap);
    return { banner, wrap, main, chevron, legend, expandedPrompt, body, form, choice, cancel, submit, actions, show };
  };
  return { window, document, stack, mount };
}

for (const variant of ["provider", "plugin", "codex"]) {
  test(`${variant}: вопрос сразу раскрыт, сворачивается обеими нативными кнопками и исчезает после ответа`, async (t) => {
    const { document, mount } = fixture(t);
    const row = mount("one", { variant });
    const dispose = installQuestionBanners(document);
    t.after(dispose);

    assert.equal(row.body.hidden, false);
    const caption = row.main.querySelector(".genidev-question-prompt");
    assert.equal(caption.textContent, prompt);
    assert.equal(row.main.getAttribute("aria-labelledby"), caption.id);
    assert.ok(row.expandedPrompt.classList.contains("genidev-question-repeat"));
    assert.equal(row.legend.textContent, prompt);
    assert.equal(row.wrap.hasAttribute("data-lg-dock-ui"), true);

    caption.click();
    await flush();
    assert.equal(row.body.hidden, true);
    assert.equal(caption.textContent, prompt);
    row.chevron.click();
    await flush();
    assert.equal(row.body.hidden, false);
    assert.equal(caption.textContent, prompt);

    assert.equal(row.submit.textContent, "Ответить");
    assert.ok(row.submit.disabled);
    row.choice.click();
    assert.deepEqual(row.actions, []);
    row.main.click();
    row.main.click();
    assert.equal(row.choice.getAttribute("aria-pressed"), "true");
    row.submit.click();
    assert.deepEqual(row.actions, ["submit answer"]);
    await flush();
    assert.equal(document.querySelector(".genidev-question-banner"), null);
    assert.equal(row.wrap.hasAttribute("data-lg-dock-ui"), false);
    assert.deepEqual(row.actions, ["submit answer"]);
  });

  test(`${variant}: новый вопрос не вызывает нативную отмену`, async (t) => {
    const { document, mount } = fixture(t);
    const row = mount("one", { variant });
    const requested = [];
    const dispose = installQuestionBanners(document, async (target) => {
      assert.equal(target.isCurrent(), true);
      requested.push([target.kind, target.prompt]);
      row.wrap.remove();
    });
    t.after(dispose);
    assert.equal(row.cancel.textContent, "Новый вопрос");
    row.cancel.click();
    await flush();
    assert.equal(row.wrap.isConnected, false);
    assert.deepEqual(row.actions, []);
    assert.deepEqual(requested, [[variant, prompt]]);
  });
}

test("Codex получает отдельную строку в колоде до загрузки формы", async (t) => {
  const { document, mount } = fixture(t);
  const row = mount("codex", { variant: "codex", loadForm: false });
  const dispose = installQuestionBanners(document);
  t.after(dispose);
  assert.ok(row.banner.classList.contains("genidev-question-banner"));
  assert.ok(row.wrap.hasAttribute("data-lg-dock-ui"));
  assert.equal(row.main.querySelector(".genidev-question-prompt").textContent, prompt);

  row.banner.firstElementChild.className = "react-header-expanded";
  row.main.querySelector('span[title]').className = "react-label-expanded";
  row.body.querySelector("fieldset").append(row.form);
  await flush();
  assert.equal(row.main.getAttribute("aria-expanded"), "true");
  assert.equal(row.banner.firstElementChild.getAttribute("data-genidev-question-part"), "header");
  assert.equal(row.main.querySelector('[data-genidev-question-part="original-label"]').textContent, prompt);
  assert.equal(row.cancel.textContent, "Новый вопрос");
  assert.equal(row.submit.textContent, "Ответить");
  assert.ok(row.body.querySelector("p").classList.contains("genidev-question-attribution"));
});

test("описание старого варианта сохраняется, а у завершённой фразы нет второй точки", async (t) => {
  const { document, mount } = fixture(t);
  const row = mount("one");
  const [label, description] = row.choice.lastElementChild.children;
  const dispose = installQuestionBanners(document);
  t.after(dispose);
  assert.equal(description.textContent, "Описание существующего варианта.");
  assert.equal(description.getAttribute("data-genidev-question-separator"), ".");

  label.firstChild.data = "Сохрани в папку «Отчёты».";
  await flush();
  assert.equal(description.getAttribute("data-genidev-question-separator"), "");

  dispose();
  assert.equal(label.textContent, "Сохрани в папку «Отчёты».");
  assert.equal(description.textContent, "Описание существующего варианта.");
  assert.equal(description.hasAttribute("data-genidev-question-separator"), false);
});

test("двойное нажатие не отправляет два запроса и ошибка оставляет форму открытой", async (t) => {
  const { document, mount } = fixture(t);
  const row = mount("one");
  let requests = 0;
  let reject;
  const request = new Promise((_, fail) => { reject = fail; });
  const dispose = installQuestionBanners(document, () => { requests++; return request; });
  t.after(dispose);
  row.cancel.click();
  row.cancel.click();
  await flush();
  assert.equal(requests, 1);
  assert.equal(row.cancel.getAttribute("aria-busy"), "true");
  reject(new Error("test"));
  await flush();
  assert.equal(row.body.hidden, false);
  assert.ok(row.body.querySelector('[role="alert"]'));
  assert.deepEqual(row.actions, []);
  assert.equal(row.cancel.hasAttribute("aria-busy"), false);
});

test("свёрнутая строка показывает текущий вопрос, а следующий раскрывается сам", async (t) => {
  const { document, mount } = fixture(t);
  const dispose = installQuestionBanners(document);
  t.after(dispose);
  const first = mount("one");
  const next = mount("two", { expanded: false, question: "Другой вопрос?" });
  await flush();
  assert.equal(next.main.querySelector(".genidev-question-prompt").textContent, "Другой вопрос?");

  first.main.click();
  first.legend.firstChild.data = "Следующий пункт первого вопроса?";
  await flush();
  assert.equal(first.main.querySelector(".genidev-question-prompt").textContent, "Следующий пункт первого вопроса?");

  first.choice.click();
  first.submit.click();
  next.show(true);
  await flush();
  assert.equal(next.body.hidden, false);
  assert.equal(next.main.querySelector(".genidev-question-prompt").textContent, "Другой вопрос?");
  next.main.querySelector(".genidev-question-prompt").remove();
  next.main.click();
  await flush();
  assert.equal(next.main.querySelector(".genidev-question-prompt").textContent, "Другой вопрос?");
});

test("вопрос с разметкой остаётся в теле, а подписи BB переводятся и возвращаются", async (t) => {
  const { document, mount } = fixture(t);
  const row = mount("one", { question: "Взять `main`?" });
  row.expandedPrompt.innerHTML = "<p>Взять <code>main</code>?</p>";
  const own = row.choice.cloneNode(true);
  own.lastElementChild.innerHTML = "<span>Other…</span>";
  row.choice.after(own);
  const field = document.createElement("textarea");
  field.placeholder = "Type your own answer…";
  row.form.querySelector("fieldset").append(field);
  const steps = document.createElement("div");
  steps.innerHTML = "<div></div><span></span>";
  steps.lastElementChild.append("1", " of ", "2");
  row.form.prepend(steps);
  const dispose = installQuestionBanners(document);
  t.after(dispose);
  const title = () => row.main.querySelector(".genidev-question-prompt").textContent;
  assert.equal(title(), "Вопрос");
  assert.equal(row.expandedPrompt.classList.contains("genidev-question-repeat"), false);
  assert.equal(own.textContent.trim(), "Свой ответ");
  assert.equal(row.choice.textContent.includes("Свой ответ"), false);
  assert.equal(field.placeholder, "Напишите свой ответ");
  assert.equal(steps.textContent, "1 из 2");
  row.main.click();
  await flush();
  assert.equal(title(), "Взять `main`?");
  row.main.click();
  row.legend.textContent = row.expandedPrompt.textContent = "Длинный вопрос? ".repeat(20).trim();
  await flush();
  assert.equal(title(), "Вопрос");
  assert.equal(row.expandedPrompt.classList.contains("genidev-question-repeat"), false);
  dispose();
  assert.equal(own.textContent.trim(), "Other…");
  assert.equal(field.placeholder, "Type your own answer…");
  assert.equal(steps.textContent, "1 of 2");
});

test("Далее и Назад сохраняются при переключении вопросов", async (t) => {
  const { document, mount } = fixture(t);
  const row = mount("one");
  row.submit.lastChild.data = "Next";
  row.submit.disabled = false;
  const back = document.createElement("button");
  back.type = "button";
  back.textContent = "Back";
  row.submit.before(back);
  const dispose = installQuestionBanners(document);
  t.after(dispose);
  assert.equal(row.submit.textContent, "Далее");
  assert.equal(back.textContent, "Назад");
  row.submit.lastChild.data = "Submit answer";
  await flush();
  assert.equal(row.submit.textContent, "Ответить");
  dispose();
  assert.equal(row.submit.textContent, "Submit answer");
  assert.equal(back.textContent, "Back");
});

test("на незнакомой форме плагин не создаёт свою отмену", (t) => {
  const { document, mount } = fixture(t);
  const row = mount("one");
  row.cancel.textContent = "Keep for later";
  const dispose = installQuestionBanners(document);
  t.after(dispose);
  assert.equal(row.cancel.textContent, "Keep for later");
  assert.equal(row.submit.textContent, "Submit answer");
  assert.equal(document.querySelector(".genidev-question-actions"), null);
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
    assert.equal(row.cancel.textContent, "Cancel");
  }
  dispose();
  assert.equal(question.main.hasAttribute("aria-labelledby"), false);
  assert.equal(question.wrap.hasAttribute("data-lg-dock-ui"), false);
  assert.equal(question.main.querySelector(".genidev-question-prompt"), null);
  assert.equal(question.body.hidden, false);
  assert.equal(question.cancel.textContent, "Cancel");
  assert.equal(question.cancel.hasAttribute("aria-describedby"), false);
  assert.equal(question.submit.textContent, "Submit answer");
});
