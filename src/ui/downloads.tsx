// Download state of the sent links, for the popup, the window and the history: the downloader's
// own state names, a flag when something has to be done by hand in the downloader, the live
// progress, and "Update link" for a dead link.
//
// While a page shows followed links, it reads the downloader's event stream: one snapshot every
// ~100 ms while something moves, shown at most once a second. When it sees a followed download
// change state (or a downloader notification about it), it asks the worker to read it now: the
// worker writes the history and sends the notifications.
import { useEffect, useRef, useState } from "preact/hooks";
import { eventsUrl, httpError, request, type DlSnapshot } from "../shared/api";
import { formatSize } from "../shared/format";
import { actionNeeded, isDeadLink, isFollowed, type DlState, type HistoryEntry } from "../shared/history";
import { createLogger } from "../shared/log";
import { send } from "../shared/messages";
import type { Settings } from "../shared/settings";

const log = createLogger("downloads");
const SHOW_MS = 1000;
const RECONNECT_MS = 5000;

/** Live state of a download, by download id */
export interface LiveDl {
  state: string;
  size: number;
  received: number;
  speed: number;
}
export type LiveView = Map<string, LiveDl>;

function toLive(list: DlSnapshot[] | null | undefined): LiveView {
  const m: LiveView = new Map();
  for (const d of list ?? []) m.set(d.id, { state: d.state, size: d.size ?? 0, received: d.received ?? 0, speed: d.speed ?? 0 });
  return m;
}

/** Live view of the downloader while some of `list` are followed (empty otherwise) */
export function useLive(list: HistoryEntry[] | null, s: Settings | null): LiveView {
  const [view, setView] = useState<LiveView>(new Map());
  const followed = (list ?? []).filter(isFollowed);
  const entries = useRef(followed);
  entries.current = followed;
  const on = followed.length > 0 && !!s;

  useEffect(() => {
    if (!on || !s) return;
    let latest: LiveView | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reported = new Map<string, string>(); // entry id -> state already reported to the worker

    const poll = (ids: string[]) => {
      if (ids.length) send("downloads:poll", { ids }).catch((e) => log.debug("poll failed:", e));
    };
    const apply = (live: LiveView) => {
      latest = live;
      timer ??= setTimeout(() => {
        timer = undefined;
        if (latest) setView(latest);
      }, SHOW_MS);
      const changed = entries.current.filter((e) => {
        const d = live.get(e.dlId!);
        if (!d || d.state === e.dlState || reported.get(e.id) === d.state) return false;
        reported.set(e.id, d.state);
        return true;
      });
      poll(changed.map((e) => e.id));
    };
    const onEvent = (event: string, data: string) => {
      try {
        if (event === "downloader:snapshot") apply(toLive(JSON.parse(data)?.downloads));
        else if (event === "notify") {
          const id = JSON.parse(data)?.id;
          poll(entries.current.filter((e) => e.dlId === id).map((e) => e.id));
        }
      } catch (e) {
        log.debug(`bad ${event} event:`, e);
      }
    };

    // Current state on each (re)connection: the stream only sends what changes afterwards
    const refresh = async () => {
      try {
        const { status, json } = await request(s, "GET", "/api/downloads");
        if (status !== 200) throw new Error(httpError(status, json));
        apply(toLive(json));
      } catch (e) {
        log.debug("live view: could not read the downloads:", e);
      }
    };

    let es: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let closed = false;
    const connect = () => {
      if (closed) return;
      es = new EventSource(eventsUrl(s));
      es.onopen = () => {
        log.debug("live view: event stream open");
        refresh();
      };
      for (const name of ["downloader:snapshot", "notify"]) {
        es.addEventListener(name, (ev) => onEvent(name, (ev as MessageEvent).data));
      }
      // After a network drop EventSource reconnects by itself; a refused connection (downloader
      // stopped, token refused) closes it for good: start again a bit later
      es.onerror = () => {
        if (es?.readyState !== EventSource.CLOSED) return;
        es.close();
        log.debug(`live view: event stream unavailable (downloader stopped or token refused), again in ${RECONNECT_MS / 1000} s`);
        retry = setTimeout(connect, RECONNECT_MS);
      };
    };
    connect();
    log.debug("live view on");
    return () => {
      closed = true;
      es?.close();
      clearTimeout(retry);
      clearTimeout(timer);
      log.debug("live view off");
    };
  }, [on, s?.downloader.url, s?.downloader.token]);

  return on ? view : new Map();
}

