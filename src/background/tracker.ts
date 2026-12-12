// Following the sent links in the downloader (ADR-039), with GET /links only (the downloader
// is not changed). GET /links returns the downloader's queue (links.txt) and the download in
// progress; a finished link is removed from it, so "no longer listed" = finished.
//
// Cost: the answer only holds the queue (not the history), ~100 bytes per waiting link.
// Polled every 30 s by an alarm, only while a sent link is not final; every 3 s while the
// popup or the options page is open and asks for it.
import { DL_ACTIVE, readHistory, type DlState, type HistoryEntry } from "../shared/history";
import { createLogger } from "../shared/log";
import { DOWNLOADS_KEY, type DownloadsView } from "../shared/messages";
import { createQueue, loadSettings } from "../shared/storage";
import { describe, httpError, request } from "./delivery";
import { updateEntries } from "./history";
import { notifyDownloaded } from "./notify";

const log = createLogger("tracker");
const queue = createQueue();

export const TRACK_ALARM = "track-downloads";
const TRACK_PERIOD_MIN = 0.5; // chrome.alarms minimum (30 s)
/** A page poll this soon after the last one reuses it */
const MIN_GAP_MS = 2000;

interface LinkState {
  url: string;
  status: string;
}

const API_TO_DL: Record<string, DlState> = {
  pending: "queued",
  downloading: "downloading",
  assembling: "assembling",
  postponed: "postponed",
  done: "finished",
  failed: "failed",
  ignored: "ignored",
};

function followed(list: HistoryEntry[]): HistoryEntry[] {
  return list.filter((e) => e.status === "sent" && e.dlState && DL_ACTIVE.includes(e.dlState));
}

async function setAlarm(on: boolean): Promise<void> {
  const current = await chrome.alarms.get(TRACK_ALARM);
  if (on && !current) {
    await chrome.alarms.create(TRACK_ALARM, { delayInMinutes: TRACK_PERIOD_MIN, periodInMinutes: TRACK_PERIOD_MIN });
    log.info("following the sent links: every 30 s");
  } else if (!on && current) {
    await chrome.alarms.clear(TRACK_ALARM);
    log.info("nothing left to follow: tracking off");
  }
}

let lastPoll = 0;

/** One GET /links: updates the followed entries and the live view. Returns how many are still followed. */
export function followDownloads(reason: string, fromPage = false): Promise<number> {
  return queue(async () => {
    const list = followed(await readHistory());
    if (!list.length) {
      await setAlarm(false);
      return 0;
    }
    if (fromPage && Date.now() - lastPoll < MIN_GAP_MS) return list.length;
    lastPoll = Date.now();

    const s = await loadSettings();
    const view: DownloadsView = { checkedAt: Date.now(), error: null, current: null };
    let links: LinkState[] | null = null;
    try {
      const { status, json } = await request(s, "GET", "/links");
      if (status === 200 && Array.isArray(json?.links)) {
        links = json.links as LinkState[];
        view.current = json.current ?? null;
      } else view.error = httpError(status, json);
    } catch (e) {
      view.error = await describe(e, s);
    }
    await chrome.storage.session.set({ [DOWNLOADS_KEY]: view });
    if (!links) {
      log.debug(`GET /links failed (${reason}): ${view.error}`);
      await setAlarm(true);
      return list.length;
    }

    const byUrl = new Map(links.map((l) => [l.url, l.status]));
    const changes = new Map<string, Partial<HistoryEntry>>();
    const ended: { entry: HistoryEntry; state: "finished" | "failed" | "ignored" }[] = [];
    for (const e of list) {
      const api = byUrl.get(e.url);
      let state: DlState = api ? (API_TO_DL[api] ?? "queued") : "finished";
      if (view.current?.url === e.url) state = "downloading";
      if (state === e.dlState) continue;
      changes.set(e.id, { dlState: state });
      log.info(`${e.fileName ?? e.url}: ${e.dlState} -> ${state}`);
      if (state === "finished" || state === "failed" || state === "ignored") ended.push({ entry: e, state });
    }
    await updateEntries(changes);
    for (const x of ended) await notifyDownloaded(x.entry, x.state);

    const left = list.length - ended.length;
    log.debug(`GET /links (${reason}): ${links.length} in the queue, ${left} followed`);
    await setAlarm(left > 0);
    return left;
  });
}
