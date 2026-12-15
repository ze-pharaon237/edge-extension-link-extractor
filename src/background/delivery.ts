// Sending of the queue (= pending history entries) to the downloader (API 0.7, src/shared/api.ts).
// No state in memory: the queue is in storage, retries use chrome.alarms.
import { createLogger } from "../shared/log";
import { httpError, hostPattern, request, TIMEOUT_MS } from "../shared/api";
import type { HistoryEntry } from "../shared/history";
import { DOWNLOADER_STATE_KEY, type DownloaderState, type FlushResult } from "../shared/messages";
import type { Settings } from "../shared/settings";
import { createQueue, loadSettings } from "../shared/storage";
import { updateBadge } from "./badge";
import { pendingEntries, updateEntries } from "./history";
import { notifyOutcomes, type Outcome } from "./notify";
import { followDownloads } from "./tracker";

const log = createLogger("delivery");
const flushQueue = createQueue(); // one flush at a time; a flush asked meanwhile runs right after

export const RETRY_ALARM = "retry-pending";
const BATCH = 1000; // API limit per request

/** Result of starting one link: its download id, a refusal (invalid link) or an error (retry later) */
interface Started {
  id?: string;
  rejected?: string;
  error?: string;
}

/** Readable reason for a failed fetch */
export async function describe(e: unknown, s: Settings): Promise<string> {
  if (e instanceof DOMException && e.name === "TimeoutError") return `no answer after ${TIMEOUT_MS / 1000} s`;
  if (e instanceof TypeError) {
    // The downloader doesn't answer CORS preflights: without the host permission, its requests are blocked
    const pattern = hostPattern(s.downloader.url);
    if (pattern && !(await chrome.permissions.contains({ origins: [pattern] }))) {
      return `blocked: no access to ${pattern} (Options → Downloader → Grant)`;
    }
    return "unreachable (downloader stopped or wrong URL)";
  }
  return e instanceof Error ? e.message : String(e);
}

/** Options sent with each link: only those set (0 = the downloader's own setting) */
function startOptions(s: Settings): { connections?: number; parts?: number } {
  return {
    ...(s.downloader.connections ? { connections: s.downloader.connections } : {}),
    ...(s.downloader.parts ? { parts: s.downloader.parts } : {}),
  };
}

/** POST /api/downloads: one link */
async function startOne(s: Settings, url: string): Promise<Started> {
  try {
    const { status, json } = await request(s, "POST", "/api/downloads", { url, ...startOptions(s) });
    if (status === 202 && typeof json?.id === "string") return { id: json.id };
    if (status === 400) return { rejected: json?.detail ?? httpError(status, json) };
    return { error: httpError(status, json) };
  } catch (e) {
    return { error: await describe(e, s) };
  }
}

/**
 * POST /api/downloads/batch. All or nothing: one invalid link refuses the whole batch (400,
 * nothing started), then each link is sent alone so only the bad ones are rejected. The
 * downloader only checks for http(s), which the capture already does: this should be rare.
 */
async function startBatch(s: Settings, urls: string[]): Promise<Started[]> {
  if (urls.length === 1) return [await startOne(s, urls[0])];
  try {
    const { status, json } = await request(s, "POST", "/api/downloads/batch", { urls, ...startOptions(s) });
    if (status === 202 && Array.isArray(json?.ids)) {
      if (json.ids.length !== urls.length) log.warn(`${json.ids.length} ids for ${urls.length} links`);
      return urls.map((_, j) => (typeof json.ids[j] === "string" ? { id: json.ids[j] } : { error: "no download id for this link" }));
    }
    if (status !== 400) {
      const error = httpError(status, json);
      return urls.map(() => ({ error }));
    }
    log.warn(`batch refused (${json?.detail ?? "HTTP 400"}): sending the ${urls.length} links one by one`);
  } catch (e) {
    const error = await describe(e, s);
    return urls.map(() => ({ error }));
  }
  const out: Started[] = [];
  for (const url of urls) out.push(await startOne(s, url));
  return out;
}

export async function getDownloaderState(): Promise<DownloaderState | null> {
  const data = await chrome.storage.session.get(DOWNLOADER_STATE_KEY);
  return (data[DOWNLOADER_STATE_KEY] as DownloaderState | undefined) ?? null;
}

/**
 * GET /api/health (no token), then the token: an unknown download id answers 404 when the token
 * is accepted, 401 when it isn't (cheaper than listing). Kept in storage.session (popup, options).
 */
export async function checkDownloader(): Promise<DownloaderState> {
  const s = await loadSettings();
  const state: DownloaderState = { ok: false, url: s.downloader.url, checkedAt: Date.now(), error: null };
  try {
    const health = await request(s, "GET", "/api/health");
    if (health.status !== 200 || health.json?.status !== "ok") {
      state.error = health.status === 200 ? "unexpected answer to /api/health (old downloader?)" : httpError(health.status, health.json);
    } else {
      const auth = await request(s, "GET", "/api/downloads/token-check");
      state.ok = auth.status !== 401;
      if (!state.ok) state.error = `token ${s.downloader.token ? "refused" : "missing"} (Options → Downloader → Token)`;
    }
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
      const results = await startBatch(s, chunk.map((e) => e.url));
      for (const [j, e] of chunk.entries()) {
        const r = results[j];
        if (r.id) {
          changes.set(e.id, {
            status: "sent",
            apiStatus: null,
            sentAt: Date.now(),
            attempts: e.attempts + 1,
            lastError: null,
            dlId: r.id,
            dlState: "queued",
            dlError: null,
            dlErrorKind: null,
            dlNotice: null,
            dlCheckedAt: Date.now(),
          });
          result.sent++;
          log.info(`sent: ${e.fileName ?? e.url} (download ${r.id})`);
          outcomes.push({ entry: e, kind: "sent", detail: "Started in the downloader" });
        } else if (r.rejected) {
          changes.set(e.id, { status: "rejected", attempts: e.attempts + 1, lastError: r.rejected });
          result.rejected++;
          log.warn(`rejected by the downloader: ${e.url} (${r.rejected})`);
          outcomes.push({ entry: e, kind: "rejected", detail: r.rejected });
        } else {
          const why = r.error ?? "no answer for this link";
          result.error ??= why;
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
