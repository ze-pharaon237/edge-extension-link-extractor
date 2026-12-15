// "History" section: settings, then the full list with filters, actions and export (PLAN §4.8).
import { useEffect, useMemo, useState } from "preact/hooks";
import { ago, formatSize } from "../shared/format";
import { actionNeeded, isFollowed, watchHistory, type HistoryEntry, type HistoryStatus } from "../shared/history";
import { createLogger } from "../shared/log";
import { send } from "../shared/messages";
import { LIMITS } from "../shared/settings";
import { MODULES } from "../modules";
import { Field, NumberInput, Toggle } from "../ui/components";
import { download } from "./files";
import { ActionFlag, entryNote, Progress, stateBadge, UpdateLink, useLive } from "../ui/downloads";
import { useSettings } from "../ui/useSettings";
import type { SectionProps } from "./sections";

const log = createLogger("options");
const PAGE = 100;

/** State filter: history status, or download state once sent (prefix "dl:") */
type StateFilter = "" | HistoryStatus | "dl:active" | "dl:action" | "dl:done" | "dl:removed";
const STATUSES: { value: StateFilter; label: string }[] = [
  { value: "", label: "Any state" },
  { value: "pending", label: "Waiting to be sent" },
  { value: "sent", label: "Sent" },
  { value: "dl:active", label: "· in the downloader" },
  { value: "dl:action", label: "· action needed" },
  { value: "dl:done", label: "· downloaded" },
  { value: "dl:removed", label: "· removed from the downloader" },
  { value: "rejected", label: "Rejected" },
  { value: "error", label: "Error" },
];

function matchState(e: HistoryEntry, f: StateFilter): boolean {
  if (!f) return true;
  if (f === "dl:active") return isFollowed(e);
  if (f === "dl:action") return actionNeeded(e) !== null;
  if (f === "dl:done") return e.status === "sent" && e.dlState === "done";
  if (f === "dl:removed") return e.status === "sent" && e.dlState === "removed";
  return e.status === f;
}
const PERIODS = [
  { value: 0, label: "Any time" },
  { value: 3600e3, label: "Last hour" },
  { value: 86400e3, label: "Last 24 h" },
  { value: 7 * 86400e3, label: "Last 7 days" },
  { value: 30 * 86400e3, label: "Last 30 days" },
];

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

