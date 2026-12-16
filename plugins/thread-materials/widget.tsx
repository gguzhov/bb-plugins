import { Fragment, useCallback, useEffect, useLayoutEffect, useId, useRef, useState, type FocusEvent as ReactFocusEvent, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { experimental_copyToClipboard as copyToClipboard } from "@get-bb/plugin-sdk/app";
import { Icon } from "./components/ui/icon";
import { usePortalScopeProps } from "./lib/portal-scope";
import type { Material } from "./model";
import type { GitChanges } from "./git-stats";
import { executorDeleteAction, actionText, cardRows, elapsedMs, executorCounts, executorSummary, formatCalls, formatClock, formatDuration, formatTokens, resolveModel, stateLabel, ticketCodes, type Executor } from "./agents";
import { explainError } from "./agent-error";
import { commitKinds, commitPresentation, dateTime, displayAgentName, type Dict, type Lang } from "./i18n";
import { chipSummary, githubCommitUrl, githubHistoryUrl, placePopover, readState, rollbackStep, toggle, visibleRows, writeState, type RollbackStep, type SectionId, type WidgetState } from "./widget-state";
import { isImageHref, MaterialIcon, useThumbnail } from "./MaterialIcon";
import { CARD_SCAN_EVENT } from "./card-chrome";

export type GitState = GitChanges | { kind: "no-env" } | null;
export type WidgetData = { materials: Material[]; executors: Executor[]; leaderModel: string | null; executorsPartial: boolean; hostId: string | null };

const storage = () => { try { return window.localStorage; } catch { return null; } };

/** Ticks every second while `active`, so a running agent's timer moves without a reload. */
function useTicker(active: boolean): number {
 const [now, setNow] = useState(() => Date.now());
 useEffect(() => { if (!active) return; setNow(Date.now()); const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [active]);
 return now;
}

// ---------- hover cards ----------

/** Open on hover (after a short delay) and on keyboard focus; close on leave, blur or Escape. */
function useHover(delay = 250) {
 const [open, setOpen] = useState(false);
 const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
 const clear = () => { if (timer.current) clearTimeout(timer.current); timer.current = null; };
 useEffect(() => clear, []);
 const close = useCallback(() => { clear(); setOpen(false); }, []);
 const bind = {
  onPointerEnter: (e: ReactPointerEvent) => { if (e.pointerType === "touch") return; clear(); timer.current = setTimeout(() => setOpen(true), delay); },
  onPointerLeave: () => close(),
  onFocus: (e: ReactFocusEvent<HTMLElement>) => { if (e.target === e.currentTarget && e.currentTarget.matches(":focus-visible")) setOpen(true); },
  onBlur: () => close(),
 };
 return { open, close, bind };
}

/** A small card next to its anchor, portaled to the body with position:fixed; never takes pointer events. */
function HoverCard({ anchor, open, id, children, wide = false }: { anchor: RefObject<HTMLElement | null>; open: boolean; id: string; children: ReactNode; wide?: boolean }) {
 const ref = useRef<HTMLDivElement>(null);
 const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
 const scope = usePortalScopeProps();
 useLayoutEffect(() => {
  if (!open) { setPos(null); return; }
  const a = anchor.current?.getBoundingClientRect(), r = ref.current?.getBoundingClientRect();
  if (a && r) setPos(placePopover(a, { width: r.width, height: r.height }, { width: window.innerWidth, height: window.innerHeight }));
 }, [open, anchor, children]);
 if (!open) return null;
 return createPortal(<div ref={ref} id={id} role="tooltip" {...scope} data-bb-plugin="thread-materials" className={"tm-pop" + (wide ? " tm-pop-wide" : "")} style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999, visibility: pos ? "visible" : "hidden" }}>{children}</div>, document.body);
}

// ---------- chips ----------

/** "2 в работе · 5 готово · 1 с ошибкой": running in the active colour with a live dot, errors in the error colour. */
function SummaryText({ parts, form }: { parts: ReturnType<typeof executorSummary>; form: "short" | "long" }) {
 return <>{parts.map((p, i) => <span key={p.state} className={"tm-sum-part tm-sum-" + p.state} data-sum={p.state}>
  {p.state === "running" && <span className="tm-chip-live" aria-hidden="true" />}{p.text}{i < parts.length - 1 && <span className="tm-sum-sep" aria-hidden="true">·</span>}
 </span>)}</>;
}

