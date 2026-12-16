// Every visible string of the plugin, in English and Russian. Pure: no SDK imports, so tests and the server use it too.
// The `language` setting picks the language: `auto` follows the page (then the browser), `en` and `ru` pin it.

export type Lang = "en" | "ru";
export type LanguageSetting = "auto" | "en" | "ru";

/** `auto`: Russian when the page or the browser language starts with `ru`, English otherwise. */
export function resolveLang(setting: unknown, hints: readonly (string | null | undefined)[] = []): Lang {
 if (setting === "en" || setting === "ru") return setting;
 return hints.some(h => !!h && /^ru(?:$|[-_.])/i.test(h.trim())) ? "ru" : "en";
}

/** Russian plural forms: 1 файл, 2 файла, 5 файлов. */
export function pluralRu(n: number, one: string, few: string, many: string): string {
 const a = Math.abs(n) % 100, b = a % 10;
 return a > 10 && a < 20 ? many : b === 1 ? one : b >= 2 && b <= 4 ? few : many;
}
const pl = (lang: Lang, n: number, en: [string, string], ru: [string, string, string]) => lang === "ru" ? pluralRu(n, ...ru) : n === 1 ? en[0] : en[1];

const commitTypes = {
 bug: "fix", bugfix: "fix", fix: "fix", "баг": "fix", "исправление": "fix",
 feat: "feature", feature: "feature", "фича": "feature",
 ui: "ui", style: "ui", "интерфейс": "ui",
 content: "content", "контент": "content",
 refactor: "refactor", "рефакторинг": "refactor",
 doc: "docs", docs: "docs", "документация": "docs",
 chore: "chore", build: "chore", ci: "chore",
 deploy: "deploy", release: "deploy", "выпуск": "deploy",
 security: "security", "безопасность": "security",
 perf: "performance", "оптимизация": "performance",
 test: "tests", tests: "tests", "тест": "tests",
 revert: "revert", "откат": "revert", merge: "merge", "слияние": "merge",
} as const;

/** Split a recognized commit prefix, retaining scope and preserving untyped subjects. */
export function commitPresentation(subject: string, t: Dict): { type: string; title: string } {
 const match = /^([\p{L}-]+)(\([^)]*\))?!?:\s*(\S.*)$/u.exec(subject.trim());
 const prefix = match?.[1].toLowerCase();
 if (!match || !prefix || !Object.hasOwn(commitTypes, prefix)) {
  return { type: t.commitType.change, title: subject };
 }
 const type = commitTypes[prefix as keyof typeof commitTypes];
 const scope = match[2]?.slice(1, -1).trim();
 return { type: t.commitType[type], title: scope ? scope + " · " + match[3] : match[3] };
}

/** How many commits of each kind, the most frequent first. */
export function commitKinds(subjects: readonly string[], t: Dict): [type: string, count: number][] {
 const counts = new Map<string, number>();
 for (const subject of subjects) { const { type } = commitPresentation(subject, t); counts.set(type, (counts.get(type) ?? 0) + 1); }
 return [...counts].sort((a, b) => b[1] - a[1]);
}

/** English names of the executors, in the same order as AGENT_NAMES in agent-names.ts (that file is shared with task-queue and stays Russian). */
export const AGENT_NAMES_EN: readonly string[] = [
 "Neon", "Glitch", "Cipher", "Vector", "Nova", "Chrome", "Echo", "Quantum", "Pixel", "Zero", "Spark", "Byte", "Ghost", "Signal",
 "Volt", "Mirage", "Onyx", "Plasma", "Radar", "Synth", "Turbo", "Phantom", "Cyan", "Spectrum", "Pulse", "Cobalt", "Laser",
 "Magma", "Nickel", "Orbit", "Proton", "Mercury", "Scanner", "Titan", "Ultra", "Photon", "Hacker", "Cyclone", "Storm", "Ether",
 "Unit", "Core", "Arcade", "Bit",
];
/** The server names executors in Russian by launch order; in English the same ordinal gives the English name. */
export function displayAgentName(name: string | undefined, ordinal: number | undefined, lang: Lang): string | undefined {
 if (!name || lang === "ru" || !ordinal || ordinal < 1) return name;
 const n = Math.floor(ordinal), round = Math.floor((n - 1) / AGENT_NAMES_EN.length) + 1;
 const base = AGENT_NAMES_EN[(n - 1) % AGENT_NAMES_EN.length]!;
 return round === 1 ? base : base + " " + round;
}

