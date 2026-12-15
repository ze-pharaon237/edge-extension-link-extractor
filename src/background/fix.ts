// Dead links: a sent download stopped on a link or network error (a dead fetchio link answers
// 502, seen as "network"). A new link to the same file resumes it where it stopped
// (POST /api/downloads/{id}/resume {url}); the downloader checks that it is the same file
// (same size) and answers through the download's state. One fix at a time.
//
// - "Update link" (popup, window, history) sets the target and opens the entry's page in a new
//   tab: a link captured from that page is used for it at once.
// - Any other link captured while a dead link waits gets the question "use this link for
//   <file>?" (window and popup, plus a system notification as for Ask mode). No answer within
//   ask.timeoutSeconds = sent as a new download. Proposed first: the target, else a dead link
//   from the same page, else the oldest one. While a question is open, other links go as usual.
import { httpError, request } from "../shared/api";
import { isDeadLink, readHistory, type HistoryEntry, type NewLink } from "../shared/history";
import { createLogger } from "../shared/log";
import { FIX_ASK_KEY, FIX_TARGET_KEY, type FixChoice, type FixTarget, type PendingFix } from "../shared/messages";
import { loadSettings } from "../shared/storage";
import { describe } from "./delivery";
import { findEntry, updateEntries } from "./history";
import { notifyFixed, notifyInfo } from "./notify";
import { followDownloads } from "./tracker";
import { showWindow } from "./window";

const log = createLogger("fix");

const KEEPALIVE_MS = 20_000;
let timer: ReturnType<typeof setTimeout> | undefined;
let keepalive: ReturnType<typeof setInterval> | undefined;
let sendAsNew: (link: NewLink) => Promise<void> = async () => {};

function label(e: { fileName: string | null; url: string }): string {
  return e.fileName ?? e.url;
}

async function getTarget(): Promise<FixTarget | null> {
  return ((await chrome.storage.session.get(FIX_TARGET_KEY))[FIX_TARGET_KEY] as FixTarget | undefined) ?? null;
}

async function setTarget(t: FixTarget | null): Promise<void> {
  if (t) await chrome.storage.session.set({ [FIX_TARGET_KEY]: t });
  else await chrome.storage.session.remove(FIX_TARGET_KEY);
}

async function getQuestion(): Promise<PendingFix | null> {
  return ((await chrome.storage.session.get(FIX_ASK_KEY))[FIX_ASK_KEY] as PendingFix | undefined) ?? null;
}

async function setQuestion(q: PendingFix | null): Promise<void> {
  if (q) await chrome.storage.session.set({ [FIX_ASK_KEY]: q });
  else await chrome.storage.session.remove(FIX_ASK_KEY);
}

/** The question's timer; the worker is kept awake while it runs (any API call resets the idle timer) */
function startTimer(id: string, ms: number): void {
  stopTimer();
  timer = setTimeout(() => {
    log.info("no answer in time: sent as a new download");
    resolveFix(id, "new", "timeout").catch((e) => log.error("timeout decision failed:", e));
  }, Math.max(0, ms));
  keepalive = setInterval(() => chrome.runtime.getPlatformInfo().catch(() => {}), KEEPALIVE_MS);
}

function stopTimer(): void {
  clearTimeout(timer);
  clearInterval(keepalive);
  timer = keepalive = undefined;
}

/** "Update link": the next link captured from the entry's page is used for it. Opens that page. */
export async function startFix(entryId: string): Promise<{ opened: boolean }> {
  const e = await findEntry(entryId);
  if (!e || !isDeadLink(e)) throw new Error("this download is not waiting for a new link");
  await setTarget({ entryId, at: Date.now() });
  log.info(`waiting for a new link for ${label(e)}${e.sourcePage ? `, opening ${e.sourcePage}` : " (no page known)"}`);
  if (!e.sourcePage) return { opened: false };
  await chrome.tabs.create({ url: e.sourcePage, active: true });
  return { opened: true };
}

export async function cancelFix(): Promise<void> {
  await setTarget(null);
  log.info("no longer waiting for a new link");
}

/**
 * Called for each newly captured link (not already in the history). Returns true when the link
 * is taken for a dead download (used now, or held by the question), false to send it as usual.
 */
export async function offerFix(link: NewLink): Promise<boolean> {
  const dead = (await readHistory()).filter(isDeadLink); // newest first
  const target = await getTarget();
  const t = target ? dead.find((e) => e.id === target.entryId) : undefined;
  if (target && !t) await setTarget(null); // fixed or gone meanwhile
  if (!dead.length) return false;
  if (await getQuestion()) {
    log.info(`${label(link)}: a dead link question is already open, sent as usual`);
    return false;
  }
  if (t && link.sourcePage && link.sourcePage === t.sourcePage) {
    log.info(`${label(link)}: captured from the page of ${label(t)}, used for its dead download`);
    await applyFix(t.id, link);
    return true;
  }
  const samePage = link.sourcePage ? dead.find((e) => e.sourcePage === link.sourcePage) : undefined;
  await askFix(t ?? samePage ?? dead[dead.length - 1], link);
  return true;
}