function SectionChip({ id, icon, label, text, tip, failed = false, aria, open, onToggle, chipRef, registerClose, running = false, gitReady = false }: {
 id: SectionId; icon: string; label: string; text?: string; tip?: string; failed?: boolean; aria?: string; open: boolean;
 onToggle: (id: SectionId) => void; chipRef: (el: HTMLButtonElement | null) => void;
 registerClose: (fn: () => void) => () => void; running?: boolean; gitReady?: boolean;
}) {
 const anchor = useRef<HTMLButtonElement>(null);
 const tipId = useId();
 const hover = useHover(350);
 useEffect(() => registerClose(hover.close), [registerClose, hover.close]);
 return <>
  <button ref={element => { anchor.current = element; chipRef(element); }} type="button" className="tm-chip" data-section={id} aria-expanded={open}
   aria-controls={open ? "tm-sec-" + id : undefined} aria-label={aria ? label + ": " + aria : label}
   aria-describedby={hover.open ? tipId : undefined} data-tm-git-ready={gitReady ? "" : undefined} onClick={() => { hover.close(); onToggle(id); }} {...hover.bind}>
   <Icon name={icon} aria-hidden />{text && <span className="tm-chip-count" aria-hidden="true">{text}</span>}
   {running && <span className="tm-chip-live" aria-hidden="true" />}{failed && <span className="tm-chip-fail" data-testid="tm-chip-fail" aria-hidden="true" />}
  </button>
  <HoverCard anchor={anchor} open={hover.open} id={tipId}><span className="tm-chip-label">{label}</span>{tip && <span className="tm-chip-tip" data-testid="tm-chip-tip">{tip}</span>}</HoverCard>
 </>;
}

type Published = NonNullable<Extract<GitChanges, { kind: "ok" }>["published"]>;

/** "+40 −3" in the theme's colours, spelled out for screen readers; null is "no data". */
function LineCounts({ added, removed, t }: { added: number | null; removed: number | null; t: Dict }) {
 const counts = [
  { value: added, sign: "+", label: t.publishedAdded, tone: "add" },
  { value: removed, sign: "−", label: t.publishedRemoved, tone: "del" },
 ];
 return <span className="tm-published-lines">{counts.map(({ value, sign, label, tone }) => <span key={sign} className={value === null ? "tm-git-unknown" : "tm-git-" + tone}>
  <span className="sr-only">{label + ": " + (value ?? t.publishedCountUnavailable)}</span>
  <span aria-hidden="true">{value === null ? "—" : sign + value}</span>
 </span>)}</span>;
}

/** What is not released yet: how many commits, their lines in total, where they are and of what kinds. Released: one line.
    With a deploy mark (project.pending set) "released" means deployed, otherwise on GitHub. */
function UnreleasedSummary({ published, t }: { published: Published; t: Dict }) {
 const p = published.project;
 if (!published.unreleased) return <p className="tm-unreleased-done"><Icon name="Check" aria-hidden />{p?.pending !== undefined ? t.publishedDeployed : t.publishedSynced}</p>;
 return <WorkSummary title={p ? t.unreleasedTitle : t.publishedPending} count={p?.commits} added={published.added} removed={published.removed} where={p && t.unreleasedWhere(p.commits, p.threads, p.pending)} commits={published.commits} t={t} />;
}

/** A heading, how many commits, their lines in total, where they are and of what kinds. */
function WorkSummary({ title, count, added, removed, where, commits, t }: { title: string; count: number | undefined; added: number | null; removed: number | null; where: string | undefined; commits: Published["commits"]; t: Dict }) {
 // The kinds need every commit, so they always add up to the number above; three commits or fewer show their kinds in the list itself.
 const kinds = count !== undefined && count > 3 && count === commits.length ? commitKinds(commits.map(c => c.subject), t) : [];
 return <div data-testid="tm-unreleased">
  <p className="tm-published-h">{title}</p>
  <p className="tm-unreleased-total">{count !== undefined && <span>{t.commitCount(count)}</span>}<LineCounts added={added} removed={removed} t={t} /></p>
  {where && <p className="tm-published-note">{where}</p>}
  {kinds.length > 0 && <p className="tm-unreleased-kinds"><span className="sr-only">{t.unreleasedKinds + ": "}</span>{kinds.map(([type, n], i) => <Fragment key={type}>{i > 0 && " · "}<span>{type + " " + n}</span></Fragment>)}</p>}
 </div>;
}