const en = {
 deleteExecutor: "Delete", confirmExecutorDelete: "Delete?", confirmExecutorStop: "Stop and delete?", executorYes: "Yes", executorCancel: "Cancel", executorWorking: "Still running; you can delete it after it finishes", executorDeleteError: "Could not delete. Please try again.",
 // sections and chips
 results: "Results", sources: "Sources", createdMaterials: "Created materials", attachments: "Attachments", executors: "Executors", git: "Git",
 running: "running", total: "total",
 summaryShort: { running: (n: number) => n + " running", done: (n: number) => n + " finished", error: (n: number) => n + " failed", stopped: (n: number) => n + " stopped" },
 summaryLong: { running: (n: number) => "Running " + n, done: (n: number) => "Finished " + n, error: (n: number) => "Failed " + n, stopped: (n: number) => "Stopped " + n },
 chipGitTitle: "Changes not on GitHub yet. Click to open the diff",
 chipEmpty: "Nothing here yet",
 openSection: "Show", closeSection: "Hide",
 more: (n: number) => n + " more",
 viewAll: "View all", viewAllCount: (n: number) => "View all " + n,
 recentCommits: "Recent commits",
 noCommits: "This branch has no commits yet.",
 commitsUnavailable: "Commit history is unavailable.",
 publishedUnavailable: "Published branch is unavailable.",
 publishedPending: "Not released yet", publishedSynced: "All on GitHub",
 // pending (only with a deploy mark): the unreleased commits already on GitHub; threads 0 means they are only in the base branch.
 commitCount: (n: number) => n + " " + pl("en", n, ["commit", "commits"], ["", "", ""]),
 unreleasedWhere: (commits: number, threads: number, pending = 0) => pending && pending === commits ? "all on GitHub, awaiting deploy"
  : [threads ? "in " + threads + " " + pl("en", threads, ["thread", "threads"], ["", "", ""]) : "", pending ? "on GitHub awaiting deploy: " + pending : ""].filter(Boolean).join(" · "),
 publishedDeployed: "All deployed",
 threadWorkTitle: "Done in threads", threadWorkWhere: (threads: number, base: string) => "in " + threads + " " + pl("en", threads, ["thread", "threads"], ["", "", ""]) + " · not in " + base + " yet",
 serverCheck: "Check server",
 serverOn: "On server:",
 serverChecked: (time: string) => "checked " + time,
 serverLastOk: (time: string) => "last success " + time,
 sharedWhere: "Where the latest commit is", markLocal: "Local", markServer: "Server",
 markState: { yes: "has it", no: "does not have it", unknown: "no data" },
 unreleasedTitle: "Not released", unreleasedKinds: "What is inside", rollbackTitle: "Earlier releases",
 rollbackSince: (when: string) => "on server since " + when, rollbackUntil: (when: string) => "on server until " + when,
 learn: "Learn more", learnAria: (hash: string) => "Commit " + hash + " on GitHub", githubAll: "View all on GitHub", githubAllAria: "Branch history on GitHub",
 rollback: "Roll back", rollbackConfirm: (hash: string) => "Roll back to " + hash + "?", rollbackYes: "Roll back",
 rollbackSending: "Sending…", rollbackSent: "Sent", rollbackSentLabel: "Rollback task sent", rollbackError: "Could not send the task. Try again.",
 serverNotChecked: "not checked yet",
 serverError: { failed: "Server did not answer", timeout: "Server did not answer in 15 s", "bad-output": "Server did not return a commit", "not-found": "Server commit not found in the project", "not-ancestor": "Server commit is not in the base branch" },
 publishedAdded: "Added lines",
 publishedRemoved: "Removed lines",
 publishedCountUnavailable: "unavailable",
 commitType: {
  fix: "Fix", feature: "Feature", ui: "Interface", content: "Content", refactor: "Refactor",
  docs: "Docs", chore: "Maintenance", deploy: "Release", security: "Security",
  performance: "Performance", tests: "Tests", revert: "Revert", merge: "Merge", change: "Change",
 },
 moreTitle: "Open the full list in the right panel",
 loading: "Loading…",
 emptyAgents: "No subagents yet.",
 emptyResults: "Documents this chat creates appear here.",
 emptySources: "Files and images you attach to the chat.",
 emptyExecutors: "No subagents or child threads yet.",
 partial: "Reading history, the list will fill in.",
 // git
 gitLoading: "git…", notGit: "not a git repository", noEnv: "no working folder", gitError: "git: could not count",
 noChanges: "no changes",
 files: (n: number) => n + " " + pl("en", n, ["file", "files"], ["", "", ""]),
 commits: (n: number) => n + " " + pl("en", n, ["commit", "commits"], ["", "", ""]),
 gitHint: (o: { added: number; removed: number; commits: number; base: string; baseRef: string | null; truncated: boolean }) =>
  "uncommitted: +" + o.added + " −" + o.removed + " · not pushed: " + o.commits + " " + pl("en", o.commits, ["commit", "commits"], ["", "", ""]) +
  (o.base === "upstream" ? " (against " + o.baseRef + ")" : o.base === "merge-base" ? " (no remote branch, base " + o.baseRef + ")" : " (no remote branch)") +
  (o.truncated ? " · some files were not counted" : ""),
 openChanges: "open changes",
 gitAria: (branch: string, summary: string) => "Git: " + branch + ", " + summary + ". Open changes",
 gitSummary: (a: number, r: number, f: number) => "added " + a + ", removed " + r + ", " + f + " " + pl("en", f, ["file", "files"], ["", "", ""]),
 changedFiles: "Changed files",
 moreFiles: (n: number) => "and " + n + " more",
 binary: "binary",
 // executors
 stateRunning: "Running", stateDone: "Done", stateError: "Error", stateStopped: "Stopped",
 subagent: "Subagent", childThread: "Child thread",
 openThread: "Open thread", showInChat: "Show in chat", details: "Details in panel",
 errReason: "Reason", errNone: "Reason not recorded", errLimit: "Model limit reached", errContext: "Context size exceeded", errStopped: "Stopped by the user or the lead", errNetwork: "Network or service unavailable",
 errReset: (clock: string, zone: string) => "resets at " + clock + (zone ? " " + zone : ""),
 whatWasDone: "What was done", noSummary: "No summary recorded", showFull: "Show all", collapse: "Collapse",
 acceptance: "Acceptance", startedAt: (t: string) => "Started at " + t,
 model: "Model", runTime: "Run time", toolCalls: "Tool calls", tokens: "Tokens", kind: "Kind",
 kindSubagent: "subagent", kindThread: "child thread",
 asLeader: (m: string) => "same as lead (" + m + ")",
 modelActual: (m: string) => "Actual model: " + m,
 modelRequested: (m: string) => "Model set at launch: " + m,
 modelInherited: "No model set at launch: the executor took the lead's model",
 expand: "Show result", collapseRow: "Hide result",
 action: { command: "Running", read: "Reading", edit: "Editing", search: "Searching", web: "Browsing", tool: "Using", think: "Thinking", agent: "Delegating" } as Record<string, string>,
 starting: "Starting…",
 // materials
 open: "Open", copyPath: "Copy path", copied: "Copied", remove: "Remove",
 removeAria: (t: string) => "Remove: " + t, openAria: (t: string) => "Open: " + t, copyAria: (t: string) => "Copy path: " + t,
 previewAria: (t: string) => "Preview: " + t,
 noEnvironment: "This chat has no working environment",
 archive: "Archive", archiveCount: (n: number) => "Archive" + (n ? " (" + n + ")" : ""),
 cancel: "Cancel", restore: "Restore",
 archiveEmpty: "Nothing in the archive yet.",
 updateFailed: "Could not refresh: ", retry: "Retry",
 olderMaybe: "Earlier messages may contain more materials.", loadOlder: "Load earlier messages", historyLimit: "History limit reached.",
 pickFile: "Pick a file in the widget.", previewTab: "Preview",
 sidecar: (name: string) => "macOS service file. Showing " + name + ".",
 agentNotChosen: "No agent selected.", agentNotFound: "This executor is not in the chat history.", summaryPending: "No summary published yet.", agentWork: "Agent work",
 // remove dialog
 removeTitle: "Remove material?",
 removeText: "Keep the entry in the archive or delete it from the list. The file itself stays where it is.",
 toArchive: "Move to archive", deleteFromList: "Delete from list",
 // widget chrome
 widgetLabel: "Chat widget",
};
export type Dict = typeof en;

