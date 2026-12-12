// Module pages and their tabs (PLAN §4.4, ADR-012).
//
// - Content scripts are registered only for enabled modules, and re-synced when
//   settings or permissions change. They need the site access (optional permission).
// - Each module page reports itself and its clicks: kept per tab in storage.session,
//   so a download can be matched to the tab that clicked (and its canonical page).
// - Only the tab that clicked can be closed, after its capture (closeTabAfterCapture).
//   Other tabs are never closed (ad-tab closing removed: ADR-035).
import { createLogger } from "../shared/log";
import type { Settings } from "../shared/settings";
import { createQueue, loadSettings } from "../shared/storage";
import { getModuleSettings, SITE_MODULES } from "../modules";
import type { ToastMessage } from "../content/core";

const log = createLogger("tabs");

const TAB_PAGES_KEY = "tabPages";
/** A download this soon after a module click is attributed to that click */
export const CLICK_WINDOW_MS = 60_000;
const CLOSE_TAB_AFTER_CAPTURE_MS = 2500;

export interface TabPage {
  tabId: number;
  module: string;
  /** Canonical page (og:url for datanodes) */
  page: string;
  seenAt: number;
  clickedAt: number | null;
}

type TabPages = Record<string, TabPage>;

const tabQueue = createQueue();

async function readTabPages(): Promise<TabPages> {
  return ((await chrome.storage.session.get(TAB_PAGES_KEY))[TAB_PAGES_KEY] as TabPages | undefined) ?? {};
}

function changeTabPages(change: (pages: TabPages) => void): Promise<void> {
  return tabQueue(async () => {
    const pages = await readTabPages();
    change(pages);
    await chrome.storage.session.set({ [TAB_PAGES_KEY]: pages });
  });
}

export function notePage(tabId: number, module: string, page: string, clicked: boolean): Promise<void> {
  log.debug(`tab ${tabId}: ${clicked ? "click" : "page"} [${module}] ${page}`);
  return changeTabPages((pages) => {
    const prev = pages[tabId];
    pages[tabId] = {
      tabId,
      module,
      page,
      seenAt: Date.now(),
      clickedAt: clicked ? Date.now() : prev && prev.page === page ? prev.clickedAt : null,
    };
  });
}

/**
 * Tab whose last click (for this module) is the most recent, within CLICK_WINDOW_MS.
 * With two module tabs clicking at the same time, the latest click wins (known limit).
 */
export async function recentClick(module?: string): Promise<TabPage | null> {
  const pages = Object.values(await readTabPages());
  const now = Date.now();
  let best: TabPage | null = null;
  for (const p of pages) {
    if (module && p.module !== module) continue;
    if (!p.clickedAt || now - p.clickedAt > CLICK_WINDOW_MS) continue;
    if (!best || p.clickedAt > (best.clickedAt ?? 0)) best = p;
  }
  return best;
}

/** Shows a toast in the module page of a tab (silently skipped if the page is gone). */
export function toastInTab(tabId: number, text: string, kind: ToastMessage["kind"] = "info"): void {
  const msg: ToastMessage = { type: "toast", text, kind };
  chrome.tabs.sendMessage(tabId, msg).catch(() => log.debug(`tab ${tabId}: no page to show "${text}"`));
}

/** After a capture from a module tab: toast there, then close it if the module says so. */
export async function afterCapture(tab: TabPage, text: string, kind: ToastMessage["kind"]): Promise<void> {
  toastInTab(tab.tabId, text, kind);
  const s = getModuleSettings(await loadSettings(), tab.module);
  if (!s.closeTabAfterCapture) return;
  setTimeout(() => {
    chrome.tabs
      .remove(tab.tabId)
      .then(() => log.info(`tab ${tab.tabId} closed after capture [${tab.module}]`))
      .catch((e) => log.debug(`tab ${tab.tabId} already closed:`, e));
  }, CLOSE_TAB_AFTER_CAPTURE_MS);
}