/** Commits that are ready in the project's threads and not in the base branch yet (only with a deploy mark: without one they are the unreleased ones). */
function ThreadWorkSummary({ published, work, t }: { published: Published; work: NonNullable<Published["threads"]>; t: Dict }) {
 return <WorkSummary title={t.threadWorkTitle} count={work.commits} added={work.added} removed={work.removed} where={t.threadWorkWhere(work.threads, published.ref.replace(/^[^/]+\//, ""))} commits={work.list} t={t} />;
}

/** Right panel: every unreleased commit of the project with its lines, then every commit still in the threads. */
export function UnreleasedList({ git, t }: { git: GitState; t: Dict }) {
 const published = git?.kind === "ok" ? git.published : undefined, work = published?.threads;
 if (!published?.project || !published.unreleased && !work) return null;
 const list = (commits: Published["commits"], total: number) => <>
  <GitCommitList commits={commits} t={t} published />
  {total > commits.length && <p className="tm-published-note">{t.more(total - commits.length)}</p>}
 </>;
 return <>
  <div className="tm-unreleased-all"><UnreleasedSummary published={published} t={t} />{published.unreleased && list(published.commits, published.project.commits)}</div>
  {work && <div className="tm-unreleased-all"><ThreadWorkSummary published={published} work={work} t={t} />{list(work.list, work.commits)}</div>}
 </>;
}

export function GitCommitList({ commits, limit, t, published = false }: { commits: Extract<GitChanges, { kind: "ok" }>["recentCommits"]; limit?: number; t: Dict; published?: boolean }) {
 if (published) {
  if (!commits?.length) return <p className="tm-empty" role="status">{t.commitsUnavailable}</p>;
  return <ul className="tm-published-commits" aria-label={t.recentCommits}>
   {commits.slice(0, limit).map(commit => {
    const { type, title } = commitPresentation(commit.subject, t);
    return <li key={commit.hash}>
     <div className="tm-published-meta"><code dir="ltr">{commit.hash.slice(0, 7)}</code><span>{type}</span>{commit.added !== undefined && commit.removed !== undefined && <LineCounts added={commit.added} removed={commit.removed} t={t} />}</div>
     <span className="tm-published-subject">{title || "–"}</span>
    </li>;
   })}
  </ul>;
 }
 return <div className="tm-git-history">
  <p className="tm-pop-h">{t.recentCommits}</p>
  {commits?.length ? <ul aria-label={t.recentCommits}>
   {commits.slice(0, limit).map(commit => <li key={commit.hash}><code>{commit.hash}</code><span>{commit.subject || "–"}</span></li>)}
  </ul> : <p className="tm-empty">{commits ? t.noCommits : t.commitsUnavailable}</p>}
 </div>;
}

type ServerState = NonNullable<Extract<GitChanges, { kind: "ok" }>["server"]>;
type SharedState = NonNullable<Extract<GitChanges, { kind: "ok" }>["shared"]>;
type DeployEntry = ServerState["history"][number];

/** A check, a cross or a dash (unknown) with its place name; the state is also spelled out for screen readers. */
function Mark({ label, value, t }: { label: string; value: boolean | null; t: Dict }) {
 const state = value === null ? "unknown" : value ? "yes" : "no";
 return <span className="tm-shared-mark" data-state={state}>
  <Icon name={value === null ? "Minus" : value ? "Check" : "X"} aria-hidden /><span>{label}</span><span className="sr-only">{": " + t.markState[state]}</span>
 </span>;
}

/** The latest commit of the base branch on GitHub and where it is: GitHub, the project folder, the server.
    With a server command: the check button and the time of the last check; auto-checks while the Git section is open (the host limits how often it really runs). */
function SharedGroup({ name, shared, server, onCheck, visible, t, lang }: { name: string; shared: SharedState; server: ServerState | undefined; onCheck: (mode: "auto" | "now") => Promise<void>; visible: boolean; t: Dict; lang: Lang }) {
 const [busy, setBusy] = useState(false);
 const run = useCallback(async (mode: "auto" | "now") => { setBusy(true); try { await onCheck(mode); } catch { /* the group keeps the last state */ } finally { setBusy(false); } }, [onCheck]);
 const checkable = !!server;
 useEffect(() => {
  if (!visible || !checkable) return;
  void run("auto");
  const timer = setInterval(() => { if (!document.hidden) void run("auto"); }, 60000);
  return () => clearInterval(timer);
 }, [visible, checkable]); // eslint-disable-line react-hooks/exhaustive-deps
 const checking = busy || !!server?.checking;
 const when = server && (server.checkedAt ? (server.error ? t.serverLastOk : t.serverChecked)(dateTime(server.checkedAt, lang)) : t.serverNotChecked);
 return <div className="tm-published-group tm-published-server" data-testid="tm-server">
  <div className="tm-published-server-head">
   <p className="tm-published-ref" title={shared.subject}><Icon name="GitBranch" aria-hidden /><code dir="ltr">{name}</code><code className="tm-shared-pill" dir="ltr">{shared.short}</code></p>
   {server && <button type="button" className="tm-published-check" aria-label={t.serverCheck} title={t.serverCheck} aria-busy={checking} disabled={checking} onClick={() => void run("now")}>
    {checking ? <span className="tm-spinner" aria-hidden /> : <Icon name="RefreshCw" aria-hidden />}
   </button>}
  </div>
  {/* The commit is read from the branch on GitHub, so GitHub always has it. */}
  <p className="tm-shared-marks" aria-label={t.sharedWhere} data-testid="tm-shared-marks">
   <Mark label="GitHub" value={true} t={t} /><Mark label={t.markLocal} value={shared.local} t={t} /><Mark label={t.markServer} value={shared.server} t={t} />
  </p>
  {server && <p className="tm-published-note">{server.error && <span className="tm-published-server-error">{t.serverError[server.error]} · </span>}{when}</p>}
 </div>;
}

/** Rollback rows on this page, by journal entry: a sent task stays sent, and an open question survives the row leaving the list for a moment (a slow git read under load). */
const rollbackRows = new Map<string, "confirm" | "sent">();

/** Opens a GitHub page the way the plugin opens any web link. */
const openWeb = (url: string) => { window.open(url, "_blank", "noopener,noreferrer"); };

function RollbackRow({ entry, github, t, lang, onRollback }: { entry: DeployEntry; github: string | null; t: Dict; lang: Lang; onRollback: (hash: string) => Promise<void> }) {
 const key = entry.hash + ":" + entry.since;
 const [step, setStep] = useState<RollbackStep>(() => rollbackRows.get(key) ?? "idle"), [failed, setFailed] = useState(false);
 const cancel = useRef<HTMLButtonElement>(null), pressed = useRef(false);
 const move = (action: Parameters<typeof rollbackStep>[1]) => setStep(s => {
  const next = rollbackStep(s, action);
  if (next === "idle") rollbackRows.delete(key); else rollbackRows.set(key, next === "sent" ? "sent" : "confirm");
  return next;
 });
 // Focus goes to Cancel only after the user's own press: a held Enter must not confirm, and a row that comes back must not steal focus.
 useEffect(() => { if (step === "confirm" && pressed.current) { pressed.current = false; cancel.current?.focus(); } }, [step]);
 const since = entry.since !== null ? t.rollbackSince(dateTime(entry.since, lang)) : entry.until !== null ? t.rollbackUntil(dateTime(entry.until, lang)) : "";
 const send = async () => {
  if (step !== "confirm" || rollbackRows.get(key) === "sent") return;
  move("yes"); setFailed(false);
  try { await onRollback(entry.hash); move("done"); }
  catch { setFailed(true); move("fail"); }
 };
 const asking = step === "confirm" || step === "sending", sent = step === "sent";
 const page = githubCommitUrl(github, entry.hash);
 return <li className="tm-rollback">
  <div className="tm-published-meta"><code dir="ltr">{entry.short}</code>{since && <span>{since}</span>}</div>
  <span className="tm-published-subject">{entry.subject || "–"}</span>
  {(!asking || page) && <div className="tm-rollback-acts">
   {!asking && <button type="button" className="tm-rollback-btn" data-sent={sent ? "" : undefined} disabled={sent} aria-label={sent ? t.rollbackSentLabel : t.rollback + " " + entry.short} onClick={() => { setFailed(false); pressed.current = true; move("press"); }}>{sent ? t.rollbackSent : t.rollback}</button>}
   {page && <button type="button" className="tm-rollback-learn" aria-label={t.learnAria(entry.short)} onClick={() => openWeb(page)}>{t.learn}</button>}
  </div>}
  {asking && <div className="tm-exec-confirm tm-rollback-confirm" role="group" aria-label={t.rollbackConfirm(entry.short)}>
   <span>{t.rollbackConfirm(entry.short)}</span>
   <button type="button" className="tm-textact tm-danger" disabled={step === "sending"} onClick={() => void send()}>{step === "sending" ? t.rollbackSending : t.rollbackYes}</button>
   <button type="button" ref={cancel} className="tm-textact" disabled={step === "sending"} onClick={() => move("cancel")}>{t.executorCancel}</button>
  </div>}
  {failed && <p className="tm-exec-delete-error" role="alert">{t.rollbackError}</p>}
 </li>;
}

/** Earlier server commits behind one line; opens by itself when a rollback question is still waiting for an answer. */
function RollbackGroup({ history, github, branch, t, lang, onRollback }: { history: DeployEntry[]; github: string | null; branch: string; t: Dict; lang: Lang; onRollback: (hash: string) => Promise<void> }) {
 const [open, setOpen] = useState(() => [...rollbackRows.values()].includes("confirm")), listId = useId();
 const allUrl = githubHistoryUrl(github, branch);
 return <div className="tm-published-group" data-testid="tm-rollback">
  <button type="button" className="tm-shared-toggle" aria-expanded={open} aria-controls={open ? listId : undefined} onClick={() => setOpen(o => !o)}>
   <Icon name={open ? "ChevronUp" : "ChevronDown"} aria-hidden /><span>{t.rollbackTitle + ": " + history.length}</span>
  </button>
  {open && <div id={listId}>
   <ul className="tm-published-commits" aria-label={t.rollbackTitle}>{history.map(entry => <RollbackRow key={entry.hash + ":" + entry.since} entry={entry} github={github} t={t} lang={lang} onRollback={onRollback} />)}</ul>
   {allUrl && <button type="button" className="tm-textact tm-github-all" aria-label={t.githubAllAria} onClick={() => openWeb(allUrl)}><Icon name="ExternalLink" aria-hidden />{t.githubAll}</button>}
  </div>}
 </div>;
}

function GitDetails({ git, t, lang, onCheckServer, onRollback, onViewAll, visible }: { git: GitState; t: Dict; lang: Lang; onCheckServer: (mode: "auto" | "now") => Promise<void>; onRollback: (hash: string) => Promise<void>; onViewAll: () => void; visible: boolean }) {
 const published = git?.kind === "ok" ? git.published : undefined;
 // "View all" counts what the right panel lists: the unreleased commits and the ones still in the threads.
 const work = published?.threads, total = (published?.unreleased ? published.project?.commits ?? 0 : 0) + (work?.commits ?? 0);
 const viewAll = <button type="button" className="tm-view-all" onClick={onViewAll}>{total > 3 ? t.viewAllCount(total) : t.viewAll}</button>;
 if (!git || git.kind !== "ok" || !published) {
  const message = !git ? t.gitLoading : git.kind === "not-git" ? t.notGit : git.kind === "no-env" ? t.noEnv : git.kind === "error" ? git.message : t.publishedUnavailable;
  return <><p className="tm-empty" role="status">{message}</p>{viewAll}</>;
 }
 const history = git.server?.history ?? [];
 return <div className="tm-published-git">
  <div className="tm-published-group"><UnreleasedSummary published={published} t={t} /></div>
  <div className="tm-published-group">
   {published.unreleased ? <GitCommitList commits={published.commits} limit={3} t={t} published />
    : work ? <><ThreadWorkSummary published={published} work={work} t={t} /><GitCommitList commits={work.list} limit={3} t={t} published /></>
    : <><p className="tm-published-h">{t.recentCommits}</p><GitCommitList commits={published.commits} limit={3} t={t} published /></>}
   {!(published.unreleased && work) && viewAll}
  </div>
  {published.unreleased && work && <div className="tm-published-group"><ThreadWorkSummary published={published} work={work} t={t} />{viewAll}</div>}
  {git.shared && <SharedGroup name={published.ref} shared={git.shared} server={git.server} onCheck={onCheckServer} visible={visible} t={t} lang={lang} />}
  {history.length > 0 && <RollbackGroup history={history} github={git.shared?.github ?? null} branch={published.ref} t={t} lang={lang} onRollback={onRollback} />}
 </div>;
}

// ---------- executors ----------

const isFallbackTitle = (title: string) => title === "Субагент" || title === "Дочерний тред";
function execTitle(x: Executor, t: Dict): string {
 if (isFallbackTitle(x.title)) return x.kind === "thread" ? t.childThread : t.subagent;
 return ticketCodes(x.title).name;
}

function StateIcon({ state }: { state: Executor["state"] }) {
 return <span className={"tm-exec-icon tm-exec-" + state} aria-hidden="true">{state === "running" ? <span className="tm-spinner" /> : state === "done" ? <Icon name="Check" /> : state === "error" ? <Icon name="CircleAlert" /> : <Icon name="CircleStop" />}</span>;
}

function ExecRow({ x, data, t, lang, now, expanded, onExpand, onThread, onChat, onDeleteExecutor, registerClose }: { x: Executor; onDeleteExecutor: (id: string) => Promise<void>; data: WidgetData; t: Dict; lang: Lang; now: number; expanded: boolean; onExpand: (id: string | null) => void; onThread: (id: string) => void; onChat: (seq: number) => void; registerClose: (fn: () => void) => () => void }) {
 const [confirmDelete,setConfirmDelete]=useState(false),[deleting,setDeleting]=useState(false),[deleteError,setDeleteError]=useState("");
 const blocked=executorDeleteAction(x)==="blocked";
 const requestDelete=()=>{hover.close();setDeleteError("");setConfirmDelete(true);};
 const ref = useRef<HTMLButtonElement>(null);
 const hover = useHover(400);
 useEffect(() => registerClose(hover.close), [registerClose, hover.close]);
 const name = displayAgentName(x.name, x.ordinal, lang), title = execTitle(x, t), model = resolveModel(x, data.leaderModel, lang);
 const running = x.state === "running", elapsed = elapsedMs(x, now);
 const action = running ? actionText(x.action, lang) : null;
 const meta = running ? [elapsed !== null ? formatClock(elapsed) : null, action ?? (x.kind === "thread" ? t.kindThread : t.starting)] : [model?.label, elapsed !== null ? formatDuration(elapsed, lang) : null];
 const popId = "tm-pop-" + x.id.replace(/[^a-z0-9_-]/gi, "-");
 const go = x.threadId ? <button type="button" className="tm-textact" onClick={() => onThread(x.threadId!)}><Icon name="MessageSquare" aria-hidden />{t.openThread}</button> : x.launchSeq != null ? <button type="button" className="tm-textact" onClick={() => onChat(x.launchSeq!)}><Icon name="MessageSquareText" aria-hidden />{t.showInChat}</button> : null;
 const reason = x.state === "error" ? explainError(x.error, lang) : null;
 const label = (name ? name + " — " : "") + title + " — " + stateLabel(x.state, lang) + (action ? ", " + action : "") + (reason ? ", " + reason.text : "");
 return <li className="tm-wx" onKeyDown={e=>{if(e.key==="Escape"&&confirmDelete&&!deleting){e.stopPropagation();setConfirmDelete(false);}}} data-state={x.state} data-expanded={expanded ? "" : undefined}>
  <button ref={ref} type="button" className="tm-exec-row tm-wx-row" aria-label={label} aria-expanded={expanded} aria-describedby={hover.open ? popId : undefined}
   onClick={() => { hover.close(); onExpand(expanded ? null : x.id); }} {...hover.bind}>
   <StateIcon state={x.state} />
   <span className="tm-wx-body">
    <span className="tm-wx-title">{name && <span className="tm-agent-name">{name}</span>}<span className="tm-wx-name">{title}</span></span>
    <span className="tm-wx-meta" data-live={running ? "" : undefined}>{meta.filter(Boolean).map((p, i) => <span key={i} className={i === 0 && running ? "tm-wx-clock" : i === 1 && running ? "tm-wx-action" : undefined}>{p}</span>)}</span>
    {reason && <span className="tm-wx-reason" data-kind={reason.kind} data-testid="tm-exec-reason" title={reason.full || undefined}>{reason.text}</span>}
   </span>
   <span className="tm-wx-chev" aria-hidden="true"><Icon name={expanded ? "ChevronUp" : "ChevronDown"} /></span>
  </button>
  <button type="button" className="tm-exec-delete tm-danger" aria-label={t.deleteExecutor+": "+title} title={blocked?t.executorWorking:t.deleteExecutor} disabled={blocked||deleting} onClick={requestDelete}><Icon name="X" aria-hidden /></button>
  {confirmDelete&&<div className="tm-exec-confirm" role="group" aria-label={t.confirmExecutorDelete}>
   <span>{running&&x.threadId?t.confirmExecutorStop:t.confirmExecutorDelete}</span>
   <button autoFocus className="tm-textact tm-danger" disabled={deleting||blocked} onClick={async()=>{setDeleting(true);setDeleteError("");try{await onDeleteExecutor(x.id);}catch{setDeleteError(t.executorDeleteError);}finally{setDeleting(false);}}}>{deleting?t.loading:t.executorYes}</button>
   <button className="tm-textact" disabled={deleting} onClick={()=>setConfirmDelete(false)}>{t.executorCancel}</button>
  </div>}
  {deleteError&&<p className="tm-exec-delete-error" role="alert">{deleteError}</p>}
  <HoverCard anchor={ref} open={hover.open} id={popId}>
   <p className="tm-pop-title">{name && <span className="tm-agent-name">{name}</span>}<span>{title}</span></p>
   <dl className="tm-pop-dl">
    <dt>{t.kind}</dt><dd>{x.kind === "thread" ? t.kindThread : t.kindSubagent} · {stateLabel(x.state, lang)}</dd>
    {model && <><dt>{t.model}</dt><dd>{model.label}</dd></>}
    {elapsed !== null && <><dt>{t.runTime}</dt><dd>{formatDuration(elapsed, lang)}</dd></>}
    {x.toolUses !== null && <><dt>{t.toolCalls}</dt><dd>{formatCalls(x.toolUses, lang)}</dd></>}
    {x.tokens !== null && x.tokens > 0 && <><dt>{t.tokens}</dt><dd>{formatTokens(x.tokens, lang)}</dd></>}
   </dl>
   {action && <p className="tm-pop-muted">{action}</p>}
   {reason && <p className="tm-pop-muted tm-wx-reason-tip" data-testid="tm-exec-reason-tip">{reason.text}{reason.full && reason.full !== reason.text ? "\n" + reason.full : ""}</p>}
  </HoverCard>
  {expanded && <div className="tm-wx-more">
   <dl className="tm-pop-dl">
    <dt>{t.kind}</dt><dd>{x.kind === "thread" ? t.kindThread : t.kindSubagent} · {stateLabel(x.state, lang)}</dd>
    {model && <><dt>{t.model}</dt><dd>{model.label}</dd></>}
    {elapsed !== null && <><dt>{t.runTime}</dt><dd>{formatDuration(elapsed, lang)}</dd></>}
    {x.tokens !== null && <><dt>{t.tokens}</dt><dd>{formatTokens(x.tokens, lang)}</dd></>}
   </dl>
   {action && <p className="tm-wx-summary">{action}</p>}
   {reason?.full && <p className="tm-wx-summary tm-wx-fullerr">{reason.full}</p>}
   {!running && <p className="tm-wx-summary">{x.summary || t.noSummary}</p>}
   <div className="tm-wx-actions">{go}<button type="button" className="tm-textact tm-danger" disabled={blocked||deleting} title={blocked?t.executorWorking:undefined} onClick={requestDelete}>{t.deleteExecutor}</button></div>
  </div>}
 </li>;
}

// ---------- materials ----------

function MaterialRow({ item, threadId, t, removable, onOpen, onCopy, onRemove, copied, registerClose, link }: { item: Material; threadId: string; t: Dict; removable: boolean; onOpen: (item: Material) => void; onCopy: (item: Material) => void; onRemove: (item: Material) => void; copied: boolean; registerClose: (fn: () => void) => () => void; link: ReactNode }) {
 const ref = useRef<HTMLLIElement>(null);
 const image = isImageHref(item.href);
 const hover = useHover(300);
 useEffect(() => registerClose(hover.close), [registerClose, hover.close]);
 const thumb = useThumbnail(item.href, item, threadId, image && hover.open);
 const popId = "tm-pop-img-" + item.id.replace(/[^a-z0-9_-]/gi, "-").slice(-40);
 return <li ref={ref} className="tm-wm" data-copied={copied ? "" : undefined} {...(image ? { onPointerEnter: hover.bind.onPointerEnter, onPointerLeave: hover.bind.onPointerLeave } : {})}>
  {link}
  <span className="tm-wm-acts">
   <button type="button" className="tm-act" aria-label={t.openAria(item.title)} title={t.open} onClick={() => onOpen(item)}><Icon name="ExternalLink" aria-hidden /></button>
   <button type="button" className="tm-act" aria-label={t.copyAria(item.title)} title={copied ? t.copied : t.copyPath} onClick={() => onCopy(item)}><Icon name={copied ? "Check" : "Copy"} aria-hidden /></button>
   {removable && <button type="button" className="tm-act" aria-label={t.removeAria(item.title)} title={t.remove} onClick={() => onRemove(item)}><Icon name="X" aria-hidden /></button>}
  </span>
  {image && <HoverCard anchor={ref} open={hover.open} id={popId}><p className="tm-pop-h">{item.title}</p>{thumb ? <img className="tm-pop-img" src={thumb} alt="" /> : <p className="tm-pop-muted">{t.loading}</p>}</HoverCard>}
 </li>;
}

// ---------- the widget ----------

export function ChatWidget({ threadId, data, git, lang, t, openAll, openThread, showInChat, openMaterial, onRemove, onDeleteExecutor, onCheckServer, onRollback, renderLink, visible, error }: {
 onCheckServer: (mode: "auto" | "now") => Promise<void>; onRollback: (hash: string) => Promise<void>;
 onDeleteExecutor: (id: string) => Promise<void>; threadId: string; data: WidgetData | null; git: GitState; lang: Lang; t: Dict; visible: boolean; error: ReactNode;
 openAll: (section: SectionId) => void; openThread: (id: string) => void; showInChat: (seq: number) => void;
 openMaterial: (item: Material) => void; onRemove: (item: Material) => void; renderLink: (item: Material) => ReactNode;
}) {
 const [state, setState] = useState<WidgetState>(() => readState(storage(), threadId));
 const [expanded, setExpanded] = useState<string | null>(null);
 const [copied, setCopied] = useState<string | null>(null);
 const chips = data ? chipSummary(data) : null;
 const open = state.open;
 useEffect(() => { setState(readState(storage(), threadId)); setExpanded(null); }, [threadId]);
 const chipEls = useRef<Partial<Record<SectionId, HTMLButtonElement | null>>>({});
 const root = useRef<HTMLDivElement>(null);
 const closers = useRef(new Set<() => void>());
 const registerClose = useCallback((fn: () => void) => { closers.current.add(fn); return () => { closers.current.delete(fn); }; }, []);
 const onToggle = (id: SectionId) => { const next = toggle({ open }, id); setState(next); writeState(storage(), threadId, next); setExpanded(null); };
 const running = (data?.executors ?? []).some(x => x.state === "running");
 const now = useTicker(visible && open === "agents" && running);

 // Escape: close a hover card first, then the open section; bb's own card closes only when nothing is open.
 // Listens on window in the capture phase because bb's popover handles Escape on the document before us.
 const openRef = useRef(open); openRef.current = open;
 useEffect(() => {
  const onKey = (e: KeyboardEvent) => {
   if (e.key !== "Escape" || !root.current) return;
   const active = document.activeElement;
   if (!active || !root.current.contains(active) || active.closest("dialog")) return;
   const confirmation=root.current.querySelector('.tm-exec-confirm');
   if(confirmation){(confirmation.querySelector('button:last-child') as HTMLButtonElement|null)?.click();e.preventDefault();e.stopPropagation();e.stopImmediatePropagation();return;}
   const popover = document.querySelector('.tm-pop');
   if (popover) { closers.current.forEach(fn => fn()); }
   else if (openRef.current) { const id = openRef.current; const next = { open: null }; setState(next); writeState(storage(), threadId, next); setExpanded(null); requestAnimationFrame(() => chipEls.current[id]?.focus()); }
   else return;
   e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
  };
  window.addEventListener("keydown", onKey, true);
  return () => window.removeEventListener("keydown", onKey, true);
 }, [threadId]);

 const copy = async (item: Material) => {
  const ok = await copyToClipboard({ text: item.href }).catch(() => false);
  if (!ok) try { await navigator.clipboard.writeText(item.href); } catch { return; }
  setCopied(item.id); setTimeout(() => setCopied(c => c === item.id ? null : c), 1500);
 };
 // The card may sit inside the chat timeline, which card-chrome does not watch: ask it to mark the card.
 const gitReady = git?.kind === "ok";
 useEffect(() => { window.dispatchEvent(new Event(CARD_SCAN_EVENT)); }, [gitReady, open, !!data]);
 const onKeyDown = (e: ReactKeyboardEvent) => { if (e.key === " " && (e.target as HTMLElement).tagName === "A") { e.preventDefault(); (e.target as HTMLElement).click(); } };

 const list = data?.executors ?? [];
 const ag = chips?.agents;
 const execCounts = executorCounts(list);
 const sumParts = data ? executorSummary(execCounts, lang, "short") : [];
 const labels = { git: "Git", agents: t.executors, result: t.createdMaterials, source: t.attachments };
 const section = (id: SectionId, body: ReactNode) => <section id={"tm-sec-" + id} className="tm-wsec" aria-label={labels[id]}>
  {body}
  {id === "agents" && data?.executorsPartial && <p className="tm-empty">{t.partial}</p>}
  {id !== "git" && <button type="button" className="tm-view-all" onClick={() => openAll(id)}>{t.viewAll}</button>}
 </section>;
 let body: ReactNode = null;
 if (open === "git") {
  body = section(open, <GitDetails git={git} t={t} lang={lang} onCheckServer={onCheckServer} onRollback={onRollback} onViewAll={() => openAll("git")} visible={visible} />);
 } else if (open === "agents") {
  const { shown } = cardRows(list, 3);
  body = section(open, !data || !shown.length ? <p className="tm-empty" role="status">{data ? t.emptyAgents : error ? null : t.loading}</p> :
   <><p className="tm-wsum" data-testid="tm-exec-total"><SummaryText parts={executorSummary(executorCounts(list), lang, "long")} form="long" /></p><ul className="tm-wlist">{shown.map(x => <ExecRow key={x.id} x={x} data={data} t={t} lang={lang} now={now} expanded={expanded === x.id} onExpand={setExpanded} onThread={openThread} onChat={showInChat} onDeleteExecutor={onDeleteExecutor} registerClose={registerClose} />)}</ul></>);
 } else if (open === "result" || open === "source") {
  const entries = data?.materials.filter(x => x.group === open) ?? [];
  const { shown } = visibleRows(entries);
  body = section(open, !data || !shown.length ? <p className="tm-empty" role="status">{!data ? (error ? null : t.loading) : open === "result" ? t.emptyResults : t.emptySources}</p> :
    <ul className="tm-wlist">{shown.map(item => <MaterialRow key={item.id} item={item} threadId={threadId} t={t} removable={!item.originThreadId || item.originThreadId === threadId} onOpen={openMaterial} onCopy={copy} onRemove={onRemove} copied={copied === item.id} registerClose={registerClose} link={renderLink(item)} />)}</ul>);
 }
 return <div ref={root} className="tm-wroot" onKeyDown={onKeyDown}>
  <div className="tm-chips" aria-label={t.widgetLabel}>
   <SectionChip id="git" icon="GitBranch" label={labels.git} registerClose={registerClose} gitReady={git?.kind === "ok"} chipRef={el => { chipEls.current.git = el; }} open={open === "git"} onToggle={onToggle} />
   <SectionChip id="agents" icon="Bot" label={labels.agents} registerClose={registerClose} chipRef={el => { chipEls.current.agents = el; }} running={!!ag?.running}
    text={!ag ? "…" : ag.running ? ag.running + "/" + ag.total : String(ag.total)}
    tip={sumParts.map(p => p.text + (p.state === "error" && execCounts.error === 1 ? " (" + explainError(list.find(x => x.state === "error")?.error, lang).text + ")" : "")).join(" · ") || undefined} failed={!!data && execCounts.error > 0}
    aria={!ag ? t.loading : sumParts.map(p => p.text).join(", ") || String(ag.total)}
    open={open === "agents"} onToggle={onToggle} />
   <SectionChip id="result" icon="FileText" label={labels.result} registerClose={registerClose} chipRef={el => { chipEls.current.result = el; }} text={chips ? String(chips.result.count) : "…"} aria={chips ? String(chips.result.count) : t.loading} open={open === "result"} onToggle={onToggle} />
   <SectionChip id="source" icon="Paperclip" label={labels.source} registerClose={registerClose} chipRef={el => { chipEls.current.source = el; }} text={chips ? String(chips.source.count) : "…"} aria={chips ? String(chips.source.count) : t.loading} open={open === "source"} onToggle={onToggle} />
  </div>
  {error}
  {body}
 </div>;
}

export { MaterialIcon };