const ru: Dict = {
 deleteExecutor: "Удалить", confirmExecutorDelete: "Удалить?", confirmExecutorStop: "Остановить и удалить?", executorYes: "Да", executorCancel: "Отмена", executorWorking: "Ещё работает, удалить можно после завершения", executorDeleteError: "Не удалось удалить. Попробуйте ещё раз.",
 results: "Результаты", sources: "Источники", createdMaterials: "Созданные материалы", attachments: "Вложения", executors: "Исполнители", git: "Git",
 running: "работает", total: "всего",
 summaryShort: { running: n => n + " в работе", done: n => n + " завершили", error: n => n + " с ошибкой", stopped: n => n + " " + pluralRu(n, "остановлен", "остановлено", "остановлено") },
 summaryLong: { running: n => "В работе " + n, done: n => "Завершили " + n, error: n => "С ошибкой " + n, stopped: n => "Остановлено " + n },
 chipGitTitle: "Изменения, которых ещё нет на GitHub. Нажмите, чтобы открыть",
 chipEmpty: "Пока пусто",
 openSection: "Показать", closeSection: "Скрыть",
 more: n => "ещё " + n,
 viewAll: "Посмотреть всё", viewAllCount: n => "Посмотреть все " + n,
 recentCommits: "Последние коммиты",
 noCommits: "В этой ветке пока нет коммитов.",
 commitsUnavailable: "История коммитов недоступна.",
 publishedUnavailable: "Опубликованная ветка недоступна.",
 publishedPending: "Ещё не выпущено", publishedSynced: "Всё на GitHub",
 commitCount: n => n + " " + pluralRu(n, "коммит", "коммита", "коммитов"),
 unreleasedWhere: (commits, threads, pending = 0) => pending && pending === commits ? "все на GitHub, ждут выкладки"
  : [threads ? "в " + threads + " " + pluralRu(threads, "треде", "тредах", "тредах") : "", pending ? "на GitHub ждут выкладки: " + pending : ""].filter(Boolean).join(" · "),
 publishedDeployed: "Всё выпущено",
 threadWorkTitle: "Сделано в тредах", threadWorkWhere: (threads, base) => "в " + threads + " " + pluralRu(threads, "треде", "тредах", "тредах") + " · ещё не в " + base,
 serverCheck: "Проверить сервер",
 serverOn: "На сервере:",
 serverChecked: time => "проверено " + time,
 serverLastOk: time => "последняя удачная " + time,
 sharedWhere: "Где последний коммит", markLocal: "Локально", markServer: "Сервер",
 markState: { yes: "есть", no: "нет", unknown: "нет данных" },
 unreleasedTitle: "Не выпущено", unreleasedKinds: "Состав", rollbackTitle: "Прошлые выпуски",
 rollbackSince: when => "на сервере с " + when, rollbackUntil: when => "на сервере до " + when,
 learn: "Узнать", learnAria: hash => "Коммит " + hash + " на GitHub", githubAll: "Посмотреть все на GitHub", githubAllAria: "История ветки на GitHub",
 rollback: "Откатиться", rollbackConfirm: hash => "Откатить на " + hash + "?", rollbackYes: "Откатить",
 rollbackSending: "Отправляю…", rollbackSent: "Отправлено", rollbackSentLabel: "Задание на откат отправлено", rollbackError: "Не удалось отправить задание. Попробуйте ещё раз.",
 serverNotChecked: "ещё не проверено",
 serverError: { failed: "Сервер не ответил", timeout: "Сервер не ответил за 15 с", "bad-output": "Сервер вернул не коммит", "not-found": "Коммит сервера не найден в проекте", "not-ancestor": "Коммит сервера не из базовой ветки" },
 publishedAdded: "Добавлено строк",
 publishedRemoved: "Удалено строк",
 publishedCountUnavailable: "нет данных",
 commitType: {
  fix: "Исправление", feature: "Фича", ui: "Интерфейс", content: "Контент", refactor: "Рефакторинг",
  docs: "Документация", chore: "Обслуживание", deploy: "Выпуск", security: "Безопасность",
  performance: "Оптимизация", tests: "Тесты", revert: "Откат", merge: "Слияние", change: "Изменение",
 },
 moreTitle: "Открыть весь список в правой панели",
 loading: "Загрузка…",
 emptyAgents: "Субагентов пока нет.",
 emptyResults: "Здесь появятся материалы, созданные этим чатом.",
 emptySources: "Файлы и изображения, которые вы прикрепляете к чату.",
 emptyExecutors: "Субагентов и дочерних тредов пока не было.",
 partial: "История читается, список дополнится.",
 gitLoading: "git…", notGit: "не git-репозиторий", noEnv: "нет рабочей папки", gitError: "git: не удалось посчитать",
 noChanges: "нет изменений",
 files: n => n + " " + pluralRu(n, "файл", "файла", "файлов"),
 commits: n => n + " " + pluralRu(n, "коммит", "коммита", "коммитов"),
 gitHint: o => "не закоммичено: +" + o.added + " −" + o.removed + " · не отправлено: " + o.commits + " " + pluralRu(o.commits, "коммит", "коммита", "коммитов") +
  (o.base === "upstream" ? " (относительно " + o.baseRef + ")" : o.base === "merge-base" ? " (ветки на сервере нет, база — " + o.baseRef + ")" : " (нет ветки на сервере)") +
  (o.truncated ? " · часть файлов не посчитана" : ""),
 openChanges: "открыть изменения",
 gitAria: (branch, summary) => "Git: " + branch + ", " + summary + ". Открыть изменения",
 gitSummary: (a, r, f) => "добавлено " + a + ", удалено " + r + ", " + f + " " + pluralRu(f, "файл", "файла", "файлов"),
 changedFiles: "Изменённые файлы",
 moreFiles: n => "и ещё " + n,
 binary: "двоичный",
 stateRunning: "Работает", stateDone: "Готово", stateError: "Ошибка", stateStopped: "Остановлен",
 subagent: "Субагент", childThread: "Дочерний тред",
 openThread: "Открыть тред", showInChat: "Показать в чате", details: "Подробнее в панели",
 errReason: "Причина", errNone: "Причина не записана", errLimit: "Кончился лимит модели", errContext: "Превышен размер контекста", errStopped: "Остановлен пользователем или ведущим", errNetwork: "Сеть или сервис недоступны",
 errReset: (clock, zone) => "сброс в " + clock + (zone ? " " + zone : ""),
 whatWasDone: "Что сделано", noSummary: "Итог не записан", showFull: "Показать полностью", collapse: "Свернуть",
 acceptance: "Приёмка", startedAt: t => "Запущен в " + t,
 model: "Модель", runTime: "Время работы", toolCalls: "Вызовы инструментов", tokens: "Токены", kind: "Тип",
 kindSubagent: "субагент", kindThread: "дочерний тред",
 asLeader: m => "как у ведущего (" + m + ")",
 modelActual: m => "Фактическая модель: " + m,
 modelRequested: m => "Модель указана при запуске: " + m,
 modelInherited: "Модель при запуске не указана: исполнитель взял модель ведущего",
 expand: "Показать итог", collapseRow: "Скрыть итог",
 action: { command: "Команда", read: "Читает", edit: "Правит", search: "Ищет", web: "В сети", tool: "Инструмент", think: "Думает", agent: "Поручает" },
 starting: "Запускается…",
 open: "Открыть", copyPath: "Скопировать путь", copied: "Скопировано", remove: "Убрать",
 removeAria: t => "Убрать: " + t, openAria: t => "Открыть: " + t, copyAria: t => "Скопировать путь: " + t,
 previewAria: t => "Предпросмотр: " + t,
 noEnvironment: "У чата нет рабочего окружения",
 archive: "Архив", archiveCount: n => "Архив" + (n ? " (" + n + ")" : ""),
 cancel: "Отмена", restore: "Вернуть",
 archiveEmpty: "В архиве пока нет материалов.",
 updateFailed: "Не удалось обновить: ", retry: "Повторить",
 olderMaybe: "В более ранних сообщениях могут быть другие материалы.", loadOlder: "Загрузить более ранние сообщения", historyLimit: "Достигнут предел просмотра истории.",
 pickFile: "Выберите файл в виджете.", previewTab: "Просмотр",
 sidecar: name => "Служебный файл macOS. Показан " + name + ".",
 agentNotChosen: "Агент не выбран.", agentNotFound: "Исполнитель не найден в истории чата.", summaryPending: "Итог пока не опубликован.", agentWork: "Работа агента",
 removeTitle: "Убрать материал?",
 removeText: "Можно сохранить запись в архиве или удалить её из списка. Сам файл останется на месте.",
 toArchive: "В архив", deleteFromList: "Удалить из списка",
 widgetLabel: "Виджет чата",
};

