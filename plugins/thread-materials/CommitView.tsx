import { useEffect, useState } from "react";
import { experimental_Diff as Diff } from "@get-bb/plugin-sdk/app";
import { Icon } from "./components/ui/icon";
import type { CommitDetails, CommitFile } from "./commit-details";
import { commitPresentation, dateTime, type Dict, type Lang } from "./i18n";
import { githubCommitUrl } from "./widget-state";
import { LineCounts, Marks, openWeb } from "./widget";

/** Files open by themselves only in a commit that is quick to read; a big one starts as a list of files. */
const OPEN_FILES = 5, OPEN_LINES = 400;

function FileChange({ file, initial, t }: { file: CommitFile; initial: boolean; t: Dict }) {
 const [open, setOpen] = useState(initial);
 return <details className="tm-commit-file" open={open} onToggle={e => setOpen(e.currentTarget.open)}>
  <summary><Icon name={open ? "ChevronDown" : "ChevronRight"} aria-hidden /><span className="tm-commit-path" dir="ltr" title={file.path}>{file.path}</span>{file.added !== null && <LineCounts added={file.added} removed={file.removed} t={t} />}</summary>
  {open && (file.patch ? <Diff patch={file.patch} path={file.path} /> : <p className="tm-empty">{t.commitNoPatch}</p>)}
 </details>;
}

/** One commit in the right panel: what was done, where it is now and every changed file. */
export function CommitView({ hash, thread, load, lang, t }: { hash: string; thread?: string; load: (hash: string) => Promise<CommitDetails | null>; lang: Lang; t: Dict }) {
 const [state, setState] = useState<{ commit: CommitDetails | null } | { error: string } | null>(null), [attempt, setAttempt] = useState(0);
 useEffect(() => {
  let live = true;
  setState(null);
  load(hash).then(commit => { if (live) setState({ commit }); }, e => { if (live) setState({ error: e instanceof Error ? e.message : String(e) }); });
  return () => { live = false; };
 }, [hash, load, attempt]);
 if (!state) return <p className="tm-empty" role="status">{t.loading}</p>;
 if ("error" in state) return <div role="alert" className="tm-error">{t.updateFailed}{state.error}<button onClick={() => setAttempt(n => n + 1)}>{t.retry}</button></div>;
 const c = state.commit;
 if (!c) return <p className="tm-empty" role="status">{t.commitMissing}</p>;
 const { type, title } = commitPresentation(c.subject, t), page = c.github ? githubCommitUrl(c.repository, c.hash) : null;
 const initial = c.files.length <= OPEN_FILES && c.added + c.removed <= OPEN_LINES;
 return <article className="tm-commit-view">
  <h2>{title}</h2>
  <p className="tm-published-note"><code className="tm-shared-pill" dir="ltr">{c.short}</code> {[type, thread, c.author, dateTime(c.at, lang)].filter(Boolean).join(" · ")}</p>
  <Marks github={c.github} server={c.server} t={t} />
  {c.body && <p className="tm-commit-body">{c.body}</p>}
  <div className="tm-commit-sum"><span>{t.commitFiles(c.files.length + c.more)}</span><LineCounts added={c.added} removed={c.removed} t={t} />
   {page && <button type="button" className="tm-textact" onClick={() => openWeb(page)}><Icon name="ExternalLink" aria-hidden />{t.commitOnGitHub}</button>}</div>
  {c.files.map(file => <FileChange key={file.path} file={file} initial={initial} t={t} />)}
  {c.more > 0 && <p className="tm-published-note">{t.more(c.more)}</p>}
 </article>;
}
