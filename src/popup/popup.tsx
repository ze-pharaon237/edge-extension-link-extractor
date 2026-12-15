// Popup (PLAN §4.7): on/off, downloader state and queue, pending "Ask" decisions,
// shortcuts for the current site, manual send, last 10 links.
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import { ago, formatSize } from "../shared/format";
import { watchHistory, type HistoryEntry, type HistoryStatus } from "../shared/history";
import { createLogger, keepLog } from "../shared/log";
import { DOWNLOADER_STATE_KEY, send, type DownloaderState, type SendResult } from "../shared/messages";
import type { Settings } from "../shared/settings";
import { getModuleSettings, moduleOfPage } from "../modules";
import { useSettings } from "../ui/useSettings";
import { Asks, FixAsk, FixBanner, usePendingAsks, usePendingFix } from "../ui/asks";
import { useSession, useTick } from "../ui/hooks";
import { ActionFlag, entryNote, Progress, stateBadge, UpdateLink, useLive, type LiveView } from "../ui/downloads";

keepLog("popup");

const log = createLogger("popup");
const RECENT = 10;

type Update = (change: (s: Settings) => void) => Promise<void>;

/** Runs a message, logs failures, returns the error text (or null) */
async function run<T>(what: string, p: Promise<T>): Promise<{ data?: T; error: string | null }> {
  try {
    return { data: await p, error: null };
  } catch (e) {
    log.error(`${what} failed:`, e);
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

function GearIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
  );
}

// --- header ------------------------------------------------------------------------------
function Header({ s, update }: { s: Settings; update: Update }) {
  return (
    <header>
      <div>
        <h1>NgBlays - Link Extractor</h1>
        <span class="dim">v{__VERSION__}</span>
      </div>
      <div class="row">
        <label class="toggle" title="When off, nothing is intercepted and nothing is clicked">
          <input type="checkbox" checked={s.enabled} onChange={(e) => update((x) => void (x.enabled = e.currentTarget.checked))} />
          <span class={s.enabled ? "ok" : "error"}>{s.enabled ? "On" : "Off"}</span>
        </label>
        <button class="icon" title="Options" onClick={() => chrome.runtime.openOptionsPage()}>
          <GearIcon />
        </button>
      </div>
    </header>
  );
}

// --- downloader and queue ---------------------------------------------------------------------
function Downloader({ pending }: { pending: number }) {
  const state = useSession<DownloaderState>(DOWNLOADER_STATE_KEY) ?? null;
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useTick();

  // Fresh state each time the popup opens
  useEffect(() => {
    run("check", send("downloader:check")).then((r) => setError(r.error));
  }, []);

  const act = async (what: "check" | "retry") => {
    setBusy(what);
    const r = what === "check" ? await run("check", send("downloader:check")) : await run("retry", send("queue:flush"));
    setError(r.error);
    setBusy(null);
  };

  return (
    <section>
      <div class="row">
        <span class={state === null ? "dot" : state.ok ? "dot ok" : "dot bad"} />
        <span class="grow">
          {state === null ? (
            <span class="dim">Downloader not checked yet</span>
          ) : state.ok ? (
            <>Downloader reachable</>
          ) : (
            <span class="error" title={state.error ?? ""}>
              Downloader unreachable
            </span>
          )}
          {state ? <span class="dim small"> · {ago(state.checkedAt)}</span> : null}
        </span>
        <button onClick={() => act("check")} disabled={busy !== null}>
          {busy === "check" ? "…" : "Check"}
        </button>
      </div>
      {state && !state.ok && state.error ? <div class="error small">{state.error}</div> : null}
      {pending > 0 ? (
        <div class="row">
          <span class="grow">
            <b>{pending}</b> link{pending > 1 ? "s" : ""} waiting
          </span>
          <button onClick={() => act("retry")} disabled={busy !== null}>
            {busy === "retry" ? "…" : "Retry now"}
          </button>
        </div>
      ) : null}
      {error ? <div class="error small">{error}</div> : null}
    </section>
  );
}