export const DICT: Record<Lang, Dict> = { en, ru };
export const dict = (lang: Lang): Dict => DICT[lang];

/** "11 дек, 12:38" / "Dec 11, 12:38": day, short month without a dot, 24-hour time in the local zone. */
export function dateTime(at: number, lang: Lang, timeZone?: string): string {
 const part = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(lang === "ru" ? "ru-RU" : "en-US", { ...o, timeZone }).format(at);
 const day = part({ day: "numeric" }), month = part({ month: "short" }).replace(/\.$/, "");
 return (lang === "ru" ? day + " " + month : month + " " + day) + ", " + part({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

/** The message the rollback button sends to the thread's agent. */
export function rollbackTask(lang: Lang, entry: { hash: string; subject: string | null; since: number | null; until: number | null }, timeZone?: string): string {
 const subject = entry.subject ?? "";
 if (lang === "ru") {
  const when = entry.since !== null ? "с " + dateTime(entry.since, lang, timeZone) : entry.until !== null ? "до " + dateTime(entry.until, lang, timeZone) : "раньше";
  return "Откати production этого проекта на коммит " + entry.hash + " («" + subject + "»), он работал на сервере " + when + ". Действуй по правилам отката проекта из ARCHITECTURE.md и документов выпуска: проверь совместимость миграций и данных, сделай резервную точку, после отката проверь сервер и назови работающий коммит. Если откат небезопасен, остановись и объясни почему.";
 }
 const when = entry.since !== null ? "since " + dateTime(entry.since, lang, timeZone) : entry.until !== null ? "until " + dateTime(entry.until, lang, timeZone) : "earlier";
 return "Roll production of this project back to commit " + entry.hash + " (\"" + subject + "\"); it ran on the server " + when + ". Follow the project's rollback rules from ARCHITECTURE.md and the release docs: check that migrations and data are compatible, make a backup point, check the server after the rollback and name the running commit. If the rollback is unsafe, stop and explain why.";
}

/** Server-side strings (CLI, errors, notices) follow the same setting. */
export const SERVER_TEXT: Record<Lang, { notArtifact: string; limit: string; indexLimited: string; partialHistory: string; notFound: string; badPath: string }> = {
 en: {
  notArtifact: "Add a meaningful document or artifact. Code, configs, README, logs and test files do not belong here.",
  limit: "Limit reached: 200 materials.",
  indexLimited: "The index keeps at most 1000 materials.",
  partialHistory: "History was read partly: the first 20 pages from the newest messages.",
  notFound: "This material is not in this chat.",
  badPath: "Invalid path",
 },
 ru: {
  notArtifact: "Добавьте содержательный документ или артефакт. Код, конфиги, README, логи и проверочные файлы сюда не входят.",
  limit: "Достигнут лимит: 200 материалов.",
  indexLimited: "Индекс ограничен 1000 материалами.",
  partialHistory: "История прочитана частично: первые 20 страниц от новых сообщений.",
  notFound: "Материал не найден в этом чате.",
  badPath: "Недопустимый путь",
 },
};
