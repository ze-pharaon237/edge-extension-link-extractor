// Download state of the sent links (ADR-039): badge and live progress, for the popup and
// the history. While a page shows followed links, it asks the worker for a GET /links
// every few seconds.
import { useEffect } from "preact/hooks";
import { formatSize } from "../shared/format";
import { DL_ACTIVE, type HistoryEntry } from "../shared/history";
import { createLogger } from "../shared/log";
import { DOWNLOADS_KEY, send, type DownloadsView } from "../shared/messages";
import { useSession } from "./hooks";

const log = createLogger("downloads");
const POLL_MS = 3000;

/** Live view of the downloader; polls while some of `list` are still followed. */
export function useDownloads(list: HistoryEntry[] | null): DownloadsView | null {
  const view = useSession<DownloadsView>(DOWNLOADS_KEY) ?? null;
  const active = (list ?? []).some((e) => e.status === "sent" && e.dlState && DL_ACTIVE.includes(e.dlState));
  useEffect(() => {
    if (!active) return;
    const poll = () => send("downloads:poll").catch((e) => log.debug("poll failed:", e));
    poll();
    const t = setInterval(poll, POLL_MS);
    return () => clearInterval(t);
  }, [active]);
  return view;
}

/** Badge text and colour class: the download state once sent, else the history status */
export function stateBadge(e: HistoryEntry, view: DownloadsView | null): { label: string; cls: string } {
  if (e.status !== "sent" || !e.dlState) {
    const map = { pending: ["waiting", "st-pending"], sent: ["sent", "st-sent"], rejected: ["rejected", "st-bad"], error: ["error", "st-bad"], ignored: ["ignored", "st-dim"] } as const;
    const [label, cls] = map[e.status] ?? ["?", "st-dim"];
    return { label, cls };
  }
  const cur = view?.current?.url === e.url ? view.current : null;
  switch (e.dlState) {
    case "queued":
      return { label: "queued", cls: "st-pending" };
    case "downloading": {
      const pct = cur?.size && cur.done !== undefined ? Math.floor((cur.done / cur.size) * 100) : null;
      return { label: pct === null ? "downloading" : `${pct}%`, cls: "st-pending" };
    }
    case "assembling":
      return { label: "assembling", cls: "st-pending" };
    case "postponed":
      return { label: "postponed", cls: "st-dim" };
    case "finished":
      return { label: "done", cls: "st-sent" };
    case "failed":
      return { label: "failed", cls: "st-bad" };
    case "ignored":
      return { label: "ignored", cls: "st-bad" };
  }
}

function eta(s: number): string {
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")}`;
  return `${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}`;
}

/** Thin progress bar + speed and time left, for the link being downloaded */
export function Progress({ e, view }: { e: HistoryEntry; view: DownloadsView | null }) {
  const cur = view?.current?.url === e.url ? view.current : null;
  if (!cur || e.dlState !== "downloading") return null;
  const pct = cur.size && cur.done !== undefined ? Math.min(100, (cur.done / cur.size) * 100) : null;
  const parts = [
    cur.done !== undefined ? `${formatSize(cur.done)}${cur.size ? ` / ${formatSize(cur.size)}` : ""}` : null,
    cur.speed ? `${formatSize(cur.speed)}/s` : null,
    cur.eta_s != null ? `${eta(cur.eta_s)} left` : null,
  ].filter(Boolean);
  return (
    <div class="progress">
      <div class="bar">
        <div class="fill" style={{ width: `${pct ?? 0}%` }} />
      </div>
      <div class="dim small">{parts.join(" · ") || "starting…"}</div>
    </div>
  );
}
