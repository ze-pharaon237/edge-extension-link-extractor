// "Ask" mode (PLAN §4.3, ADR-030): the user chooses between Capture and "Let Edge download".
//
// Edge stops waiting for onDeterminingFilename after ~15 s and downloads anyway, so the
// download is PAUSED in Edge and released at once; the choice then cancels it (capture)
// or resumes it (let Edge download). If the pause fails, the old way is used: suggest()
// is held (Edge may go on by itself after ~15 s).
//
// The question is shown in the popup, and as chosen in Options → Notifications: the
// extension's window (put in front) and/or a Windows notification with two buttons
// (closing it = let Edge download). After ask.timeoutSeconds, ask.onTimeout applies.
import { formatSize } from "../shared/format";
import type { NewLink } from "../shared/history";
import { createLogger } from "../shared/log";
import { ASKS_KEY, type AskChoice as Choice, type PendingAsk } from "../shared/messages";
import { loadSettings } from "../shared/storage";
import { notifyCancelled, notifyInfo } from "./notify";
import { showWindow } from "./window";

const log = createLogger("ask");

const KEEPALIVE_MS = 20_000;

export type { Choice };

interface Waiter {
  /** Set only when the download is held instead of paused */
  suggest: (() => void) | null;
  timer: ReturnType<typeof setTimeout>;
}

const waiting = new Map<number, Waiter>();
let keepalive: ReturnType<typeof setInterval> | undefined;
let onCapture: (link: NewLink) => Promise<void> = async () => {};

export function notificationId(downloadId: number): string {
  return `ask:${downloadId}`;
}

async function readAsks(): Promise<Record<string, PendingAsk>> {
  return ((await chrome.storage.session.get(ASKS_KEY))[ASKS_KEY] as Record<string, PendingAsk> | undefined) ?? {};
}

async function writeAsks(asks: Record<string, PendingAsk>): Promise<void> {
  await chrome.storage.session.set({ [ASKS_KEY]: asks });
}

/** Keeps the worker awake while a timer runs (any extension API call resets the idle timer) */
function updateKeepalive(): void {
  if (waiting.size > 0 && !keepalive) {
    keepalive = setInterval(() => chrome.runtime.getPlatformInfo().catch(() => {}), KEEPALIVE_MS);
    log.debug("keepalive on");
  } else if (waiting.size === 0 && keepalive) {
    clearInterval(keepalive);
    keepalive = undefined;
    log.debug("keepalive off");
  }
}

function startTimer(downloadId: number, ms: number, onTimeout: Choice, suggest: (() => void) | null): void {
  const timer = setTimeout(() => {
    log.info(`download #${downloadId}: no answer in time -> ${onTimeout}`);
    resolveAsk(downloadId, onTimeout, "timeout").catch((e) => log.error("timeout decision failed:", e));
  }, Math.max(0, ms));
  waiting.set(downloadId, { suggest, timer });
  updateKeepalive();
}

/**
 * Asks the user about a download. `suggest` releases onDeterminingFilename: it is called
 * here right after the pause, or later by resolveAsk if the pause failed.
 */
export async function ask(downloadId: number, link: NewLink, site: string, suggest: () => void): Promise<void> {
  const s = await loadSettings();
  let paused = false;
  try {
    await chrome.downloads.pause(downloadId);
    paused = true;
    suggest(); // Edge can name the file; the data waits
    log.debug(`download #${downloadId} paused while asking`);
  } catch (e) {
    log.warn(`download #${downloadId}: could not pause it, holding it instead (Edge may go on after ~15 s):`, e);
  }

  const now = Date.now();
  const timeoutMs = s.ask.timeoutSeconds * 1000;
  startTimer(downloadId, timeoutMs, s.ask.onTimeout, paused ? null : suggest);
  await writeAsks({ ...(await readAsks()), [downloadId]: { downloadId, link, site, askedAt: now, expiresAt: now + timeoutMs, paused } });

  const then = { capture: "captured", ignore: "left to Edge", cancel: "cancelled" }[s.ask.onTimeout];
  log.info(`download #${downloadId} "${link.fileName}": asking (${s.ask.timeoutSeconds} s, then ${then})`);
  // At least one channel: without any, the window is used
  const inWindow = s.notify.window.ask || !s.notify.system.ask;
  if (inWindow) showWindow(true).catch((e) => log.error("could not open the window:", e));
  if (!s.notify.system.ask) return;
  try {
    await chrome.notifications.create(notificationId(downloadId), {
      type: "basic",
      iconUrl: "icons/icon-128.png",
      title: "Capture this download?",
      message: link.fileName ?? link.url,
      contextMessage: [site, formatSize(link.size), `${s.ask.timeoutSeconds} s, then ${then}`].filter(Boolean).join(" · "),
      buttons: [{ title: "Capture" }, { title: "Let Edge download" }],
      requireInteraction: true,
      priority: 2,
    });
  } catch (e) {
    log.error("could not show the question notification:", e);
    if (!inWindow) await resolveAsk(downloadId, "ignore", "notification failed");
  }
}

