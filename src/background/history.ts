// History writes (service worker only). One queue: no lost update between concurrent captures.
import { createLogger } from "../shared/log";
import { HISTORY_KEY, readHistory, type DlState, type HistoryEntry, type NewLink } from "../shared/history";
import { createQueue, loadSettings } from "../shared/storage";

const log = createLogger("history");
const queue = createQueue();

export type { NewLink };

async function write(list: HistoryEntry[]): Promise<void> {
  const s = await loadSettings();
  // InPrivate entries are dropped once they've left the queue, if not kept
  if (!s.history.keepIncognito) list = list.filter((e) => !e.incognito || e.status === "pending");
  // Oldest settled entries go first; pending ones are the queue and always stay
  let over = list.length - s.history.maxEntries;
  if (over > 0) {
    for (let i = list.length - 1; i >= 0 && over > 0; i--) {
      if (list[i].status !== "pending") {
        list.splice(i, 1);
        over--;
      }
    }
    log.debug(`trimmed to ${list.length} entries (max ${s.history.maxEntries})`);
  }
  await chrome.storage.local.set({ [HISTORY_KEY]: list });
}

/**
 * Adds a link as "pending", unless the exact same URL is already in the history (ADR-008),
 * also as a replaced dead link.
 * Returns the entry, and whether it was a duplicate (then the existing entry is returned).
 * With `force`, the old entry of this URL is replaced ("Send anyway").
 */
export function addLink(link: NewLink, force = false): Promise<{ entry: HistoryEntry; duplicate: boolean }> {
  return queue(async () => {
    let list = await readHistory();
    const existing = list.find((e) => e.url === link.url || e.previousUrls?.includes(link.url));
    if (existing && !force) return { entry: existing, duplicate: true };
    if (existing) list = list.filter((e) => e.url !== link.url);
    const entry: HistoryEntry = {
      id: crypto.randomUUID(),
      ...link,
      createdAt: Date.now(),
      status: "pending",
      apiStatus: null,
      attempts: 0,
      lastError: null,
      sentAt: null,
    };
    list.unshift(entry);
    await write(list);
    return { entry, duplicate: false };
  });
}

/** Applies changes by entry id. Unknown ids (deleted meanwhile) are skipped. */
export function updateEntries(changes: Map<string, Partial<HistoryEntry>>): Promise<void> {
  if (changes.size === 0) return Promise.resolve();
  return queue(async () => {
    const list = await readHistory();
    for (const e of list) {
      const c = changes.get(e.id);
      if (c) Object.assign(e, c);
    }
    await write(list);
  });
}

/** Deletes entries by id (also takes them out of the queue). Returns how many were deleted. */
export function deleteEntries(ids: string[]): Promise<number> {
  const remove = new Set(ids);
  return queue(async () => {
    const list = await readHistory();
    const kept = list.filter((e) => !remove.has(e.id));
    await write(kept);
    return list.length - kept.length;
  });
}

/** The URL is in the history (also as a replaced dead link) */
export async function isKnownUrl(url: string): Promise<boolean> {
  return (await readHistory()).some((e) => e.url === url || e.previousUrls?.includes(url));
}

/**
 * v2: entries sent to the old downloader have no download id, so they can't be followed.
 * Their old state becomes a final one. Returns how many were changed.
 */
export function migrateHistory(): Promise<number> {
  const OLD: Record<string, DlState> = { finished: "done", failed: "error" };
  return queue(async () => {
    const list = await readHistory();
    let n = 0;
    for (const e of list) {
      if (e.dlId || !e.dlState || e.dlState === "done" || e.dlState === "error" || e.dlState === "removed") continue;
      e.dlState = OLD[e.dlState] ?? "removed";
      n++;
    }
    if (n) {
      await write(list);
      log.info(`history: ${n} entr${n === 1 ? "y" : "ies"} sent to the old downloader, no longer followed`);
    }
    return n;
  });
}

export async function findEntry(id: string): Promise<HistoryEntry | undefined> {
  return (await readHistory()).find((e) => e.id === id);
}

export async function pendingEntries(): Promise<HistoryEntry[]> {
  return (await readHistory()).filter((e) => e.status === "pending");
}