// --- current site -------------------------------------------------------------------------------
function CurrentSite({ s, update }: { s: Settings; update: Update }) {
  const [tabUrl, setTabUrl] = useState<string | null>(null);
  useEffect(() => {
    chrome.tabs.query({ active: true, currentWindow: true }).then(([t]) => setTabUrl(t?.url ?? null));
  }, []);

  let host: string | null = null;
  try {
    const u = new URL(tabUrl ?? "");
    if (/^https?:$/.test(u.protocol)) host = u.hostname.toLowerCase();
  } catch {
    // not a web page
  }
  if (!host) return null;
  const h = host;
  const mod = moduleOfPage(tabUrl);
  const excluded = s.filters.excludedSites.includes(h);
  const included = s.filters.includedSites.includes(h);
  const toggleIn = (list: "excludedSites" | "includedSites") =>
    update((x) => {
      const l = x.filters[list];
      x.filters[list] = l.includes(h) ? l.filter((p) => p !== h) : [...l, h];
      log.info(`${h} ${l.includes(h) ? "removed from" : "added to"} ${list}`);
    });

  return (
    <section>
      <div class="row">
        <span class="grow ellipsis" title={h}>
          <b>{h}</b>
          {mod ? <span class="dim"> · module {mod.name}</span> : null}
        </span>
      </div>
      <div class="row wrap">
        {mod ? (
          <label class="toggle">
            <input
              type="checkbox"
              checked={getModuleSettings(s, mod.id).enabled}
              onChange={(e) => {
                const enabled = e.currentTarget.checked;
                update((x) => void (x.modules[mod.id] = { ...getModuleSettings(x, mod.id), enabled }));
              }}
            />
            <span>{mod.name} module</span>
          </label>
        ) : null}
        <button class={excluded ? "active" : ""} onClick={() => toggleIn("excludedSites")} title="Filters → Excluded sites">
          {excluded ? "✓ Excluded" : "Exclude site"}
        </button>
        <button class={included ? "active" : ""} onClick={() => toggleIn("includedSites")} title="Filters → Included sites">
          {included ? "✓ Included" : "Include site"}
        </button>
      </div>
    </section>
  );
}

// --- manual send --------------------------------------------------------------------------------
/** Splits the text into http(s) links and the rest */
function parseLinks(text: string): { urls: string[]; invalid: string[] } {
  const urls: string[] = [];
  const invalid: string[] = [];
  for (const raw of text.split(/\s+/).filter(Boolean)) {
    try {
      const u = new URL(raw);
      if (!/^https?:$/.test(u.protocol)) throw new Error("not http(s)");
      if (!urls.includes(u.href)) urls.push(u.href);
    } catch {
      invalid.push(raw);
    }
  }
  return { urls, invalid };
}

type ManualResult = { text: string; cls: string } | null;

