// The extension's small window (ADR-032): an in-browser alternative to Windows
// notifications. It shows the open "Ask" questions and a feed of the latest events.
// A "popup" window (like sign-in windows): no tabs, no toolbar.
import { createLogger } from "../shared/log";
import { FEED_KEY, FEED_SHOWN_KEY, type FeedItem } from "../shared/messages";
import { createQueue, loadSettings } from "../shared/storage";

const log = createLogger("window");

const WINDOW_KEY = "windowId"; // storage.session
const WINDOW_URL = "window/window.html";
const WIDTH = 420;
const HEIGHT = 400;
const MAX_FEED = 20;

const feedQueue = createQueue();
const windowQueue = createQueue();

async function readFeed(): Promise<FeedItem[]> {
  return ((await chrome.storage.session.get(FEED_KEY))[FEED_KEY] as FeedItem[] | undefined) ?? [];
}

/** Adds an event, or updates the one with the same id (moved to the top). */
export function pushFeed(item: FeedItem): Promise<void> {
  return feedQueue(async () => {
    const feed = (await readFeed()).filter((f) => f.id !== item.id);
    feed.unshift(item);
    await chrome.storage.session.set({ [FEED_KEY]: feed.slice(0, MAX_FEED) });
  });
}

export function takeFeedItem(id: string): Promise<FeedItem | undefined> {
  return feedQueue(async () => {
    const feed = await readFeed();
    const item = feed.find((f) => f.id === id);
    await chrome.storage.session.set({ [FEED_KEY]: feed.filter((f) => f.id !== id) });
    return item;
  });
}

export function clearFeed(): Promise<void> {
  return feedQueue(() => chrome.storage.session.set({ [FEED_KEY]: [] }));
}

/**
 * Opens the window, or brings it back. `focus`: put it in front (questions);
 * otherwise a new window opens without taking the focus, and an open one is left as is.
 */
export function showWindow(focus: boolean): Promise<void> {
  return windowQueue(async () => {
    const id = (await chrome.storage.session.get(WINDOW_KEY))[WINDOW_KEY] as number | undefined;
    if (id !== undefined) {
      try {
        await chrome.windows.get(id);
        if (focus) await chrome.windows.update(id, { focused: true, drawAttention: true });
        return;
      } catch {
        // closed meanwhile: open a new one
      }
    }
    // Top right of the browser window
    const main = await chrome.windows.getLastFocused({ windowTypes: ["normal"] }).catch(() => null);
    const left = main?.left !== undefined && main.width ? Math.max(0, main.left + main.width - WIDTH - 24) : undefined;
    const top = main?.top !== undefined ? main.top + 90 : undefined;
    const w = await chrome.windows.create({ url: WINDOW_URL, type: "popup", width: WIDTH, height: HEIGHT, left, top, focused: focus });
    await chrome.storage.session.set({ [WINDOW_KEY]: w?.id });
    log.info(`window opened (${w?.id}, ${focus ? "in front" : "without focus"})`);
  });
}

/**
 * Window closed: the events it displayed are dropped. Events that arrived while it was
 * closing (never displayed) are kept, and the window opens again for them.
 */
async function onWindowClosed(id: number): Promise<void> {
  const left = await windowQueue(async () => {
    const d = await chrome.storage.session.get([WINDOW_KEY, FEED_SHOWN_KEY]);
    if (d[WINDOW_KEY] !== id) return null;
    await chrome.storage.session.remove([WINDOW_KEY, FEED_SHOWN_KEY]);
    const shownAt = (d[FEED_SHOWN_KEY] as number | undefined) ?? Infinity;
    return feedQueue(async () => {
      const unseen = (await readFeed()).filter((f) => f.at > shownAt);
      await chrome.storage.session.set({ [FEED_KEY]: unseen });
      return unseen.length;
    });
  });
  if (left === null) return;
  await onClosed();
  log.info(`window closed${left ? ` — ${left} new event(s) arrived meanwhile: opening it again` : ""}`);
  if (left) await showWindow((await loadSettings()).notify.windowFront);
}

let onClosed: () => Promise<void> = async () => {};

/** `closed`: called when the window is closed (drops what only lives in it: link lists) */
export function initWindow(closed: () => Promise<void>): void {
  onClosed = closed;
  chrome.windows.onRemoved.addListener((id) => {
    onWindowClosed(id).catch((e) => log.error("window close handling failed:", e));
  });
}
