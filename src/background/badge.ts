// Badge on the toolbar icon:
//   - links waiting for the downloader: their count, on a muted red;
//   - otherwise: links captured since Edge started, on grey (nothing if 0).
import { createLogger } from "../shared/log";
import { pendingEntries } from "./history";

const log = createLogger("badge");

const CAPTURED_KEY = "capturedCount"; // in storage.session: reset when Edge restarts
const PENDING_COLOR = "#a5524c";
const CAPTURED_COLOR = "#5a5d63";

export async function countCapture(): Promise<void> {
  const data = await chrome.storage.session.get(CAPTURED_KEY);
  const n = ((data[CAPTURED_KEY] as number | undefined) ?? 0) + 1;
  await chrome.storage.session.set({ [CAPTURED_KEY]: n });
}

export async function updateBadge(): Promise<void> {
  try {
    const pending = (await pendingEntries()).length;
    const captured = ((await chrome.storage.session.get(CAPTURED_KEY))[CAPTURED_KEY] as number | undefined) ?? 0;
    const [text, color, title] =
      pending > 0
        ? [String(pending), PENDING_COLOR, `${pending} link(s) waiting for the downloader`]
        : [captured > 0 ? String(captured) : "", CAPTURED_COLOR, `${captured} link(s) captured since Edge started`];
    await chrome.action.setBadgeText({ text });
    await chrome.action.setBadgeBackgroundColor({ color });
    await chrome.action.setBadgeTextColor({ color: "#ffffff" });
    await chrome.action.setTitle({ title: `NgBlays - Link Extractor\n${title}` });
    log.debug(`badge: "${text}" (${pending} pending, ${captured} captured)`);
  } catch (e) {
    log.error("could not update the badge:", e);
  }
}