function ManualSend() {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ManualResult>(null);

  const done = (invalid: string[], msg: ManualResult) => {
    setText(invalid.join("\n")); // keep only what was refused
    setResult(msg);
    setBusy(false);
  };

  const submit = async () => {
    const urls = text.split(/\s+/).filter(Boolean);
    if (!urls.length) return;
    setBusy(true);
    const r = await run("links:send", send("links:send", { urls }));
    if (!r.data) return done(urls, { text: r.error ?? "Failed", cls: "error" });
    const d: SendResult = r.data;
    const parts = [
      d.captured ? `${d.captured} sent` : null,
      d.duplicates ? `${d.duplicates} already in history` : null,
      d.invalid.length ? `${d.invalid.length} not a link` : null,
    ].filter(Boolean);
    done(d.invalid, { text: parts.join(" · ") || "Nothing sent", cls: d.invalid.length ? "error" : d.captured ? "ok" : "dim" });
  };

  /**
   * Opens each link in a background tab, one at a time (done by the worker: the popup
   * may close). Module pages (Datanodes…) then do their job.
   */
  const openTabs = async () => {
    const { urls, invalid } = parseLinks(text);
    if (!urls.length) return setResult({ text: "No link to open", cls: "error" });
    setBusy(true);
    const win = await chrome.windows.getCurrent().catch(() => null);
    const r = await run("links:open", send("links:open", { urls, windowId: win?.id }));
    if (!r.data) return done(urls, { text: r.error ?? "Failed", cls: "error" });
    done(invalid, {
      text: `Opening ${urls.length} tab${urls.length > 1 ? "s" : ""}, one at a time…` + (invalid.length ? ` · ${invalid.length} not a link` : ""),
      cls: invalid.length ? "error" : "ok",
    });
  };

  return (
    <section>
      <textarea
        rows={2}
        placeholder="Paste one or more links…"
        value={text}
        onInput={(e) => setText(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) submit();
        }}
      />
      <div class="row">
        <span class="grow small">
          {result ? <span class={result.cls}>{result.text}</span> : <span class="dim">Ctrl+Enter to send</span>}
        </span>
        <button onClick={openTabs} disabled={busy || !text.trim()} title="Open each link in a new background tab">
          Open in tabs
        </button>
        <button class="primary" onClick={submit} disabled={busy || !text.trim()} title="Send the links to the downloader">
          Send
        </button>
      </div>
    </section>
  );
}

// --- last links -------------------------------------------------------------------------------
function Entry({ e, view }: { e: HistoryEntry; view: LiveView }) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const st = stateBadge(e, view);
  const detail = [e.module !== "default" ? e.module : null, formatSize(e.size), ago(e.createdAt), entryNote(e)]
    .filter(Boolean)
    .join(" · ");

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(e.url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch (err) {
      log.error("copy failed:", err);
      setError("Copy failed");
    }
  };
  const resend = async () => setError((await run("resend", send("history:resend", { id: e.id }))).error);
  const remove = async () => setError((await run("delete", send("history:delete", { ids: [e.id] }))).error);

  return (
    <li>
      <div class="row">
        <span class={`status ${st.cls}`}>{st.label}</span>
        <ActionFlag e={e} view={view} />
        <span class="grow ellipsis" title={e.url}>
          {e.fileName ?? e.url}
        </span>
        <button class="icon" title="Copy the link" onClick={copy}>
          {copied ? "✓" : "⧉"}
        </button>
        <button class="icon" title="Send again (even if already sent)" onClick={resend}>
          ↻
        </button>
        <button class="icon" title="Delete from the history (it can then be captured again)" onClick={remove}>
          ×
        </button>
      </div>
      <div class="dim small ellipsis" title={entryNote(e) ?? ""}>
        {detail}
      </div>
      <Progress e={e} view={view} />
      <UpdateLink e={e} />
      {error ? <div class="error small">{error}</div> : null}
    </li>
  );
}

function Recent({ list, s }: { list: HistoryEntry[]; s: Settings }) {
  useTick(10000);
  const recent = list.slice(0, RECENT);
  const view = useLive(recent, s); // live progress while the popup is open
  return (
    <section>
      <h2>Last links</h2>
      {list.length ? (
        <ul class="history">
          {recent.map((e) => (
            <Entry key={e.id} e={e} view={view} />
          ))}
        </ul>
      ) : (
        <p class="dim small">Nothing captured yet.</p>
      )}
    </section>
  );
}

// --- page ---------------------------------------------------------------------------------------
function Popup() {
  const [s, update] = useSettings();
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const asks = usePendingAsks();
  const fix = usePendingFix();
  useEffect(() => watchHistory(setHistory), []);
  if (!s) return <p class="dim">Loading…</p>;
  const pending = history.filter((e) => e.status === "pending").length;
  return (
    <>
      <Header s={s} update={update} />
      <Asks list={asks ?? []} />
      <FixAsk q={fix} />
      <FixBanner history={history} />
      <Downloader pending={pending} />
      <CurrentSite s={s} update={update} />
      <ManualSend />
      <Recent list={history} s={s} />
    </>
  );
}

log.info("popup opened");
render(<Popup />, document.getElementById("app")!);