/** The live state if known, else the last one read by the worker */
function stateOf(e: HistoryEntry, view: LiveView): { state: string | undefined; live: LiveDl | undefined } {
  const live = e.dlId ? view.get(e.dlId) : undefined;
  return { state: live?.state ?? e.dlState, live };
}

function percent(d: LiveDl | undefined): number | null {
  return d && d.size > 0 ? Math.min(100, Math.floor((d.received / d.size) * 100)) : null;
}

/** Badge text and colour class: the downloader's state once sent, else the history status */
export function stateBadge(e: HistoryEntry, view: LiveView): { label: string; cls: string } {
  if (e.status !== "sent" || !e.dlState) {
    const map = { pending: ["waiting", "st-pending"], sent: ["sent", "st-sent"], rejected: ["rejected", "st-bad"], error: ["error", "st-bad"], ignored: ["ignored", "st-dim"] } as const;
    const [label, cls] = map[e.status] ?? ["?", "st-dim"];
    return { label, cls };
  }
  const { state, live } = stateOf(e, view);
  const pct = state === "downloading" ? percent(live) : null;
  const cls =
    state === "done" ? "st-sent" : state === "error" ? "st-bad" : state === "exists" || state === "paused" ? "st-warn" : state === "removed" ? "st-dim" : "st-pending";
  return { label: pct === null ? (state ?? "?") : `${state} ${pct}%`, cls };
}

/** Small flag when something has to be done by hand (title: what) */
export function ActionFlag({ e, view }: { e: HistoryEntry; view: LiveView }) {
  const text = actionNeeded(e, stateOf(e, view).state as DlState | undefined);
  return text ? (
    <span class="flag" title={text}>
      ⚑
    </span>
  ) : null;
}

/** Downloader's message for a sent link (error, notice), else the extension's last error */
export function entryNote(e: HistoryEntry): string | null {
  return (e.dlState === "error" ? e.dlError : null) ?? e.dlNotice ?? e.apiStatus ?? e.lastError ?? null;
}

function eta(s: number): string {
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")}`;
  return `${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}`;
}

/** Thin progress bar + speed and time left, while the downloader downloads the link */
export function Progress({ e, view }: { e: HistoryEntry; view: LiveView }) {
  const { state, live } = stateOf(e, view);
  if (!live || state !== "downloading") return null;
  const pct = percent(live);
  const left = live.speed > 0 && live.size > live.received ? Math.round((live.size - live.received) / live.speed) : null;
  const parts = [
    `${formatSize(live.received)}${live.size ? ` / ${formatSize(live.size)}` : ""}`,
    live.speed ? `${formatSize(live.speed)}/s` : null,
    left !== null ? `${eta(left)} left` : null,
  ].filter(Boolean);
  return (
    <div class="progress">
      <div class="bar">
        <div class="fill" style={{ width: `${pct ?? 0}%` }} />
      </div>
      <div class="dim small">{parts.join(" · ")}</div>
    </div>
  );
}

/** "Update link" for a dead link: opens its page, the next link captured there is used for it */
export function UpdateLink({ e }: { e: HistoryEntry }) {
  const [msg, setMsg] = useState<{ text: string; cls: string } | null>(null);
  if (!isDeadLink(e)) return null;
  const start = async () => {
    try {
      const { opened } = await send("fix:start", { id: e.id });
      setMsg(
        opened
          ? { text: "Page opened: capture the file again", cls: "ok" }
          : { text: "No page known: send or capture a new link for it", cls: "dim" },
      );
    } catch (err) {
      log.error("fix:start failed:", err);
      setMsg({ text: err instanceof Error ? err.message : String(err), cls: "error" });
    }
  };
  return (
    <div class="row">
      <button title="Opens the link's page; the next link captured from it resumes this download" onClick={start}>
        Update link
      </button>
      {msg ? <span class={`small ${msg.cls}`}>{msg.text}</span> : null}
    </div>
  );
}
