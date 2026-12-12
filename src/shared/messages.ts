// Messages from the pages (popup, options, content scripts) to the service worker.
// Every request has a typed response; errors come back as { ok: false, error }.
import type { NewLink } from "./history";
import { createLogger } from "./log";
import type { NotifyEvent } from "./settings";

const log = createLogger("msg");

export interface DownloaderState {
  ok: boolean;
  /** Downloader URL this state is about */
  url: string;
  checkedAt: number;
  error: string | null;
}

export interface FlushResult {
  pending: number;
  sent: number;
  rejected: number;
  error: string | null;
}

export type AskChoice = "capture" | "ignore" | "cancel";

/** A download waiting for the user's choice ("Ask" mode), in storage.session */
export interface PendingAsk {
  downloadId: number;
  link: NewLink;
  site: string;
  askedAt: number;
  expiresAt: number;
  /** Paused in Edge while waiting (else held by not answering onDeterminingFilename) */
  paused: boolean;
}
export const ASKS_KEY = "pendingAsks";

/** An event shown in the extension's window (storage.session, newest first) */
export interface FeedItem {
  /** Same id = same item, updated in place (e.g. link:<entry id>: captured -> sent) */
  id: string;
  kind: NotifyEvent;
  title: string;
  message: string;
  detail: string | null;
  at: number;
  /** For duplicates: the link, so "Send anyway" can send it */
  link?: NewLink;
}
export const FEED_KEY = "feed";
/** Newest event time the window has displayed (storage.session, written by the window) */
export const FEED_SHOWN_KEY = "feedShownAt";

/** Links found in a selection (context menu), waiting for the user to pick some (ADR-036) */
export interface LinkPick {
  id: string;
  links: { url: string; text: string }[];
  pageUrl: string | null;
  incognito: boolean;
  /** Where to open the tabs: right after the page's tab */
  windowId?: number;
  tabIndex?: number;
  at: number;
}
export const PICKS_KEY = "linkPicks";

/** Last GET /links answer, kept in storage.session (live progress for the pages) */
export interface DownloadsView {
  checkedAt: number;
  error: string | null;
  /** The download in progress, if any */
  current: {
    url: string;
    name?: string;
    size?: number | null;
    done?: number;
    speed?: number;
    eta_s?: number | null;
  } | null;
}
export const DOWNLOADS_KEY = "downloads";
export type PickAction = "send" | "open" | "cancel";

export interface SendResult {
  captured: number;
  duplicates: number;
  /** Lines that are not http(s) links */
  invalid: string[];
}

/** Request type -> [request payload, response] */
export interface MessageMap {
  "downloader:check": [{}, DownloaderState];
  "queue:flush": [{}, FlushResult];
  /** From a module content script: its page was opened / a button was clicked */
  "module:page": [{ module: string; page: string }, {}];
  "module:click": [{ module: string; page: string; button: string }, {}];
  /** From the popup */
  "ask:resolve": [{ downloadId: number; choice: AskChoice }, {}];
  "links:send": [{ urls: string[] }, SendResult];
  /** Opens the links one tab at a time, in the background (answers at once) */
  "links:open": [{ urls: string[]; windowId?: number }, { queued: number }];
  "history:delete": [{ ids: string[] }, { deleted: number }];
  "history:resend": [{ id: string }, { duplicate: boolean }];
  /** From the extension's window */
  "feed:sendAnyway": [{ id: string }, {}];
  "feed:clear": [{}, {}];
  "pick:apply": [{ id: string; urls: string[]; action: PickAction }, {}];
  /** Asks for a GET /links now (pages showing progress, every few seconds) */
  "downloads:poll": [{}, { followed: number }];
}

export type MessageType = keyof MessageMap;
export type Request<T extends MessageType = MessageType> = { type: T } & MessageMap[T][0];
export type Reply<T extends MessageType> = { ok: true; data: MessageMap[T][1] } | { ok: false; error: string };

/** Sends a request to the service worker and returns its response (throws on error). */
export async function send<T extends MessageType>(type: T, payload: MessageMap[T][0] = {}): Promise<MessageMap[T][1]> {
  log.debug(`-> ${type}`);
  const reply = (await chrome.runtime.sendMessage({ type, ...payload })) as Reply<T> | undefined;
  if (!reply) throw new Error(`no reply to ${type}`);
  if (!reply.ok) throw new Error(reply.error);
  return reply.data;
}

/** Stored in chrome.storage.session by the service worker, read by the pages */
export const DOWNLOADER_STATE_KEY = "downloaderState";