async function askFix(e: HistoryEntry, link: NewLink): Promise<void> {
  const s = await loadSettings();
  const now = Date.now();
  const ms = s.ask.timeoutSeconds * 1000;
  const q: PendingFix = { id: crypto.randomUUID(), link, entryId: e.id, entryName: label(e), askedAt: now, expiresAt: now + ms };
  await setQuestion(q);
  startTimer(q.id, ms);
  log.info(`${label(link)}: asking whether to use it for the dead download ${q.entryName} (${s.ask.timeoutSeconds} s)`);

  // Same channels as the Ask questions; at least the window
  const inWindow = s.notify.window.ask || !s.notify.system.ask;
  if (inWindow) showWindow(true).catch((err) => log.error("could not open the window:", err));
  if (!s.notify.system.ask) return;
  try {
    await chrome.notifications.create(`fix:${q.id}`, {
      type: "basic",
      iconUrl: "icons/icon-128.png",
      title: "Use this link for the dead download?",
      message: q.entryName,
      contextMessage: `New link: ${label(link)} · ${s.ask.timeoutSeconds} s, then sent as new`,
      buttons: [{ title: "Use for the dead download" }, { title: "Send as new" }],
      requireInteraction: true,
      priority: 2,
    });
  } catch (err) {
    log.error("could not show the question notification:", err);
    if (!inWindow) await resolveFix(q.id, "new", "notification failed");
  }
}

/** Answer to the question (window, popup, notification, timeout) */
export async function resolveFix(id: string, choice: FixChoice, why: string): Promise<void> {
  const q = await getQuestion();
  if (!q || q.id !== id) {
    log.debug(`question ${id}: already decided (${why} ignored)`);
    return;
  }
  await setQuestion(null); // first: a second answer does nothing
  stopTimer();
  chrome.notifications.clear(`fix:${id}`).catch(() => {});
  log.info(`${label(q.link)}: ${choice === "fix" ? `used for ${q.entryName}` : "sent as a new download"} (${why})`);
  if (choice === "fix") await applyFix(q.entryId, q.link);
  else await sendAsNew(q.link);
}

/** Gives the new link to the dead download; if that's not possible, sends the link as a new download. */
async function applyFix(entryId: string, link: NewLink): Promise<void> {
  const e = await findEntry(entryId);
  if (!e || !isDeadLink(e)) {
    await notifyInfo("Sent as a new download", `${label(link)}: the dead download no longer waits for a link.`);
    await sendAsNew(link);
    return;
  }
  const s = await loadSettings();
  let error: string;
  try {
    const { status, json } = await request(s, "POST", `/api/downloads/${encodeURIComponent(e.dlId!)}/resume`, { url: link.url });
    if (status === 202) {
      const change: Partial<HistoryEntry> = {
        url: link.url,
        previousUrls: [...(e.previousUrls ?? []), e.url],
        dlState: "checking",
        dlError: null,
        dlErrorKind: null,
        dlNotice: null,
        dlCheckedAt: Date.now(),
        lastError: null,
      };
      await updateEntries(new Map([[e.id, change]]));
      if ((await getTarget())?.entryId === e.id) await setTarget(null);
      log.info(`${label(e)}: new link given to download ${e.dlId}, the downloader checks it`);
      await notifyFixed({ ...e, ...change });
      followDownloads("dead link updated").catch((err) => log.error("download tracking failed:", err));
      return;
    }
    if (status === 404) await updateEntries(new Map([[e.id, { dlState: "removed", dlCheckedAt: Date.now() }]]));
    error = httpError(status, json);
  } catch (err) {
    error = await describe(err, s);
  }
  log.warn(`${label(e)}: link not updated (${error}), sent as a new download`);
  await notifyInfo("Dead link not updated", `${label(e)}: ${error}. The new link is sent as a new download.`);
  await sendAsNew(link);
}

/**
 * `send`: sends a link as a new download (skipping this module). On worker start, an open
 * question gets its timer back (an expired one: sent as new now).
 */
export async function initFix(send: (link: NewLink) => Promise<void>): Promise<void> {
  sendAsNew = send;
  const q = await getQuestion();
  if (!q || timer) return;
  log.info("dead link question restored after a worker restart");
  startTimer(q.id, q.expiresAt - Date.now());
}
