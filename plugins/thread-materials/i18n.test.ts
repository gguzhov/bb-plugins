import test from "node:test";
import assert from "node:assert/strict";
import { AGENT_NAMES_EN, DICT, commitPresentation, displayAgentName, resolveLang } from "./i18n.ts";
import { AGENT_NAMES } from "./agent-names.ts";

test("language: pinned values win; auto is Russian only for a ru page or browser", () => {
 assert.equal(resolveLang("ru", ["en-US"]), "ru");
 assert.equal(resolveLang("en", ["ru-RU"]), "en");
 assert.equal(resolveLang("auto", ["en", "ru-RU"]), "ru");
 assert.equal(resolveLang("auto", ["ru"]), "ru");
 assert.equal(resolveLang("auto", ["en-GB", "de-DE"]), "en");
 assert.equal(resolveLang("auto", ["rus-like", null, ""]), "en");
 assert.equal(resolveLang(undefined, []), "en");
});

test("both dictionaries have the same keys and no empty strings", () => {
 const keys = (o: object) => Object.keys(o).sort();
 assert.deepEqual(keys(DICT.ru), keys(DICT.en));
 for (const lang of ["en", "ru"] as const) for (const [k, v] of Object.entries(DICT[lang])) if (typeof v === "string") assert.ok(v.trim(), lang + "." + k);
 assert.deepEqual(keys(DICT.ru.action), keys(DICT.en.action));
 assert.deepEqual(keys(DICT.ru.commitType), keys(DICT.en.commitType));
});

test("published commits show a localized type, preserve scope, and keep an untyped subject", () => {
 assert.deepEqual(commitPresentation("bug: исправить поиск", DICT.ru), { type: "Исправление", title: "исправить поиск" });
 assert.deepEqual(commitPresentation("Фича: добавить отчёт", DICT.ru), { type: "Фича", title: "добавить отчёт" });
 assert.deepEqual(commitPresentation("fix(stats)!: preserve the old totals", DICT.en), { type: "Fix", title: "stats · preserve the old totals" });
 assert.deepEqual(commitPresentation("docs: обновить справку", DICT.ru), { type: "Документация", title: "обновить справку" });
 assert.deepEqual(commitPresentation("Остров: сверить отчёт", DICT.ru), { type: "Изменение", title: "Остров: сверить отчёт" });
});

test("English text has no Cyrillic, Russian plural forms are right", () => {
 for (const [k, v] of Object.entries(DICT.en)) if (typeof v === "string") assert.doesNotMatch(v, /[А-Яа-яЁё]/, k);
 assert.equal(DICT.en.files(1), "1 file");
 assert.equal(DICT.en.files(3), "3 files");
 assert.equal(DICT.ru.files(2), "2 файла");
 assert.equal(DICT.ru.files(11), "11 файлов");
 assert.equal(DICT.en.more(8), "8 more");
});

test("English executor names follow the same launch order as the shared Russian list", () => {
 assert.equal(AGENT_NAMES_EN.length, AGENT_NAMES.length);
 assert.equal(displayAgentName("Неон", 1, "en"), "Neon");
 assert.equal(displayAgentName("Неон 2", AGENT_NAMES.length + 1, "en"), "Neon 2");
 assert.equal(displayAgentName("Неон", 1, "ru"), "Неон");
 assert.equal(displayAgentName(undefined, 3, "en"), undefined);
});

test("project label: commit and thread counts with plural forms", () => {
 assert.equal(DICT.ru.publishedProject(71, 16), "Не выпущено: 71 коммит в 16 тредах");
 assert.equal(DICT.ru.publishedProject(3, 1), "Не выпущено: 3 коммита в 1 треде");
 assert.equal(DICT.ru.publishedProject(12, 21), "Не выпущено: 12 коммитов в 21 треде");
 assert.equal(DICT.en.publishedProject(1, 1), "Not released: 1 commit in 1 thread");
 assert.equal(DICT.en.publishedProject(5, 2), "Not released: 5 commits in 2 threads");
});

test("deploy labels: waiting on GitHub, threads only when there are any, all deployed", () => {
 assert.equal(DICT.ru.publishedDeploy(65, 6, 12), "Не выпущено: 65 коммитов в 6 тредах · на GitHub ждут выкладки: 12");
 assert.equal(DICT.ru.publishedDeploy(5, 1, 0), "Не выпущено: 5 коммитов в 1 треде");
 assert.equal(DICT.ru.publishedDeploy(3, 0, 2), "Не выпущено: 3 коммита · на GitHub ждут выкладки: 2");
 assert.equal(DICT.ru.publishedDeploy(12, 0, 12), "Ждут выкладки: 12 коммитов");
 assert.equal(DICT.ru.publishedDeploy(1, 1, 1), "Ждут выкладки: 1 коммит");
 assert.equal(DICT.ru.publishedDeployed, "Всё выпущено");
 assert.equal(DICT.en.publishedDeploy(65, 6, 12), "Not released: 65 commits in 6 threads · on GitHub awaiting deploy: 12");
 assert.equal(DICT.en.publishedDeploy(1, 0, 1), "Awaiting deploy: 1 commit");
 assert.equal(DICT.en.publishedDeployed, "All deployed");
});

test("rollback task: full hash, subject and the date the commit ran on the server", async () => {
 const { rollbackTask, dateTime } = await import("./i18n.ts");
 const hash = "7d28f9c9" + "0".repeat(32), at = Date.UTC(2026, 11, 10, 7, 38);
 const ru = rollbackTask("ru", { hash, subject: "docs: правила", since: at, until: null }, "Europe/Moscow");
 assert.equal(ru, "Откати production этого проекта на коммит " + hash + " («docs: правила»), он работал на сервере с 10 дек, 10:38. Действуй по правилам отката проекта из ARCHITECTURE.md и документов выпуска: проверь совместимость миграций и данных, сделай резервную точку, после отката проверь сервер и назови работающий коммит. Если откат небезопасен, остановись и объясни почему.");
 assert.match(rollbackTask("ru", { hash, subject: "x", since: null, until: at }, "Europe/Moscow"), /работал на сервере до 10 дек, 10:38\./);
 assert.match(rollbackTask("en", { hash, subject: "x", since: at, until: null }, "Europe/Moscow"), new RegExp("commit " + hash + ' \\("x"\\); it ran on the server since Dec 10, 10:38\\.'));
 assert.equal(dateTime(at, "ru", "UTC"), "10 дек, 07:38");
});
