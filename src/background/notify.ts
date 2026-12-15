// Visual feedback (ADR-024, ADR-032). Each event goes to the channels chosen in
// Options → Notifications: Windows notifications and/or the extension's window.
// An id is reused as a link moves on (captured -> sent / waiting / rejected), so the
// same notification or window line is updated instead of adding a new one.
import { isDeadLink, type HistoryEntry, type NewLink } from "../shared/history";
import { createLogger } from "../shared/log";
import type { NotifyEvent } from "../shared/settings";
import { loadSettings } from "../shared/storage";
import { pushFeed, showWindow, takeFeedItem } from "./window";

const log = createLogger("notify");

const ICON = "icons/icon-128.png";
const DATA_KEY = "notificationData"; // storage.session: notification id -> link (for "Send anyway")
const MAX_SEPARATE = 3; // above this, one summary

export type Outcome = { entry: HistoryEntry; kind: "sent" | "rejected" | "pending"; detail: string };

async function readData(): Promise<Record<string, NewLink>> {
  return ((await chrome.storage.session.get(DATA_KEY))[DATA_KEY] as Record<string, NewLink> | undefined) ?? {};
}

function label(e: { fileName: string | null; url: string }): string {
  return e.fileName ?? e.url;
}

interface EmitOptions {
  detail?: string;
  /** Duplicate: offers "Send anyway" */
  link?: NewLink;
}

/** Sends one event to the channels enabled for its kind. */
async function emit(kind: NotifyEvent, id: string, title: string, message: string, o: EmitOptions = {}): Promise<void> {
  const s = await loadSettings();
  const system = s.notify.system[kind];
  const window = s.notify.window[kind];
  log.debug(`${kind} ${id}: ${title} · ${message}${system ? " [windows]" : ""}${window ? " [window]" : ""}`);

  if (window) {
    try {
      await pushFeed({ id, kind, title, message, detail: o.detail ?? null, at: Date.now(), link: o.link });
      await showWindow(s.notify.windowFront);
    } catch (e) {
      log.error("could not show the event in the window:", e);
    }
  }
  if (system) {
    try {
      if (o.link) await chrome.storage.session.set({ [DATA_KEY]: { ...(await readData()), [id]: o.link } });
      await chrome.notifications.create(id, {
        type: "basic",
        iconUrl: ICON,
        title,
        message,
        contextMessage: o.detail,
        silent: true,
        priority: 0,
        ...(o.link ? { buttons: [{ title: "Send anyway" }], requireInteraction: true } : {}),
      } as chrome.notifications.NotificationCreateOptions);
    } catch (e) {
      log.error("could not show a notification:", e);
    }
  }
}

export async function notifyCaptured(entry: HistoryEntry): Promise<void> {
  await emit("captured", `link:${entry.id}`, "Link captured", label(entry), { detail: "Sending to the downloader…" });
}

export async function notifyDuplicate(link: NewLink, existing: HistoryEntry): Promise<void> {
  await emit("duplicate", `dup:${existing.id}:${Date.now()}`, "Already captured", label(link), {
    detail: `Not sent again (in history: ${existing.status}).`,
    link,
  });
}

/**
 * Result of a send. Shown for each link the first time it is tried, and when it finally
 * leaves the queue; retries that change nothing stay quiet.
 */
export async function notifyOutcomes(outcomes: Outcome[]): Promise<void> {
  const shown = outcomes.filter((o) => o.kind !== "pending" || o.entry.attempts === 0);
  if (shown.length === 0) return;
  const KIND = { sent: "sent", pending: "waiting", rejected: "rejected" } as const;

  if (shown.length > MAX_SEPARATE) {
    const count = (k: Outcome["kind"]) => shown.filter((o) => o.kind === k).length;
    const parts = [`${count("sent")} sent`, `${count("pending")} waiting`, `${count("rejected")} rejected`];
    // The summary counts as the "worst" kind it holds
    const kind = count("rejected") ? "rejected" : count("pending") ? "waiting" : "sent";
    await emit(kind, `summary:${Date.now()}`, `${shown.length} links`, parts.join(" · "));
    return;
  }
  for (const o of shown) {
    const title = { sent: "Sent to the downloader", pending: "Waiting for the downloader", rejected: "Rejected by the downloader" }[o.kind];
    await emit(KIND[o.kind], `link:${o.entry.id}`, title, label(o.entry), { detail: o.detail });
  }
}

