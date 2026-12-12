// Context menu (PLAN §4.9, ADR-034, ADR-036). Edge groups the entries under the extension's name.
// - on a link: "Send to downloader"; on module links (Datanodes…) also "Open in new tab";
// - on a selection: "Choose links in selection…": the real links (href) of the selection are
//   read in the page (activeTab), then listed in the extension's window with check boxes,
//   to send or open only the chosen ones.
// Manual sends skip the filters but keep the dedup (sendManual).
import { createLogger } from "../shared/log";
import { PICKS_KEY, type LinkPick, type PickAction } from "../shared/messages";
import { createQueue } from "../shared/storage";
import { SITE_MODULES } from "../modules";
import { sendManual } from "./capture";
import { notifyInfo } from "./notify";
import { openLinks } from "./tabs";
import { showWindow } from "./window";

const log = createLogger("menu");

const SEND_LINK = "send-link";
const OPEN_MODULE_LINK = "open-module-link";
const PICK_SELECTION = "pick-selection";

const pickQueue = createQueue();

/** Every http(s) URL written in a text (trailing punctuation removed) */
export function linksInText(text: string): string[] {
  const found = text.match(/https?:\/\/[^\s"'<>]+/gi) ?? [];
  return [...new Set(found.map((u) => u.replace(/[).,;:!?\]]+$/, "")))];
}

/** (Re)creates the entries. Done at every worker start: removeAll + create is idempotent. */
export function createMenus(why: string): void {
  const pages = SITE_MODULES.flatMap((m) => m.pageMatches);
  const items: chrome.contextMenus.CreateProperties[] = [
    { id: SEND_LINK, title: "Send to downloader", contexts: ["link"] },
    { id: OPEN_MODULE_LINK, title: "Open in new tab", contexts: ["link"], targetUrlPatterns: pages },
    { id: PICK_SELECTION, title: "Choose links in selection…", contexts: ["selection"] },
  ];
  chrome.contextMenus
    .removeAll()
    .then(async () => {
      let ok = 0;
      for (const item of items) {
        await new Promise<void>((resolve) =>
          chrome.contextMenus.create(item, () => {
            const err = chrome.runtime.lastError;
            if (err) log.error(`menu entry "${item.id}" not created:`, err.message);
            else ok++;
            resolve();
          }),
        );
      }
      log.info(`context menu ready (${why}): ${ok}/${items.length} entries`);
    })
    .catch((e) => log.error("context menu setup failed:", e));
}

/**
 * Runs in the page (every frame): links of the current selection. Must be self-contained
 * (it is serialized and injected).
 */
function selectedLinksInPage(): { url: string; text: string }[] {
  const out: { url: string; text: string }[] = [];
  const sel = window.getSelection();
  if (!sel) return out;
  for (let i = 0; i < sel.rangeCount; i++) {
    const range = sel.getRangeAt(i);
    const node = range.commonAncestorContainer;
    const root = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
    if (!root) continue;
    const anchors = new Set<HTMLAnchorElement>();
    const around = root.closest("a[href]");
    if (around) anchors.add(around as HTMLAnchorElement);
    root.querySelectorAll("a[href]").forEach((a) => {
      if (range.intersectsNode(a)) anchors.add(a as HTMLAnchorElement);
    });
    anchors.forEach((a) => out.push({ url: a.href, text: (a.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 200) }));
  }
  return out;
}

/** Real links of the selection (activeTab), plus the URLs written in its text. */
async function linksOfSelection(info: chrome.contextMenus.OnClickData, tab?: chrome.tabs.Tab): Promise<LinkPick["links"]> {
  const links: LinkPick["links"] = [];
  if (tab?.id !== undefined) {
    try {
      const results = await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: selectedLinksInPage });
      for (const r of results) links.push(...((r.result as LinkPick["links"] | undefined) ?? []));
      log.debug(`${links.length} link element(s) in the selection`);
    } catch (e) {
      log.warn("could not read the page (internal page?), using the selected text only:", e);
    }
  }
  for (const url of linksInText(info.selectionText ?? "")) links.push({ url, text: "" });
  // http(s) only, first occurrence kept (its text)
  const seen = new Set<string>();
  return links.filter((l) => {
    if (!/^https?:\/\//i.test(l.url) || seen.has(l.url)) return false;
    seen.add(l.url);
    return true;
  });
}

async function readPicks(): Promise<Record<string, LinkPick>> {
  return ((await chrome.storage.session.get(PICKS_KEY))[PICKS_KEY] as Record<string, LinkPick> | undefined) ?? {};
}

function changePicks<T>(change: (picks: Record<string, LinkPick>) => T): Promise<T> {
  return pickQueue(async () => {
    const picks = await readPicks();
    const r = change(picks);
    await chrome.storage.session.set({ [PICKS_KEY]: picks });
    return r;
  });
}

/** Drops every open list (the window was closed by the user) */
export function dropPicks(): Promise<number> {
  return changePicks((picks) => {
    const n = Object.keys(picks).length;
    for (const k of Object.keys(picks)) delete picks[k];
    return n;
  });
}

/** The user's choice in the window */
export async function applyPick(id: string, urls: string[], action: PickAction): Promise<void> {
  const pick = await changePicks((picks) => {
    const p = picks[id];
    delete picks[id];
    return p;
  });
  if (!pick) throw new Error("this list is gone (already answered?)");
  log.info(`selection: ${action} ${urls.length} of ${pick.links.length} link(s)`);
  if (action === "cancel" || urls.length === 0) return;
  if (action === "send") {
    await sendManual(urls, { origin: "context-menu", sourcePage: pick.pageUrl, incognito: pick.incognito });
  } else {
    const n = await openLinks(urls, pick.windowId, pick.tabIndex);
    await notifyInfo("Tabs opened", `${n} of ${urls.length} link${urls.length > 1 ? "s" : ""} opened`);
  }
}

async function onClick(info: chrome.contextMenus.OnClickData, tab?: chrome.tabs.Tab): Promise<void> {
  switch (info.menuItemId) {
    case SEND_LINK:
      if (info.linkUrl) {
        await sendManual([info.linkUrl], { origin: "context-menu", sourcePage: info.pageUrl ?? null, incognito: tab?.incognito ?? false });
      }
      return;
    case OPEN_MODULE_LINK:
      if (info.linkUrl) await openLinks([info.linkUrl], tab?.windowId, tab?.index);
      return;
    case PICK_SELECTION: {
      const links = await linksOfSelection(info, tab);
      log.info(`${links.length} link(s) in the selection`);
      if (!links.length) {
        await notifyInfo("No link found", "The selection holds no http(s) link.");
        return;
      }
      const pick: LinkPick = {
        id: crypto.randomUUID(),
        links,
        pageUrl: info.pageUrl ?? null,
        incognito: tab?.incognito ?? false,
        windowId: tab?.windowId,
        tabIndex: tab?.index,
        at: Date.now(),
      };
      await changePicks((picks) => void (picks[pick.id] = pick));
      await showWindow(true);
      return;
    }
  }
}

export function initMenu(): void {
  chrome.contextMenus.onClicked.addListener((info, tab) => {
    log.debug(`clicked "${info.menuItemId}"`);
    onClick(info, tab).catch((e) => log.error(`menu "${info.menuItemId}" failed:`, e));
  });
}
