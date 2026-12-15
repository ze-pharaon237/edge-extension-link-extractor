// Download interception (ADR-010).
//
// - onCreated: fires first; the file name is often still empty. Only logged, to compare.
// - onDeterminingFilename: fires next, with the real file name (Content-Disposition).
//   The decision is taken here. While a listener is registered, Edge waits for
//   suggest() for EVERY download: it must always be called, even on error.
import { nameFromUrl } from "../shared/format";
import { createLogger } from "../shared/log";
import type { SendResult } from "../shared/messages";
import type { Settings } from "../shared/settings";
import { loadSettings } from "../shared/storage";
import { getModuleSettings, MODULES } from "../modules";
import { countCapture, updateBadge } from "./badge";
import { flush } from "./delivery";
import { ask } from "./ask";
import { checkFilters } from "./filters";
import { addLink, isKnownUrl, type NewLink } from "./history";
import { offerFix } from "./fix";
import { notifyCancelled, notifyCaptured, notifyDuplicate, notifyInfo } from "./notify";
import { afterCapture, recentClick, toastInTab, type TabPage } from "./tabs";

const log = createLogger("capture");

/** onCreated times, by download id: only to log the delay between the two events */
const createdAt = new Map<number, number>();

interface Decision {
  action: "capture" | "ask" | "ignore" | "cancel";
  module: string;
  site: string;
  reason: string;
}

function downloadUrl(item: chrome.downloads.DownloadItem): string {
  return item.finalUrl || item.url;
}


/** File name only (item.filename can be a full path once determined) */
function baseName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

function describe(item: chrome.downloads.DownloadItem): string {
  return JSON.stringify({
    id: item.id,
    url: downloadUrl(item).slice(0, 120),
    filename: item.filename,
    mime: item.mime,
    totalBytes: item.totalBytes,
    fileSize: item.fileSize,
    state: item.state,
    incognito: item.incognito,
    referrer: item.referrer,
    byExtensionId: item.byExtensionId,
  });
}

/**
 * Evaluation order (PLAN §4.1): extension off -> InPrivate only -> http(s) -> sites ->
 * file patterns -> minimum size -> module (first that claims it, "default" last) -> module action.
 * `click`: the most recent module click (any module), if within the attribution window.
 */
function decide(
  item: chrome.downloads.DownloadItem,
  s: Settings,
  fileName: string | null,
  size: number | null,
  click: TabPage | null,
): Decision {
  const url = downloadUrl(item);
  const no = (module: string, reason: string, site = ""): Decision => ({ action: "ignore", module, site, reason });
  if (!s.enabled) return no("-", "extension disabled");
  if (item.byExtensionId === chrome.runtime.id) return no("-", "started by this extension");
  if (s.incognitoOnly && !item.incognito) return no("-", "not InPrivate (InPrivate only is on)");
  if (!/^https?:/i.test(url)) return no("-", `not http(s): ${url.split(":")[0]}`);

  const f = checkFilters(s, { pageUrl: item.referrer || null, downloadUrl: url, fileName, size });
  if (!f.pass) return no("-", f.reason, f.site);

  const referrer = item.referrer || null;
  const mod = MODULES.find((m) => m.isDownload({ url, referrer, clickedPage: click?.module === m.id ? click.page : null }));
  const id = mod?.id ?? "default";
  const ms = getModuleSettings(s, id);
  if (!ms.enabled) return no(id, "module disabled", f.site);
  return { action: ms.onDownload, module: id, site: f.site, reason: `module setting: ${ms.onDownload}` };
}

/**
 * Records a link and sends it. Shared by every way of capturing (downloads, menu, manual).
 * `force`: send even if the URL is already in the history ("Send anyway").
 * A new link may first be used for a dead download (fix.ts), unless `noFix`.
 */
export async function captureLink(link: NewLink, force = false, quiet = false, noFix = false): Promise<{ duplicate: boolean }> {
  // Feedback in the module page that clicked, and close it if asked (module setting)
  const tab = link.origin === "download" && link.module !== "default" ? await recentClick(link.module) : null;
  if (!noFix && !(!force && (await isKnownUrl(link.url))) && (await offerFix(link))) {
    if (tab) afterCapture(tab, "link captured (for a dead download)", "ok").catch((e) => log.error("after-capture tab action failed:", e));
    return { duplicate: false };
  }
  const { entry, duplicate } = await addLink(link, force);
  if (tab) {
    afterCapture(tab, duplicate ? "already captured, not sent again" : "link captured", duplicate ? "info" : "ok").catch((e) =>
      log.error("after-capture tab action failed:", e),
    );
  }
  if (duplicate) {
    log.info(`duplicate, not sent again: ${link.url} (already in history: ${entry.status})`);
    if (!quiet) await notifyDuplicate(link, entry);
    return { duplicate };
  }
  log.info(`captured${force ? " (sent anyway)" : ""}: ${link.fileName ?? link.url} [${link.module}, ${link.origin}]`);
  if (!quiet) await notifyCaptured(entry);
  await countCapture();
  await updateBadge();
  flush("new link").catch((e) => log.error("flush failed:", e));
  return { duplicate };
}

