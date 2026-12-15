// History entries: types and read access, for every context.
// Only the service worker writes the history (background/history.ts).
// The queue of links waiting for the downloader = the entries with status "pending" (ADR-009).

export const HISTORY_KEY = "history";

export type HistoryStatus = "pending" | "sent" | "rejected" | "ignored" | "error";

/** Where the link came from */
export type HistoryOrigin = "download" | "manual" | "context-menu";

/**
 * State of a sent link in the downloader, as the downloader names it (API 0.7), plus
 * "removed" (no longer in the downloader's list). Followed until "done" or "removed".
 */
export const DL_STATES = [
  "queued",
  "probing",
  "checking",
  "downloading",
  "verifying",
  "moving",
  "paused",
  "exists",
  "error",
  "done",
  "removed",
] as const;
export type DlState = (typeof DL_STATES)[number];
/** The downloader works on it: followed at the normal interval */
export const DL_MOVING: DlState[] = ["queued", "probing", "checking", "downloading", "verifying", "moving"];
/** No longer followed */
export const DL_FINAL: DlState[] = ["done", "removed"];
export type DlErrorKind = "link" | "network" | "disk";

export interface HistoryEntry {
  id: string;
  url: string;
  fileName: string | null;
  size: number | null;
  mime: string | null;
  module: string;
  sourcePage: string | null;
  incognito: boolean;
  origin: HistoryOrigin;
  createdAt: number;
  status: HistoryStatus;
  /** Old downloader's answer (added, already_queued…): only on entries sent before v2 */
  apiStatus: string | null;
  attempts: number;
  lastError: string | null;
  sentAt: number | null;
  /** Download id in the downloader, once sent */
  dlId?: string;
  dlState?: DlState;
  /** Downloader's error text and kind (state "error") */
  dlError?: string | null;
  dlErrorKind?: DlErrorKind | null;
  /** Downloader's information (e.g. "Déjà présent : 2.02 Go…" in state "exists") */
  dlNotice?: string | null;
  /** Last time the worker read this download's state */
  dlCheckedAt?: number;
  /** Dead links replaced by a new one (still count as "already captured") */
  previousUrls?: string[];
}

/** Sent and still followed in the downloader */
export function isFollowed(e: HistoryEntry): boolean {
  return e.status === "sent" && !!e.dlId && !!e.dlState && !DL_FINAL.includes(e.dlState);
}

/** Dead link: the downloader stopped on a link or network error (a dead fetchio link answers 502) */
export function isDeadLink(e: HistoryEntry): boolean {
  return isFollowed(e) && e.dlState === "error" && (e.dlErrorKind === "link" || e.dlErrorKind === "network");
}

/** What has to be done by hand in the downloader for this link, or null */
export function actionNeeded(e: HistoryEntry, state: DlState | undefined = e.dlState): string | null {
  if (e.status !== "sent" || !e.dlId) return null;
  if (state === "exists") return `File already there: choose in the downloader${e.dlNotice ? ` (${e.dlNotice})` : ""}`;
  if (state === "paused") return "Paused in the downloader";
  if (state === "error" && e.dlErrorKind === "disk") return `Disk error: fix it in the downloader${e.dlError ? ` (${e.dlError})` : ""}`;
  if (state === "error") return `Dead link${e.dlError ? ` (${e.dlError})` : ""}: update it with a new link`;
  return null;
}

/** A link about to be added to the history */
export interface NewLink {
  url: string;
  fileName: string | null;
  size: number | null;
  mime: string | null;
  module: string;
  sourcePage: string | null;
  incognito: boolean;
  origin: HistoryOrigin;
}

/** Newest first */
export async function readHistory(): Promise<HistoryEntry[]> {
  const data = await chrome.storage.local.get(HISTORY_KEY);
  const list = data[HISTORY_KEY];
  return Array.isArray(list) ? (list as HistoryEntry[]) : [];
}

/** Calls `cb` now, then each time the history changes. Returns an unsubscribe function. */
export function watchHistory(cb: (list: HistoryEntry[]) => void): () => void {
  const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area === "local" && HISTORY_KEY in changes) {
      const list = changes[HISTORY_KEY].newValue;
      cb(Array.isArray(list) ? (list as HistoryEntry[]) : []);
    }
  };
  chrome.storage.onChanged.addListener(listener);
  readHistory().then(cb);
  return () => chrome.storage.onChanged.removeListener(listener);
}
