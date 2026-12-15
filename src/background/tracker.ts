// Following the sent links in the downloader, by download id (GET /api/downloads/{id}).
//
// An MV3 worker can't hold the event stream open (it is stopped when idle), so it reads the
// followed downloads on an alarm: every downloader.trackSeconds while the downloader works on
// one, every downloader.trackStoppedSeconds for the stopped ones (paused, exists, error), which
// wait for you. The pages that show links read the event stream and ask for an immediate read
// when they see a change (downloads:poll), so what they show is live.
//
// A download is followed until "done" or "removed" (404: taken out of the downloader's list).
import { httpError, request, toDlState, type DlSnapshot } from "../shared/api";
import { DL_MOVING, isFollowed, readHistory, type HistoryEntry } from "../shared/history";
import { createLogger } from "../shared/log";
import type { Settings } from "../shared/settings";
import { createQueue, loadSettings } from "../shared/storage";
import { describe } from "./delivery";
import { updateEntries } from "./history";
import { notifyAction, notifyDownloaded } from "./notify";

const log = createLogger("tracker");
const queue = createQueue();

export const TRACK_ALARM = "track-downloads";
/** A page asking again this soon for the same entry gets nothing new */
const MIN_GAP_MS = 2000;
/** A stopped download is read a little early rather than one alarm late */
const EARLY_MS = 5000;
const lastRead = new Map<string, number>(); // entry id -> time (memory: only to skip page bursts)

async function setAlarm(seconds: number | null): Promise<void> {
  const current = await chrome.alarms.get(TRACK_ALARM);
  if (seconds === null) {
    if (current) {
      await chrome.alarms.clear(TRACK_ALARM);
      log.info("nothing left to follow: tracking off");
    }
    return;
  }
  const period = seconds / 60;
  if (current?.periodInMinutes === period) return;
  await chrome.alarms.create(TRACK_ALARM, { delayInMinutes: period, periodInMinutes: period });
  log.info(`following the sent links: every ${seconds} s`);
}

function due(e: HistoryEntry, s: Settings, now: number): boolean {
  if (e.dlState && DL_MOVING.includes(e.dlState)) return true;
  return now - (e.dlCheckedAt ?? 0) >= s.downloader.trackStoppedSeconds * 1000 - EARLY_MS;
}

/** Reads one download; returns the changes for its entry. Throws if the downloader can't answer. */
async function read(s: Settings, e: HistoryEntry, now: number): Promise<Partial<HistoryEntry>> {
  const { status, json } = await request(s, "GET", `/api/downloads/${encodeURIComponent(e.dlId!)}`);
  if (status === 404) return { dlState: "removed", dlCheckedAt: now };
  if (status !== 200 || !json) throw new Error(httpError(status, json));
  const snap = json as DlSnapshot;
  const state = toDlState(snap.state);
  if (!state) {
    log.warn(`${e.fileName ?? e.url}: unknown downloader state "${snap.state}", kept as ${e.dlState}`);
    return { dlCheckedAt: now };
  }
  const c: Partial<HistoryEntry> = {
    dlState: state,
    dlError: snap.error || null,
    dlErrorKind: state === "error" ? (snap.errorKind ?? null) : null,
    dlNotice: snap.notice || null,
    dlCheckedAt: now,
  };
  if (snap.size && snap.size > 0) c.size = snap.size;
  // While probing, the name is still the URL
  if (snap.name && !/^https?:/i.test(snap.name)) c.fileName = snap.name;
  // Link changed in the downloader itself (new link given there)
  if (snap.url && snap.url !== e.url) {
    c.url = snap.url;
    c.previousUrls = [...(e.previousUrls ?? []), e.url];
  }
  return c;
}

/** Notification for a new state: finished, removed, or something to do by hand */
async function announce(e: HistoryEntry): Promise<void> {
  if (e.dlState === "done" || e.dlState === "removed") await notifyDownloaded(e, e.dlState);
  else if (e.dlState === "exists" || e.dlState === "error") await notifyAction(e);
}

/**
 * Reads the followed downloads that are due (alarm), or the given entries (`ids`: a page saw
 * them change). Updates the history, notifies, sets the alarm. Returns how many are followed.
 */
export function followDownloads(reason: string, ids?: string[]): Promise<number> {
  return queue(async () => {
    const s = await loadSettings();
    const list = (await readHistory()).filter(isFollowed);
    if (!list.length) {
      await setAlarm(null);
      return 0;
    }
    const now = Date.now();
    const targets = ids
      ? list.filter((e) => ids.includes(e.id) && now - (lastRead.get(e.id) ?? 0) >= MIN_GAP_MS)
      : list.filter((e) => due(e, s, now));

    const changes = new Map<string, Partial<HistoryEntry>>();
    const changed: HistoryEntry[] = [];
    let failed: string | null = null;
    for (const e of targets) {
      lastRead.set(e.id, now);
      let c: Partial<HistoryEntry>;
      try {
        c = await read(s, e, now);
      } catch (err) {
        failed = await describe(err, s);
        break; // downloader down: next round
      }
      changes.set(e.id, c);
      const changedKind = c.dlState === "error" && c.dlErrorKind !== e.dlErrorKind;
      if (c.dlState && (c.dlState !== e.dlState || changedKind)) {
        log.info(`${c.fileName ?? e.fileName ?? e.url}: ${e.dlState} -> ${c.dlState}${c.dlError ? ` (${c.dlError})` : ""}`);
        changed.push({ ...e, ...c });
      }
    }
    await updateEntries(changes);
    for (const e of changed) await announce(e);

    const left = list.map((e) => ({ ...e, ...changes.get(e.id) })).filter(isFollowed);
    const moving = left.some((e) => e.dlState && DL_MOVING.includes(e.dlState));
    await setAlarm(!left.length ? null : moving ? s.downloader.trackSeconds : s.downloader.trackStoppedSeconds);
    log.debug(
      `read ${changes.size}/${targets.length} download(s) (${reason}), ${left.length} followed` + (failed ? ` — downloader: ${failed}` : ""),
    );
    return left.length;
  });
}
