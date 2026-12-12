// Downloader API client + sending of the queue (= pending history entries).
// API contract: PLAN §6. No state in memory: the queue is in storage, retries use chrome.alarms.
import { createLogger } from "../shared/log";
import type { HistoryEntry } from "../shared/history";
import { DOWNLOADER_STATE_KEY, type DownloaderState, type FlushResult } from "../shared/messages";
import type { Settings } from "../shared/settings";
import { createQueue, loadSettings } from "../shared/storage";
import { updateBadge } from "./badge";
import { pendingEntries, updateEntries } from "./history";
import { notifyOutcomes, type Outcome } from "./notify";
import { followDownloads } from "./tracker";
import type { DlState } from "../shared/history";

const log = createLogger("delivery");
const flushQueue = createQueue(); // one flush at a time; a flush asked meanwhile runs right after

export const RETRY_ALARM = "retry-pending";
const TIMEOUT_MS = 10_000;
const BATCH = 1000; // API limit per request
/** First download state, from the answer to POST /links */
const FIRST_DL_STATE: Record<string, DlState> = {
  added: "queued",
  already_queued: "queued",
  already_done: "finished",
  failed: "failed",
};
/** API statuses meaning "the downloader has this link" */
const DELIVERED = new Set(["added", "already_queued", "already_done", "failed"]);
const API_STATUS_TEXT: Record<string, string> = {
  added: "Added to the download queue",
  already_queued: "Already in the download queue",
  already_done: "Already downloaded",
  failed: "In the downloader's failed list",
};

interface ApiResult {
  url: string;
  status: string;
  file?: string;
  reason?: string;
}

/** Match pattern of the downloader's host (match patterns can't hold a port) */
function hostPattern(url: string): string {
  const u = new URL(url);
  return `${u.protocol}//${u.hostname}/*`;
}

/** Readable reason for a failed fetch */
export async function describe(e: unknown, s: Settings): Promise<string> {
  if (e instanceof DOMException && e.name === "TimeoutError") return `no answer after ${TIMEOUT_MS / 1000} s`;
  if (e instanceof TypeError) {
    // The downloader doesn't answer CORS preflights: without the host permission, JSON POSTs are blocked
    const pattern = hostPattern(s.downloader.url);
    if (!(await chrome.permissions.contains({ origins: [pattern] }))) {
      return `blocked: no access to ${pattern} (Options → Downloader → Grant)`;
    }
    return "unreachable (downloader stopped or wrong URL)";
  }
  return e instanceof Error ? e.message : String(e);
}

