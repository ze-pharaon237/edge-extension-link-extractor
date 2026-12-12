// History entries: types and read access, for every context.
// Only the service worker writes the history (background/history.ts).
// The queue of links waiting for the downloader = the entries with status "pending" (ADR-009).

export const HISTORY_KEY = "history";

export type HistoryStatus = "pending" | "sent" | "rejected" | "ignored" | "error";

/** Where the link came from */
export type HistoryOrigin = "download" | "manual" | "context-menu";

/**
 * Where the downloader is with a sent link (ADR-039), from GET /links. Absent on entries
 * sent before this existed. queued/downloading/assembling/postponed are followed; the others
 * are final. "finished" = no longer in the downloader's queue (it removes finished links).
 */
export type DlState = "queued" | "downloading" | "assembling" | "postponed" | "finished" | "failed" | "ignored";
export const DL_ACTIVE: DlState[] = ["queued", "downloading", "assembling", "postponed"];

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
  /** Status returned by the downloader for this link (added, already_queued…) */
  apiStatus: string | null;
  attempts: number;
  lastError: string | null;
  sentAt: number | null;
  dlState?: DlState;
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