// --- opening links in tabs --------------------------------------------------------------------
/**
 * Max wait for a tab to load before opening the next one. Sites like datanodes keep the
 * file in a cookie (file_code) and redirect to /download: tabs opened together would all
 * show the last file. Once loaded, the page holds the file id in its form.
 */
const TAB_LOAD_TIMEOUT_MS = 20_000;
const openQueue = createQueue();

function waitForLoad(tabId: number): Promise<"complete" | "timeout" | "closed"> {
  return new Promise((resolve) => {
    const done = (r: "complete" | "timeout" | "closed") => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      resolve(r);
    };
    const onUpdated = (id: number, info: chrome.tabs.OnUpdatedInfo) => {
      if (id === tabId && info.status === "complete") done("complete");
    };
    const onRemoved = (id: number) => {
      if (id === tabId) done("closed");
    };
    const timer = setTimeout(() => done("timeout"), TAB_LOAD_TIMEOUT_MS);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
  });
}

/**
 * Opens the links in background tabs, one after the other (each waits for the previous load).
 * `afterIndex`: put them right after this tab position (context menu), else at the end.
 */
export function openLinks(urls: string[], windowId?: number, afterIndex?: number): Promise<number> {
  return openQueue(async () => {
    let opened = 0;
    for (const [i, url] of urls.entries()) {
      try {
        const index = afterIndex === undefined ? undefined : afterIndex + 1 + i;
        const tab = await chrome.tabs.create({ url, active: false, windowId, index });
        opened++;
        const r = tab.id === undefined ? "closed" : await waitForLoad(tab.id);
        log.info(`tab ${i + 1}/${urls.length} ${r === "complete" ? "loaded" : r}: ${url}`);
      } catch (e) {
        log.error(`could not open ${url}:`, e);
      }
    }
    return opened;
  });
}

// --- content script registration ------------------------------------------------------------
const syncQueue = createQueue();
const REG_PREFIX = "module-";

/** (Re)registers the content scripts of the enabled modules. */
export function syncContentScripts(s: Settings, why: string): Promise<void> {
  return syncQueue(async () => {
    const registered = (await chrome.scripting.getRegisteredContentScripts()).filter((r) => r.id.startsWith(REG_PREFIX));
    if (registered.length) await chrome.scripting.unregisterContentScripts({ ids: registered.map((r) => r.id) });

    const wanted = SITE_MODULES.filter((m) => m.contentScript && s.enabled && getModuleSettings(s, m.id).enabled);
    if (wanted.length) {
      await chrome.scripting.registerContentScripts(
        wanted.map((m) => ({
          id: REG_PREFIX + m.id,
          matches: m.pageMatches,
          js: [m.contentScript as string],
          runAt: "document_idle" as const,
          allFrames: false, // never inside the Cloudflare frame
          persistAcrossSessions: false,
        })),
      );
    }
    const missing: string[] = [];
    for (const m of wanted) {
      if (!(await chrome.permissions.contains({ origins: m.pageMatches }))) missing.push(m.name);
    }
    log.info(
      `content scripts (${why}): ${wanted.map((m) => m.id).join(", ") || "none"}` +
        (missing.length ? ` — no site access for ${missing.join(", ")} (Options → Modules → Grant)` : ""),
    );
  });
}

export function initTabs(): void {
  chrome.tabs.onRemoved.addListener((tabId) => {
    changeTabPages((pages) => void delete pages[tabId]).catch((e) => log.error("tab cleanup failed:", e));
  });
  const resync = (why: string) => () =>
    loadSettings()
      .then((s) => syncContentScripts(s, why))
      .catch((e) => log.error("content script registration failed:", e));
  chrome.permissions.onAdded.addListener(resync("site access granted"));
  chrome.permissions.onRemoved.addListener(resync("site access removed"));
  resync("start")();
}