/** Where a manual send comes from, and what is known about it */
export interface ManualSource {
  origin: "manual" | "context-menu";
  sourcePage?: string | null;
  incognito?: boolean;
}

/**
 * Manual send (popup, context menu): no filters, but the history still dedups (ADR-008).
 * One link: the usual notifications (with "Send anyway" for a duplicate).
 * Several: one summary instead of one notification per link.
 */
export async function sendManual(lines: string[], src: ManualSource = { origin: "manual" }): Promise<SendResult> {
  const result: SendResult = { captured: 0, duplicates: 0, invalid: [] };
  const urls = new Set<string>();
  for (const raw of lines.map((l) => l.trim()).filter(Boolean)) {
    try {
      const u = new URL(raw);
      if (!/^https?:$/.test(u.protocol)) throw new Error("not http(s)");
      urls.add(u.href);
    } catch {
      result.invalid.push(raw);
    }
  }
  const single = urls.size === 1 && result.invalid.length === 0;
  for (const url of urls) {
    const mod = MODULES.find((m) => m.isDownload({ url, referrer: null, clickedPage: null }));
    const link: NewLink = {
      url,
      fileName: nameFromUrl(url),
      size: null,
      mime: null,
      module: mod?.id ?? "default",
      sourcePage: src.sourcePage ?? null,
      incognito: src.incognito ?? false,
      origin: src.origin,
    };
    // Several links: no dead link question (one fix at a time, one link at a time)
    const { duplicate } = await captureLink(link, false, !single, !single);
    if (duplicate) result.duplicates++;
    else result.captured++;
  }
  log.info(`${src.origin} send: ${result.captured} captured, ${result.duplicates} already in history, ${result.invalid.length} invalid`);
  if (single) return result;
  const parts = [
    result.captured ? `${result.captured} sent to the downloader` : null,
    result.duplicates ? `${result.duplicates} already in history (not sent again)` : null,
    result.invalid.length ? `${result.invalid.length} invalid` : null,
  ].filter(Boolean);
  await notifyInfo(result.captured ? "Links captured" : "Nothing sent", parts.join(" · ") || "No link");
  return result;
}

/** What happens to suggest(): called now, never (download cancelled), or later (question asked). */
type Outcome = "suggest" | "cancelled" | "held";

async function cancelInEdge(id: number): Promise<boolean> {
  try {
    await chrome.downloads.cancel(id);
  } catch (e) {
    log.warn(`could not cancel download #${id}, left to Edge:`, e);
    return false;
  }
  try {
    await chrome.downloads.erase({ id });
    log.debug(`download #${id} cancelled and erased in Edge`);
  } catch (e) {
    log.warn(`download #${id} cancelled but not erased from Edge's list:`, e);
  }
  return true;
}

async function handle(item: chrome.downloads.DownloadItem, suggest: () => void): Promise<Outcome> {
  const s = await loadSettings();
  const fileName = item.filename ? baseName(item.filename) : nameFromUrl(downloadUrl(item));
  const size = item.totalBytes > 0 ? item.totalBytes : item.fileSize > 0 ? item.fileSize : null;
  const click = await recentClick();
  const d = decide(item, s, fileName, size, click);
  log.info(
    `download #${item.id} "${fileName}" -> ${d.action} [${d.module}] (${d.reason})` +
      (click ? ` — last click: tab ${click.tabId} [${click.module}] ${Math.round((Date.now() - (click.clickedAt ?? 0)) / 1000)} s ago` : ""),
  );
  if (d.action === "ignore") return "suggest";

  const link: NewLink = {
    url: downloadUrl(item),
    fileName,
    size,
    mime: item.mime || null,
    module: d.module,
    // The page that clicked (canonical URL) says more than the referrer (often just the site)
    sourcePage: (click?.module === d.module ? click.page : null) ?? (item.referrer || null),
    incognito: item.incognito,
    origin: "download",
  };

  if (d.action === "ask") {
    await ask(item.id, link, d.site, suggest);
    return "held";
  }

  if (!(await cancelInEdge(item.id))) return "suggest";
  if (d.action === "cancel") {
    const tab = click?.module === d.module ? click : null;
    if (tab) toastInTab(tab.tabId, "download cancelled", "error");
    await notifyCancelled(fileName ?? link.url, `Module ${d.module} is set to Cancel.`);
    return "cancelled";
  }
  captureLink(link).catch((e) => log.error("capture failed:", e));
  return "cancelled";
}

export function initCapture(): void {
  chrome.downloads.onCreated.addListener((item) => {
    createdAt.set(item.id, Date.now());
    log.debug("onCreated", describe(item));
  });

  chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
    const t0 = createdAt.get(item.id);
    createdAt.delete(item.id);
    log.debug(
      `onDeterminingFilename (${t0 ? `${Date.now() - t0} ms after onCreated` : "no onCreated seen"})`,
      describe(item),
    );
    handle(item, suggest)
      .catch((e): Outcome => {
        log.error(`download #${item.id}: decision failed, left to Edge:`, e);
        return "suggest";
      })
      .then((outcome) => {
        // A cancelled download no longer waits; a held one is answered by the "ask" module
        if (outcome === "suggest") suggest();
      });
    return true; // suggest() is called asynchronously
  });

  log.debug("download listeners registered");
}