/** Applies the user's choice (notification, popup, question window, timeout). */
export async function resolveAsk(downloadId: number, choice: Choice, why: string): Promise<void> {
  const waiter = waiting.get(downloadId);
  const asks = await readAsks();
  const question = asks[downloadId];
  if (!waiter && !question) {
    log.debug(`download #${downloadId}: already decided (${why} ignored)`);
    return;
  }

  // Forget the question first: a second answer (double click, timeout) does nothing
  if (waiter) clearTimeout(waiter.timer);
  waiting.delete(downloadId);
  updateKeepalive();
  delete asks[downloadId];
  await writeAsks(asks);
  chrome.notifications.clear(notificationId(downloadId)).catch(() => {});

  const name = question?.link.fileName ?? `#${downloadId}`;
  log.info(`download #${downloadId} "${name}": ${choice} (${why})`);

  if (choice === "ignore") {
    if (waiter?.suggest) {
      waiter.suggest();
      return;
    }
    try {
      await chrome.downloads.resume(downloadId);
      log.debug(`download #${downloadId} resumed`);
    } catch (e) {
      log.warn(`download #${downloadId}: could not resume it:`, e);
      await notifyInfo("Could not resume", `${name}: resume it from Edge's downloads list, or download it again.`);
    }
    return;
  }

  try {
    await chrome.downloads.cancel(downloadId);
  } catch (e) {
    log.warn(`download #${downloadId}: could not cancel it, left to Edge:`, e);
    waiter?.suggest?.();
    await notifyInfo(choice === "cancel" ? "Not cancelled" : "Not captured", `${name}: Edge could not stop this download (already finished?).`);
    return;
  }
  chrome.downloads.erase({ id: downloadId }).catch((e) => log.warn(`download #${downloadId}: not erased from Edge's list:`, e));
  if (choice === "cancel") {
    await notifyCancelled(name, why === "timeout" ? "No answer in time." : "Sent nowhere.");
    return;
  }
  if (!question) {
    log.warn(`download #${downloadId}: cancelled, but its details were lost: nothing to send`);
    return;
  }
  await onCapture(question.link);
}

export async function pendingAsks(): Promise<PendingAsk[]> {
  return Object.values(await readAsks());
}

/**
 * On worker start: paused downloads still wait for an answer; their timers are restarted
 * (expired ones get the timeout action now). Held ones lost their suggest(): Edge went on
 * with them, so they are dropped once expired.
 */
export async function initAsk(capture: (link: NewLink) => Promise<void>): Promise<void> {
  onCapture = capture;

  const s = await loadSettings();
  const asks = await readAsks();
  const now = Date.now();
  for (const q of Object.values(asks)) {
    if (waiting.has(q.downloadId)) continue;
    if (q.paused) {
      log.info(`download #${q.downloadId}: question restored after a worker restart`);
      startTimer(q.downloadId, q.expiresAt - now, s.ask.onTimeout, null);
    } else if (q.expiresAt <= now) {
      delete asks[q.downloadId];
      chrome.notifications.clear(notificationId(q.downloadId)).catch(() => {});
      log.info(`download #${q.downloadId}: expired question dropped (Edge kept the download)`);
      await writeAsks(asks);
    }
  }
}