export async function notifyDownloaded(entry: HistoryEntry, state: "done" | "removed"): Promise<void> {
  const title = state === "done" ? "Download finished" : "Removed from the downloader";
  await emit("finished", `link:${entry.id}`, title, label(entry));
}

/** Something to do: choose in the downloader (file already there), fix a disk error, or give a new link */
export async function notifyAction(entry: HistoryEntry): Promise<void> {
  const [title, detail] =
    entry.dlState === "exists"
      ? ["File already there", `Choose in the downloader: download anyway, replace or cancel.${entry.dlNotice ? ` ${entry.dlNotice}` : ""}`]
      : isDeadLink(entry)
        ? ["Dead link", `${entry.dlError ?? "Link error"}. Update link: opens its page, the next link captured is used for it.`]
        : ["Download stopped", `${entry.dlError ?? "Error"}. See the downloader.`];
  await emit("action", `link:${entry.id}`, title, label(entry), { detail });
}

/** A dead download got its new link */
export async function notifyFixed(entry: HistoryEntry): Promise<void> {
  await emit("sent", `link:${entry.id}`, "Dead link updated", label(entry), { detail: "The downloader checks the new link and resumes." });
}

export async function notifyCancelled(name: string, why: string): Promise<void> {
  await emit("cancelled", `cancel:${Date.now()}`, "Download cancelled", name, { detail: why });
}

/** Generic message (summaries, errors…) */
export async function notifyInfo(title: string, message: string): Promise<void> {
  await emit("info", `info:${Date.now()}`, title, message);
}

export interface NotificationHandlers {
  sendAnyway: (link: NewLink) => Promise<void>;
  /** "Ask" questions (ids "ask:<downloadId>") */
  askChoice: (downloadId: number, choice: "capture" | "ignore" | "cancel", why: string) => Promise<void>;
  /** "Use for the dead download?" question (ids "fix:<question id>") */
  fixChoice: (id: string, choice: "fix" | "new", why: string) => Promise<void>;
}

let handlers: NotificationHandlers | null = null;

/** "Send anyway" clicked in the window */
export async function sendAnywayFromFeed(id: string): Promise<void> {
  const item = await takeFeedItem(id);
  if (!item?.link) throw new Error("link data lost, cannot send it again");
  log.info(`send anyway (window): ${item.link.url}`);
  await handlers?.sendAnyway(item.link);
}

export function initNotifications(h: NotificationHandlers): void {
  handlers = h;
  const forget = async (id: string) => {
    const data = await readData();
    if (id in data) {
      delete data[id];
      await chrome.storage.session.set({ [DATA_KEY]: data });
    }
  };
  const askId = (id: string) => (id.startsWith("ask:") ? Number(id.slice(4)) : null);
  const fixId = (id: string) => (id.startsWith("fix:") ? id.slice(4) : null);

  chrome.notifications.onButtonClicked.addListener(async (id, button) => {
    log.debug(`notification ${id}: button ${button} clicked`);

    const downloadId = askId(id);
    if (downloadId !== null) {
      const choice = button === 0 ? "capture" : "ignore";
      h.askChoice(downloadId, choice, "button").catch((e) => log.error("ask decision failed:", e));
      return;
    }
    const fix = fixId(id);
    if (fix !== null) {
      h.fixChoice(fix, button === 0 ? "fix" : "new", "button").catch((e) => log.error("fix decision failed:", e));
      return;
    }

    if (!id.startsWith("dup:") || button !== 0) return;
    const link = (await readData())[id];
    chrome.notifications.clear(id);
    await forget(id);
    if (!link) {
      log.warn(`notification ${id}: link data lost, cannot send it again`);
      return;
    }
    log.info(`send anyway: ${link.url}`);
    h.sendAnyway(link).catch((e) => log.error("send anyway failed:", e));
  });

  // A click on the body of a question keeps it open: only the buttons decide
  chrome.notifications.onClicked.addListener((id) => {
    if (askId(id) === null && fixId(id) === null) chrome.notifications.clear(id);
  });

  chrome.notifications.onClosed.addListener((id, byUser) => {
    const downloadId = askId(id);
    if (downloadId !== null) {
      // Closed by the user = let Edge download; closed by us = already decided
      if (byUser) h.askChoice(downloadId, "ignore", "notification closed").catch((e) => log.error("ask decision failed:", e));
      return;
    }
    const fix = fixId(id);
    if (fix !== null) {
      // Closed by the user = send the link as a new download
      if (byUser) h.fixChoice(fix, "new", "notification closed").catch((e) => log.error("fix decision failed:", e));
      return;
    }
    void forget(id);
  });
}