function HistoryList() {
  const [list, setList] = useState<HistoryEntry[] | null>(null);
  const [status, setStatus] = useState<StateFilter>("");
  const [module, setModule] = useState("");
  const [period, setPeriod] = useState(0);
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState(PAGE);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [message, setMessage] = useState<{ text: string; cls: string } | null>(null);

  useEffect(() => watchHistory(setList), []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const since = period ? Date.now() - period : 0;
    return (list ?? []).filter(
      (e) =>
        matchState(e, status) &&
        (!module || e.module === module) &&
        e.createdAt >= since &&
        (!q || [e.url, e.fileName, e.sourcePage, entryNote(e), e.dlState].some((v) => v?.toLowerCase().includes(q))),
    );
  }, [list, status, module, period, query]);

  // Selection only keeps what is still listed
  const visibleIds = new Set(filtered.map((e) => e.id));
  const sel = [...selected].filter((id) => visibleIds.has(id));
  const target = sel.length ? filtered.filter((e) => selected.has(e.id)) : filtered;
  const scope = sel.length ? `${sel.length} selected` : `${filtered.length} shown`;

  const toggle = (id: string, on: boolean) => {
    const next = new Set(selected);
    if (on) next.add(id);
    else next.delete(id);
    setSelected(next);
  };

  const run = async (what: string, fn: () => Promise<string>) => {
    try {
      setMessage({ text: await fn(), cls: "ok" });
    } catch (e) {
      log.error(`${what} failed:`, e);
      setMessage({ text: e instanceof Error ? e.message : String(e), cls: "error" });
    }
  };

  const remove = (entries: HistoryEntry[]) =>
    run("delete", async () => {
      if (entries.length > 1 && !confirm(`Delete ${entries.length} entries from the history?`)) return "Nothing deleted";
      const { deleted } = await send("history:delete", { ids: entries.map((e) => e.id) });
      setSelected(new Set());
      return `${deleted} deleted`;
    });

  const resend = (entries: HistoryEntry[]) =>
    run("resend", async () => {
      if (entries.length > 1 && !confirm(`Send ${entries.length} links to the downloader again?`)) return "Nothing sent";
      for (const e of entries) await send("history:resend", { id: e.id });
      setSelected(new Set());
      return `${entries.length} sent again`;
    });

  const exportAs = (kind: "txt" | "json") =>
    run("export", async () => {
      const name = `ngblays-history-${stamp()}.${kind}`;
      if (kind === "txt") download(name, target.map((e) => e.url).join("\n") + "\n", "text/plain");
      else download(name, JSON.stringify(target, null, 2), "application/json");
      return `${target.length} exported to ${name}`;
    });

  const copy = (e: HistoryEntry) => run("copy", async () => (await navigator.clipboard.writeText(e.url), "Link copied"));

  const page = filtered.slice(0, shown);
  const [s] = useSettings();
  const view = useLive(page, s); // live progress for the rows shown
  if (!list) return <p class="dim">Loading…</p>;
  const allShownSelected = filtered.length > 0 && filtered.slice(0, shown).every((e) => selected.has(e.id));

  return (
    <>
      <div class="row wrap filters-bar">
        <input type="search" placeholder="Search name, URL, page, answer…" value={query} onInput={(e) => setQuery(e.currentTarget.value)} />
        <select value={status} onChange={(e) => setStatus(e.currentTarget.value as StateFilter)}>
          {STATUSES.map((s) => (
            <option value={s.value}>{s.label}</option>
          ))}
        </select>
        <select value={module} onChange={(e) => setModule(e.currentTarget.value)}>
          <option value="">Any module</option>
          {MODULES.map((m) => (
            <option value={m.id}>{m.name}</option>
          ))}
        </select>
        <select value={String(period)} onChange={(e) => setPeriod(Number(e.currentTarget.value))}>
          {PERIODS.map((p) => (
            <option value={String(p.value)}>{p.label}</option>
          ))}
        </select>
      </div>
      <div class="row wrap actions-bar">
        <span class="dim">
          {filtered.length} of {list.length} · acting on {scope}:
        </span>
        <button disabled={!target.length} onClick={() => resend(target)}>
          Send again
        </button>
        <button disabled={!target.length} onClick={() => remove(target)}>
          Delete
        </button>
        <button disabled={!target.length} onClick={() => exportAs("txt")}>
          Export .txt
        </button>
        <button disabled={!target.length} onClick={() => exportAs("json")}>
          Export .json
        </button>
        {message ? <span class={message.cls}>{message.text}</span> : null}
      </div>
      <table class="history-table">
        <thead>
          <tr>
            <th>
              <input
                type="checkbox"
                title="Select the shown entries"
                checked={allShownSelected}
                onChange={(ev) => {
                  const next = new Set(selected);
                  for (const e of filtered.slice(0, shown)) {
                    if (ev.currentTarget.checked) next.add(e.id);
                    else next.delete(e.id);
                  }
                  setSelected(next);
                }}
              />
            </th>
            <th>State</th>
            <th>File</th>
            <th>Module</th>
            <th>Size</th>
            <th>Captured</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {filtered.slice(0, shown).map((e) => (
            <tr key={e.id} class={selected.has(e.id) ? "selected" : ""}>
              <td>
                <input type="checkbox" checked={selected.has(e.id)} onChange={(ev) => toggle(e.id, ev.currentTarget.checked)} />
              </td>
              <td>
                {(() => {
                  const b = stateBadge(e, view);
                  return <span class={`status ${b.cls}`}>{b.label}</span>;
                })()}
                <ActionFlag e={e} view={view} />
              </td>
              <td class="file">
                <div class="ellipsis" title={e.url}>
                  {e.fileName ?? e.url}
                </div>
                <div class="dim small ellipsis" title={[entryNote(e), e.sourcePage].filter(Boolean).join(" · ")}>
                  {[e.origin !== "download" ? e.origin : null, e.incognito ? "InPrivate" : null, entryNote(e), e.sourcePage]
                    .filter(Boolean)
                    .join(" · ")}
                </div>
                <Progress e={e} view={view} />
                <UpdateLink e={e} />
              </td>
              <td>{e.module}</td>
              <td class="nowrap">{formatSize(e.size) ?? ""}</td>
              <td class="nowrap" title={new Date(e.createdAt).toLocaleString()}>
                {ago(e.createdAt)}
              </td>
              <td class="nowrap">
                <button class="icon" title="Copy the link" onClick={() => copy(e)}>
                  ⧉
                </button>
                <button class="icon" title="Send again" onClick={() => resend([e])}>
                  ↻
                </button>
                <button class="icon" title="Delete (it can then be captured again)" onClick={() => remove([e])}>
                  ×
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {filtered.length > shown ? (
        <p>
          <button onClick={() => setShown(shown + PAGE)}>Show {Math.min(PAGE, filtered.length - shown)} more</button>
        </p>
      ) : null}
      {filtered.length === 0 ? <p class="dim">No entry.</p> : null}
    </>
  );
}

export function HistorySection({ s, update }: SectionProps) {
  return (
    <>
      <Field label="Max entries" help="Oldest entries are removed beyond this (waiting links always stay).">
        <NumberInput value={s.history.maxEntries} {...LIMITS.maxEntries} onSave={(v) => update((x) => void (x.history.maxEntries = v))} />
      </Field>
      <Field label="InPrivate">
        <Toggle
          checked={s.history.keepIncognito}
          label="Keep InPrivate downloads in the history"
          onChange={(v) => update((x) => void (x.history.keepIncognito = v))}
        />
      </Field>
      <HistoryList />
    </>
  );
}
