// The extension's window (ADR-032, ADR-040): open questions and link lists, then the latest
// events. A sent link's line shows its download state, and its live progress (option).
// Closes itself `notify.windowCloseSeconds` after the last event, unless a question or a
// list is open, the mouse is over it, or (option) a link it shows is still downloading.
import { render } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { ago } from "../shared/format";
import { createLogger, keepLog } from "../shared/log";
import { DL_MOVING, isFollowed, watchHistory, type HistoryEntry } from "../shared/history";
import { FEED_KEY, FEED_SHOWN_KEY, send, type FeedItem } from "../shared/messages";
import { ActionFlag, Progress, stateBadge, UpdateLink, useLive, type LiveView } from "../ui/downloads";
import { Asks, FixAsk, FixBanner, usePendingAsks, usePendingFix } from "../ui/asks";
import { Picks, useLinkPicks } from "../ui/picks";
import { useSession, useTick } from "../ui/hooks";
import { useSettings } from "../ui/useSettings";

keepLog("window");

const log = createLogger("window");

/** History entry of a link line ("link:<entry id>"), if any */
function entryOf(f: FeedItem, byId: Map<string, HistoryEntry>): HistoryEntry | undefined {
  return f.id.startsWith("link:") ? byId.get(f.id.slice(5)) : undefined;
}

function Item({ f, entry, view, progress }: { f: FeedItem; entry?: HistoryEntry; view: LiveView; progress: boolean }) {
  const [error, setError] = useState<string | null>(null);
  const sendAnyway = () =>
    send("feed:sendAnyway", { id: f.id }).catch((e) => {
      log.error("send anyway failed:", e);
      setError(e instanceof Error ? e.message : String(e));
    });
  return (
    <li class={`feed-${f.kind}`}>
      <div class="row">
        <b class="grow ellipsis">{f.title}</b>
        {entry?.dlState ? (() => {
          const b = stateBadge(entry, view);
          return <span class={`status ${b.cls}`}>{b.label}</span>;
        })() : null}
        {entry ? <ActionFlag e={entry} view={view} /> : null}
        <span class="dim small">{ago(f.at)}</span>
      </div>
      <div class="ellipsis" title={f.message}>
        {f.message}
      </div>
      {f.detail ? <div class="dim small">{f.detail}</div> : null}
      {progress && entry ? <Progress e={entry} view={view} /> : null}
      {f.link ? (
        <div class="row">
          <button onClick={sendAnyway}>Send anyway</button>
        </div>
      ) : null}
      {entry ? <UpdateLink e={entry} /> : null}
      {error ? <div class="error small">{error}</div> : null}
    </li>
  );
}

function Window() {
  const [s] = useSettings(); // also applies the theme and log level
  const asks = usePendingAsks();
  const fix = usePendingFix();
  const picks = useLinkPicks();
  const loadedFeed = useSession<FeedItem[]>(FEED_KEY, true);
  const feed = loadedFeed ?? [];
  const hover = useRef(false);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  useEffect(() => watchHistory(setHistory), []);
  useTick(1000);

  // Sent links shown here: their download state, live while some are followed
  const byId = new Map(history.map((e) => [e.id, e]));
  const shownEntries = feed.map((f) => entryOf(f, byId)).filter((e): e is HistoryEntry => !!e);
  const view = useLive(shownEntries, s);
  const downloading = shownEntries.some((e) => isFollowed(e) && DL_MOVING.includes(e.dlState!));
  const holdForDownload = !!s?.notify.keepOpenWhileDownloading && downloading;

  // Auto close: no question open, mouse away, last event old enough
  const closeAfter = (s?.notify.windowCloseSeconds ?? 8) * 1000;
  const lastAt = Math.max(0, ...feed.map((f) => f.at));
  const idleMs = Date.now() - lastAt;

  // Tell the worker what has been displayed: on close, only those events are dropped
  useEffect(() => {
    if (lastAt > 0) chrome.storage.session.set({ [FEED_SHOWN_KEY]: lastAt }).catch((e) => log.error("could not save:", e));
  }, [lastAt]);

  useEffect(() => {
    if (asks === null || picks === null || fix === undefined || loadedFeed === undefined) return; // loading
    if (asks.length > 0 || picks.length > 0 || fix || hover.current) return; // waiting for you
    if (holdForDownload) return; // option: stay open until the download ends
    if (feed.length === 0 || idleMs > closeAfter) {
      log.info(`closing by itself: ${feed.length ? `nothing new for ${Math.round(idleMs / 1000)} s` : "nothing to show"}`);
      window.close();
    }
  });

  return (
    <div onMouseEnter={() => (hover.current = true)} onMouseLeave={() => (hover.current = false)}>
      <header>
        <h1>NgBlays</h1>
        <div class="row">
          {asks?.length || picks?.length || fix ? null : holdForDownload ? (
            <span class="dim small">open until the download ends</span>
          ) : (
            <span class="dim small">closes in {Math.max(0, Math.ceil((closeAfter - idleMs) / 1000))} s</span>
          )}
          {feed.length ? (
            <button class="icon" title="Clear the list" onClick={() => send("feed:clear").catch((e) => log.error("clear failed:", e))}>
              Clear
            </button>
          ) : null}
        </div>
      </header>
      <Asks list={asks ?? []} />
      <FixAsk q={fix} />
      <FixBanner history={history} />
      <Picks list={picks ?? []} />
      {feed.length ? (
        <ul class="feed">
          {feed.map((f) => (
            <Item key={f.id} f={f} entry={entryOf(f, byId)} view={view} progress={s?.notify.progress ?? true} />
          ))}
        </ul>
      ) : null}
    </div>
  );
}

render(<Window />, document.getElementById("app")!);
