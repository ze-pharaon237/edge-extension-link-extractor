// Service worker entry point.
// MV3 stops the worker when idle: no state may live only in memory, and every
// listener must be registered synchronously, at the top level, on each start.
import { createLogger, setLogLevel, keepLog } from "../shared/log";
import type { MessageMap, MessageType, Reply, Request } from "../shared/messages";
import { loadSettings, onSettingsChanged, saveSettings } from "../shared/storage";
import { initAsk, resolveAsk } from "./ask";
import { updateBadge } from "./badge";
import { captureLink, initCapture, sendManual } from "./capture";
import { deleteEntries, findEntry, migrateHistory } from "./history";
import { cancelFix, initFix, resolveFix, startFix } from "./fix";
import { initNotifications } from "./notify";
import { checkDownloader, flush, refreshRetryAlarm, RETRY_ALARM } from "./delivery";
import { initTabs, notePage, openLinks, syncContentScripts } from "./tabs";
import { followDownloads, TRACK_ALARM } from "./tracker";
import { notifyInfo, sendAnywayFromFeed } from "./notify";
import { clearFeed, initWindow } from "./window";
import { applyPick, createMenus, dropPicks, initMenu } from "./menu";

keepLog("bg");

const log = createLogger("bg");

log.info(`service worker started (v${__VERSION__})`);

// Log level and retry interval follow the settings
loadSettings()
  .then((s) => setLogLevel(s.logLevel))
  .catch((e) => log.error("could not load the settings:", e));
onSettingsChanged((s) => {
  setLogLevel(s.logLevel);
  log.debug("settings changed");
  refreshRetryAlarm(s).catch((e) => log.error("could not update the retry alarm:", e));
  followDownloads("settings changed").catch((e) => log.error("download tracking failed:", e));
  syncContentScripts(s, "settings changed").catch((e) => log.error("content script registration failed:", e));
});

/** Writes back the migrated settings, so the stored copy is always complete and current. */
async function migrateStoredSettings(): Promise<void> {
  const s = await loadSettings();
  await saveSettings(s);
  log.info(`settings ready (v${s.version}, extension ${s.enabled ? "enabled" : "disabled"})`);
}

chrome.runtime.onInstalled.addListener((details) => {
  log.info(`onInstalled: ${details.reason}`, details.previousVersion ? `(from v${details.previousVersion})` : "");
  migrateStoredSettings()
    .then(() => migrateHistory())
    .then(() => flush("extension installed/updated"))
    .catch((e) => log.error("start-up tasks failed:", e));
});

chrome.runtime.onStartup.addListener(() => {
  log.info("onStartup: browser started");
  flush("browser started").catch((e) => log.error("flush failed:", e));
  followDownloads("browser started").catch((e) => log.error("download tracking failed:", e));
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === RETRY_ALARM) flush("retry alarm").catch((e) => log.error("flush failed:", e));
  if (alarm.name === TRACK_ALARM) followDownloads("alarm").catch((e) => log.error("download tracking failed:", e));
});

// --- downloads, module pages and notifications ----------------------------------------
initWindow(async () => {
  const n = await dropPicks();
  if (n) log.info(`window closed: ${n} link list(s) dropped`);
});
initMenu();
createMenus("worker started"); // cheap and idempotent: also repairs a missing menu
initTabs();
initCapture();
initNotifications({
  sendAnyway: async (link) => {
    await captureLink(link, true, false, true);
  },
  askChoice: resolveAsk,
  fixChoice: resolveFix,
});
initFix(async (link) => {
  await captureLink(link, false, false, true);
}).catch((e) => log.error("could not restore the dead link question:", e));
initAsk(async (link) => {
  await captureLink(link);
}).catch((e) => log.error("could not restore the pending questions:", e));

// --- messages from the pages -------------------------------------------------------
const handlers: { [T in MessageType]: (req: Request<T>, sender: chrome.runtime.MessageSender) => Promise<MessageMap[T][1]> } = {
  "downloader:check": () => checkDownloader(),
  "queue:flush": () => flush("asked from a page"),
  "module:page": async (req, sender) => {
    if (sender.tab?.id !== undefined) await notePage(sender.tab.id, req.module, req.page, false);
    return {};
  },
  "ask:resolve": async (req) => {
    await resolveAsk(req.downloadId, req.choice, "popup");
    return {};
  },
  "links:send": (req) => sendManual(req.urls),
  "links:open": async (req, sender) => {
    log.info(`opening ${req.urls.length} link(s) in tabs, one at a time`);
    openLinks(req.urls, req.windowId ?? sender.tab?.windowId)
      .then((n) => notifyInfo("Tabs opened", `${n} of ${req.urls.length} link${req.urls.length > 1 ? "s" : ""} opened`))
      .catch((e) => log.error("opening links failed:", e));
    return { queued: req.urls.length };
  },
  "history:delete": async (req) => {
    const deleted = await deleteEntries(req.ids);
    log.info(`history: ${deleted} entr${deleted === 1 ? "y" : "ies"} deleted`);
    await updateBadge();
    return { deleted };
  },
  "history:resend": async (req) => {
    const e = await findEntry(req.id);
    if (!e) throw new Error("entry not found (deleted?)");
    const { url, fileName, size, mime, module, sourcePage, incognito, origin } = e;
    log.info(`history: send again ${fileName ?? url}`);
    return captureLink({ url, fileName, size, mime, module, sourcePage, incognito, origin }, true, false, true);
  },
  "feed:sendAnyway": async (req) => {
    await sendAnywayFromFeed(req.id);
    return {};
  },
  "downloads:poll": async (req) => ({ followed: await followDownloads("page saw a change", req.ids) }),
  "fix:start": (req) => startFix(req.id),
  "fix:cancel": async () => {
    await cancelFix();
    return {};
  },
  "fix:answer": async (req) => {
    await resolveFix(req.id, req.choice, "page");
    return {};
  },
  "pick:apply": async (req) => {
    await applyPick(req.id, req.urls, req.action);
    return {};
  },
  "feed:clear": async () => {
    await clearFeed();
    return {};
  },
  "module:click": async (req, sender) => {
    log.info(`[${req.module}] clicked "${req.button}" in tab ${sender.tab?.id}`);
    if (sender.tab?.id !== undefined) await notePage(sender.tab.id, req.module, req.page, true);
    return {};
  },
};

chrome.runtime.onMessage.addListener((msg: Request, sender, sendResponse: (r: Reply<MessageType>) => void) => {
  const handler = handlers[msg?.type as MessageType] as ((req: Request, s: chrome.runtime.MessageSender) => Promise<unknown>) | undefined;
  if (!handler) {
    log.warn("unknown message:", msg);
    return false;
  }
  log.debug(`<- ${msg.type}`);
  handler(msg, sender)
    .then((data) => sendResponse({ ok: true, data } as Reply<MessageType>))
    .catch((e) => {
      log.error(`${msg.type} failed:`, e);
      sendResponse({ ok: false, error: e instanceof Error ? e.message : String(e) });
    });
  return true; // the response is sent asynchronously
});

updateBadge();

self.addEventListener("error", (e) => log.error("uncaught error:", (e as ErrorEvent).message));
self.addEventListener("unhandledrejection", (e) =>
  log.error("unhandled rejection:", (e as PromiseRejectionEvent).reason),
);