export async function request(s: Settings, method: "GET" | "POST", path: string, body?: unknown) {
  const headers: Record<string, string> = { accept: "application/json" };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (s.downloader.token) headers.authorization = `Bearer ${s.downloader.token}`;
  const res = await fetch(s.downloader.url + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  let json: any = null;
  try {
    json = await res.json();
  } catch {
    // not JSON: handled by the callers through the status
  }
  return { status: res.status, json };
}

export function httpError(status: number, json: any): string {
  const detail = json?.error ?? json?.detail ?? "";
  const hint: Record<number, string> = {
    401: "token missing or wrong",
    413: "request too large",
    415: "wrong content type",
  };
  return `HTTP ${status}${hint[status] ? ` (${hint[status]})` : ""}${detail ? `: ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`;
}

export async function getDownloaderState(): Promise<DownloaderState | null> {
  const data = await chrome.storage.session.get(DOWNLOADER_STATE_KEY);
  return (data[DOWNLOADER_STATE_KEY] as DownloaderState | undefined) ?? null;
}

/** GET /health; the result is kept in storage.session (shown by the popup and the options). */
export async function checkDownloader(): Promise<DownloaderState> {
  const s = await loadSettings();
  const state: DownloaderState = { ok: false, url: s.downloader.url, checkedAt: Date.now(), error: null };
  try {
    const { status, json } = await request(s, "GET", "/health");
    state.ok = status === 200 && json?.ok === true;
    if (!state.ok) state.error = status === 200 ? "unexpected answer to /health" : httpError(status, json);
  } catch (e) {
    state.error = await describe(e, s);
  }
  const prev = await getDownloaderState();
  if (prev?.ok !== state.ok || prev?.url !== state.url) {
    if (state.ok) log.info(`downloader is up (${state.url})`);
    else log.warn(`downloader is down (${state.url}): ${state.error}`);
  } else {
    log.debug(`health check: ${state.ok ? "up" : `down, ${state.error}`}`);
  }
  await chrome.storage.session.set({ [DOWNLOADER_STATE_KEY]: state });
  return state;
}

/** Retry alarm: on while links are pending, off otherwise. */
async function setRetryAlarm(on: boolean, s: Settings): Promise<void> {
  const current = await chrome.alarms.get(RETRY_ALARM);
  const period = s.downloader.retrySeconds / 60;
  if (!on) {
    if (current) {
      await chrome.alarms.clear(RETRY_ALARM);
      log.debug("queue empty: retry alarm off");
    }
    return;
  }
  if (current?.periodInMinutes === period) return;
  await chrome.alarms.create(RETRY_ALARM, { delayInMinutes: period, periodInMinutes: period });
  log.info(`retry alarm on: every ${s.downloader.retrySeconds} s`);
}

/** Called when the settings change: if the alarm is on and the interval changed, re-creates it. */
export async function refreshRetryAlarm(s: Settings): Promise<void> {
  if (await chrome.alarms.get(RETRY_ALARM)) await setRetryAlarm(true, s);
}

/** Sends every pending link. `reason` is only for the logs. */
export function flush(reason: string): Promise<FlushResult> {
  return flushQueue(async () => {
    const s = await loadSettings();
    const pending = await pendingEntries();
    const result: FlushResult = { pending: pending.length, sent: 0, rejected: 0, error: null };
    if (pending.length === 0) {
      log.debug(`flush (${reason}): nothing pending`);
      await setRetryAlarm(false, s);
      await updateBadge();
      return result;
    }

    log.info(`flush (${reason}): ${pending.length} pending link(s)`);
    const state = await checkDownloader();
    const retryNote = `Retry every ${s.downloader.retrySeconds} s.`;
    if (!state.ok) {
      result.error = state.error;
      log.info(`${pending.length} link(s) stay pending, next try in ${s.downloader.retrySeconds} s`);
      await updateEntries(new Map(pending.map((e) => [e.id, { attempts: e.attempts + 1, lastError: state.error }])));
      await notifyOutcomes(pending.map((entry) => ({ entry, kind: "pending", detail: `${state.error}. ${retryNote}` })));
      await setRetryAlarm(true, s);
      await updateBadge();
      return result;
    }

    const changes = new Map<string, Partial<HistoryEntry>>();
    const outcomes: Outcome[] = [];
    for (let i = 0; i < pending.length; i += BATCH) {
      const chunk = pending.slice(i, i + BATCH);
      let results: ApiResult[] | null = null;
      try {
        const { status, json } = await request(s, "POST", "/links", { urls: chunk.map((e) => e.url) });
        if (Array.isArray(json?.results)) results = json.results;
        else result.error = httpError(status, json);
      } catch (e) {
        result.error = await describe(e, s);
      }

      // One result per link, in the order of the request (PLAN §6); by URL if the count differs
      const byUrl = new Map((results ?? []).map((r) => [r.url, r]));
      const sameOrder = results?.length === chunk.length;
      if (results && !sameOrder) log.warn(`${results.length} results for ${chunk.length} links: matching them by URL`);
      for (const [j, e] of chunk.entries()) {
        const r = sameOrder ? results![j] : byUrl.get(e.url);
        if (r && DELIVERED.has(r.status)) {
          changes.set(e.id, {
            status: "sent",
            apiStatus: r.status,
            sentAt: Date.now(),
            attempts: e.attempts + 1,
            lastError: null,
            dlState: FIRST_DL_STATE[r.status],
          });
          result.sent++;
          log.info(`sent: ${e.fileName ?? e.url} (${r.status})`);
          outcomes.push({ entry: e, kind: "sent", detail: API_STATUS_TEXT[r.status] + (r.file ? `: ${r.file}` : "") });
        } else if (r) {
          const why = r.reason || r.status;
          changes.set(e.id, { status: "rejected", apiStatus: r.status, attempts: e.attempts + 1, lastError: why });
          result.rejected++;
          log.warn(`rejected by the downloader: ${e.url} (${why})`);
          outcomes.push({ entry: e, kind: "rejected", detail: why });
        } else {
          const why = result.error ?? "no result for this link";
          changes.set(e.id, { attempts: e.attempts + 1, lastError: why });
          log.warn(`still pending: ${e.fileName ?? e.url} (${why})`);
          outcomes.push({ entry: e, kind: "pending", detail: `${why}. ${retryNote}` });
        }
      }
    }
    await updateEntries(changes);
    await notifyOutcomes(outcomes);

    result.pending = pending.length - result.sent - result.rejected;
    log.info(`flush done: ${result.sent} sent, ${result.rejected} rejected, ${result.pending} still pending`);
    await setRetryAlarm(result.pending > 0, s);
    await updateBadge();
    if (result.sent) followDownloads("links sent").catch((e) => log.error("download tracking failed:", e));
    return result;
  });
}
