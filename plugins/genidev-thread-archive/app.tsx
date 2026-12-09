import "./app.css";
import { useCallback, useEffect, useMemo, useState } from "react";
import { definePluginApp, useBbNavigate, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import type { DeletedCopy, DeletedEntry, Entry, Preview, rpcContract, SearchRow } from "./server";

const PAGE_SIZE = 50;
const date = new Intl.DateTimeFormat("ru", { dateStyle: "medium" });
const errorText = (error: unknown) => error instanceof Error ? error.message : "Не удалось выполнить действие.";
const dateTime = new Intl.DateTimeFormat("ru", { dateStyle: "medium", timeStyle: "short" });

function DeletedList() {
  const rpc = useRpc<typeof rpcContract>();
  const [list, setList] = useState<DeletedEntry[] | null>(null);
  const [open, setOpen] = useState<DeletedCopy | null>(null);
  const [loading, setLoading] = useState("");
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  useRealtime("archive-changed", useCallback(() => setRefresh((version) => version + 1), []));

  useEffect(() => {
    let current = true;
    void rpc.call("deletedList").then((rows) => { if (current) { setList(rows); setError(""); } },
      (cause) => { if (current) setError(errorText(cause)); });
    return () => { current = false; };
  }, [rpc, refresh]);

  async function toggle(id: string) {
    if (open?.id === id) return setOpen(null);
    setLoading(id);
    setError("");
    try { setOpen(await rpc.call("deletedRead", { id })); }
    catch (cause) { setError(errorText(cause)); }
    finally { setLoading(""); }
  }

  if (error && list === null) return <p role="alert" className="archive-error">{error}</p>;
  if (list === null) return <p role="status">Загружаю копии…</p>;
  if (!list.length) return <p>Удалённых тредов пока нет.</p>;
  return <>
    {error && <p role="alert" className="archive-error">{error}</p>}
    <ul className="archive-list">
      {list.map((row) => <li key={row.id} className="archive-row deleted-row">
        <div className="archive-summary">
          <button type="button" className="archive-title" aria-expanded={open?.id === row.id}
            onClick={() => void toggle(row.id)}>{row.title}</button>
          <p>{row.project} · удалён <time dateTime={new Date(row.deletedAt).toISOString()}>{date.format(row.deletedAt)}</time>
            {" · "}запросов: {row.promptCount}{row.incomplete ? " · неполная копия" : ""}</p>
          {loading === row.id && <p role="status">Загружаю запросы…</p>}
          {open?.id === row.id && <>
            {open.incomplete && <p className="archive-error">{open.incomplete}</p>}
            {open.prompts.length ? <ol className="deleted-prompts">
              {open.prompts.map((item, index) => <li key={index}>
                <time dateTime={new Date(item.createdAt).toISOString()}>{dateTime.format(item.createdAt)}</time>
                <p>{item.text}</p>
              </li>)}
            </ol> : <p>Запросов в копии нет.</p>}
          </>}
        </div>
      </li>)}
    </ul>
  </>;
}

function ArchivePanel() {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const [list, setList] = useState<Entry[] | null>(null);
  const [result, setResult] = useState<{ query: string; rows: SearchRow[]; truncated: boolean } | null>(null);
  const [filter, setFilter] = useState("");
  const [project, setProject] = useState("");
  const [oldest, setOldest] = useState(false);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [view, setView] = useState<"archive" | "deleted">("archive");
  const reload = useCallback(() => setRefresh((version) => version + 1), []);
  useRealtime("archive-changed", reload);

  useEffect(() => {
    let current = true;
    void rpc.call("list").then((rows) => {
      if (!current) return;
      setList(rows);
      const ids = new Set(rows.map((row) => row.id));
      setSelected((previous) => new Set([...previous].filter((id) => ids.has(id))));
    }, (cause) => { if (current) setError(errorText(cause)); });
    return () => { current = false; };
  }, [rpc, refresh]);

  const text = filter.trim();
  useEffect(() => {
    if (text.length < 2) return;
    let current = true;
    const timer = setTimeout(() => {
      void rpc.call("search", { query: text }).then((value) => {
        if (current) setResult({ query: text, ...value });
      }, (cause) => {
        if (!current) return;
        setResult({ query: text, rows: [], truncated: false });
        setError(errorText(cause));
      });
    }, 250);
    return () => { current = false; clearTimeout(timer); };
  }, [rpc, text, refresh]);

  const searching = text.length >= 2 && result?.query !== text;
  const rows = text.length < 2 ? list ?? [] : searching ? [] : result!.rows;
  const projects = useMemo(() => [...new Map((list ?? []).map((row) => [row.projectId, row.project]))]
    .sort((a, b) => a[1].localeCompare(b[1], "ru")), [list]);
  const filtered = rows.filter((row) => !project || row.projectId === project)
    .sort((a, b) => oldest ? a.archivedAt - b.archivedAt : b.archivedAt - a.archivedAt);
  const visible = filtered.slice(0, limit);
  const allVisibleSelected = visible.length > 0 && visible.every((row) => selected.has(row.id));
  const select = (ids: string[], checked: boolean) => setSelected((previous) => {
    const next = new Set(previous);
    for (const id of ids) {
      if (checked) next.add(id);
      else next.delete(id);
    }
    return next;
  });

  async function action(run: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try { await run(); }
    catch (cause) { setError(errorText(cause)); }
    finally { setBusy(false); }
  }

  const tabs = <div className="archive-tabs" role="tablist">
    <Button role="tab" aria-selected={view === "archive"} variant={view === "archive" ? "secondary" : "ghost"}
      onClick={() => setView("archive")}>Архив</Button>
    <Button role="tab" aria-selected={view === "deleted"} variant={view === "deleted" ? "secondary" : "ghost"}
      onClick={() => setView("deleted")}>Удалённые</Button>
  </div>;
  if (view === "deleted") return <main className="thread-archive">
    {tabs}
    <header className="archive-header"><h1>Удалённые треды</h1></header>
    <DeletedList />
  </main>;

  return <main className="thread-archive">
    {tabs}
    <header className="archive-header">
      <h1>Архив тредов{list ? <span> {list.length}</span> : null}</h1>
      <Button variant="outline" disabled={busy || !list?.length}
        onClick={() => void action(async () => setPreview(await rpc.call("prepareDelete", { all: true })))}>
        Удалить весь архив
      </Button>
    </header>
    <div className="archive-filters">
      <Input type="search" aria-label="Поиск по архиву" placeholder="Поиск по заголовкам и сообщениям"
        value={filter} onChange={(event) => { setError(""); setFilter(event.target.value); setLimit(PAGE_SIZE); }} />
      <select aria-label="Проект" value={project} onChange={(event) => { setProject(event.target.value); setLimit(PAGE_SIZE); }}>
        <option value="">Все проекты</option>
        {projects.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
      <select aria-label="Порядок архива" value={oldest ? "old" : "new"} onChange={(event) => setOldest(event.target.value === "old")}>
        <option value="new">Сначала новые</option><option value="old">Сначала старые</option>
      </select>
    </div>
    <div className="archive-selection">
      <label><Checkbox checked={allVisibleSelected} disabled={!visible.length || busy}
        onCheckedChange={(checked) => select(visible.map((row) => row.id), checked === true)} /> Выбрать видимые</label>
      {selected.size > 0 && <>
        <Button variant="ghost" disabled={busy} onClick={() => setSelected(new Set())}>Снять выбор</Button>
        <Button variant="destructive" disabled={busy}
          onClick={() => void action(async () => setPreview(await rpc.call("prepareDelete", { ids: [...selected] })))}>
          Удалить выбранные ({selected.size})
        </Button>
      </>}
    </div>
    {error && <p role="alert" className="archive-error">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {(searching || list === null) && !error ? <p role="status">Загружаю архив…</p> :
      !visible.length ? <p>{list?.length ? "Треды по этим условиям не найдены." : "Архив пуст."}</p> :
      <ul className="archive-list">
        {visible.map((row) => {
          const snippets = "matches" in row ? (row as SearchRow).matches : [];
          return <li key={row.id} className="archive-row">
            <Checkbox aria-label={`Выбрать ${row.title}`} checked={selected.has(row.id)} disabled={busy}
              onCheckedChange={(checked) => select([row.id], checked === true)} />
            <div className="archive-summary">
              <button type="button" className="archive-title" onClick={() => navigate.toThread(row.id)}>{row.title}</button>
              <p>{row.project} · <time dateTime={new Date(row.archivedAt).toISOString()}>{date.format(row.archivedAt)}</time></p>
              {snippets.filter((snippet) => snippet.seq !== null).map((snippet, index) => <p key={index} className="archive-snippet">{snippet.text}</p>)}
            </div>
            <Button variant="ghost" className="archive-restore" disabled={busy} aria-label={`Восстановить ${row.title}`}
              onClick={() => void action(async () => {
                await rpc.call("restore", { id: row.id });
                setNotice("Тред возвращён в список.");
                reload();
              })}><Icon name="ArchiveRestore" className="size-4" /> Восстановить</Button>
          </li>;
        })}
      </ul>}
    {filtered.length > visible.length && <Button variant="outline" onClick={() => setLimit((value) => value + PAGE_SIZE)}>Показать ещё</Button>}
    {!searching && text.length >= 2 && result?.truncated && <p role="status">Показаны первые совпадения. Уточни запрос, чтобы найти остальные.</p>}
    <Dialog open={preview !== null} onOpenChange={(open) => { if (!open && !busy) setPreview(null); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Удалить из архива ({preview?.count ?? 0})?</DialogTitle>
          <DialogDescription>Переписку и данные удалённых тредов восстановить нельзя.</DialogDescription>
        </DialogHeader>
        {preview && <ul className="archive-confirm-list">
          {preview.names.map((name, index) => <li key={index}>{name}</li>)}
          {preview.count > preview.names.length && <li>И ещё {preview.count - preview.names.length}</li>}
        </ul>}
        {error && <p role="alert" className="archive-error">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => setPreview(null)} disabled={busy}>Отмена</Button>
          <Button variant="destructive" disabled={busy || !preview} onClick={() => {
            if (!preview) return;
            void action(async () => {
              const result = await rpc.call("deleteConfirmed", { token: preview.token });
              setPreview(null);
              setNotice(`Удалено: ${result.deleted.length}. Пропущено: ${result.skipped.length}.`);
              if (result.skipped.length) setError(result.skipped.map((row) => `${row.title} — ${row.reason}`).join("\n"));
              reload();
            });
          }}>{busy ? "Удаляю…" : "Удалить навсегда"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </main>;
}

export default definePluginApp((app) => {
  app.slots.navPanel({ id: "archive", path: "archive", title: "Архив тредов", icon: "Archive", component: ArchivePanel });
});
