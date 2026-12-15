// Settings: types, defaults and migration. Pure code (no chrome.* here).
//
// Stored as one object under the "settings" key of chrome.storage.local.
// migrateSettings() turns whatever is stored (nothing, an old version, an
// imported file…) into a complete, valid Settings object.
import type { ModuleSettings } from "../modules/types";
import { createLogger, type LogLevel } from "./log";

const log = createLogger("settings");

export const SETTINGS_VERSION = 2;

export const DEFAULT_DOWNLOADER_URL = "http://localhost:8787";
/** Default URL of the old downloader (before v2): moved to the new default by the migration */
const OLD_DOWNLOADER_URL = "http://localhost:7461";

export type Theme = "dark" | "light" | "system";

/** Kinds of events that can be shown (Windows notification and/or the extension's window) */
export const NOTIFY_EVENTS = ["ask", "captured", "sent", "waiting", "rejected", "duplicate", "finished", "action", "cancelled", "info"] as const;
export type NotifyEvent = (typeof NOTIFY_EVENTS)[number];

export interface Settings {
  version: number;
  // General
  enabled: boolean;
  theme: Theme;
  logLevel: LogLevel;
  incognitoOnly: boolean;
  /** Where each kind of event is shown (ADR-032) */
  notify: {
    /** Windows notifications (via Edge) */
    system: Record<NotifyEvent, boolean>;
    /** The extension's small window */
    window: Record<NotifyEvent, boolean>;
    /** The window closes itself this long after the last event (never while a question is open) */
    windowCloseSeconds: number;
    /** Put the window in front for every event (else only for questions) */
    windowFront: boolean;
    /** Live progress bar of a sent link in its window line */
    progress: boolean;
    /** The window stays open while a link it shows is in the downloader (not finished) */
    keepOpenWhileDownloading: boolean;
    /** "Last action" box in module pages (Datanodes) */
    pageBox: boolean;
  };
  /** Downloads smaller than this are not intercepted (when the size is known). 0 = no limit. */
  minSizeMB: number;
  /** "Ask" mode: how long the decision waits, and what happens then */
  ask: {
    timeoutSeconds: number;
    onTimeout: "ignore" | "capture" | "cancel";
  };
  // Downloader
  downloader: {
    url: string;
    /** Required by the downloader on /api/* (its Settings → API) */
    token: string;
    retrySeconds: number;
    /** Sent with each link; 0 = the downloader's own setting */
    connections: number;
    parts: number;
    /** Following the sent links: while the downloader works on them, and when stopped (paused, exists, error) */
    trackSeconds: number;
    trackStoppedSeconds: number;
  };
  // Filters (globs: * and ?)
  filters: {
    excludedFiles: string[];
    excludedSites: string[];
    includedSites: string[];
  };
  // History
  history: {
    maxEntries: number;
    keepIncognito: boolean;
  };
  /** Per-module settings, by module id. Filled from each module's defaults (steps 4-5). */
  modules: Record<string, ModuleSettings & Record<string, unknown>>;
}

export const DEFAULT_SETTINGS: Settings = {
  version: SETTINGS_VERSION,
  enabled: true,
  theme: "dark",
  logLevel: "info",
  incognitoOnly: false,
  notify: {
    system: { ask: false, captured: false, sent: false, waiting: false, rejected: false, duplicate: false, finished: false, action: false, cancelled: false, info: false },
    window: { ask: true, captured: true, sent: true, waiting: true, rejected: true, duplicate: true, finished: true, action: true, cancelled: true, info: true },
    windowCloseSeconds: 8,
    windowFront: true,
    progress: true,
    keepOpenWhileDownloading: false,
    pageBox: true,
  },
  minSizeMB: 0,
  ask: {
    timeoutSeconds: 60,
    onTimeout: "ignore",
  },
  downloader: {
    url: DEFAULT_DOWNLOADER_URL,
    token: "",
    retrySeconds: 30,
    connections: 0,
    parts: 0,
    trackSeconds: 30,
    trackStoppedSeconds: 300,
  },
  filters: {
    excludedFiles: [],
    excludedSites: [],
    includedSites: [],
  },
  history: {
    maxEntries: 500,
    keepIncognito: true,
  },
  modules: {},
};

// Limits shared by the options page (inputs) and the migration (clamping)
export const LIMITS = {
  retrySeconds: { min: 30, max: 3600 }, // chrome.alarms: 30 s minimum
  connections: { min: 0, max: 32 }, // downloader API limits
  parts: { min: 0, max: 256 },
  trackSeconds: { min: 30, max: 3600 },
  trackStoppedSeconds: { min: 30, max: 86400 },
  maxEntries: { min: 10, max: 10000 },
  minSizeMB: { min: 0, max: 100000 },
  askTimeoutSeconds: { min: 10, max: 600 },
  windowCloseSeconds: { min: 2, max: 300 },
};

export const THEMES: Theme[] = ["dark", "light", "system"];
export const LOG_LEVELS: LogLevel[] = ["error", "warn", "info", "debug"];

// Version steps: MIGRATIONS[n] turns a version-n object into version n+1.
// Add one here each time SETTINGS_VERSION goes up.
const MIGRATIONS: Record<number, (s: Record<string, unknown>) => void> = {
  // v2: new downloader API (port 8787). A custom URL is kept.
  1: (s) => {
    const d = s.downloader;
    if (isObject(d) && d.url === OLD_DOWNLOADER_URL) {
      d.url = DEFAULT_DOWNLOADER_URL;
      log.info(`downloader URL: ${OLD_DOWNLOADER_URL} -> ${DEFAULT_DOWNLOADER_URL} (new downloader)`);
    }
  },
};

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Keeps the stored values whose type matches the default, and the default
 * everywhere else. Unknown keys are dropped. `path` is only used for the logs.
 */
function mergeDefaults<T>(defaults: T, stored: unknown, path: string): T {
  if (!isObject(defaults)) {
    if (Array.isArray(defaults)) {
      if (Array.isArray(stored) && stored.every((x) => typeof x === "string")) return stored as T;
    } else if (typeof stored === typeof defaults) {
      return stored as T;
    }
    if (stored !== undefined) log.warn(`${path}: invalid value ${JSON.stringify(stored)}, reset to default`);
    return defaults;
  }
  const src = isObject(stored) ? stored : {};
  const out: Record<string, unknown> = {};
  for (const [key, def] of Object.entries(defaults)) {
    out[key] = mergeDefaults(def, src[key], path ? `${path}.${key}` : key);
  }
  return out as T;
}

function clamp(n: number, { min, max }: { min: number; max: number }): number {
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : min;
}

function oneOf<T>(value: T, allowed: T[], fallback: T, path: string): T {
  if (allowed.includes(value)) return value;
  log.warn(`${path}: unknown value ${JSON.stringify(value)}, reset to ${JSON.stringify(fallback)}`);
  return fallback;
}

export function migrateSettings(raw: unknown): Settings {
  if (raw === undefined) {
    log.info("no stored settings: using defaults");
    return structuredClone(DEFAULT_SETTINGS);
  }
  const src: Record<string, unknown> = isObject(raw) ? structuredClone(raw) : {};
  let version = typeof src.version === "number" ? src.version : 1;
  if (version > SETTINGS_VERSION) {
    log.warn(`settings v${version} are newer than this extension (v${SETTINGS_VERSION}): unknown fields are dropped`);
  }
  while (version < SETTINGS_VERSION) {
    log.info(`migrating settings v${version} -> v${version + 1}`);
    MIGRATIONS[version]?.(src);
    version++;
  }

  const modules = src.modules; // dynamic keys: merged with each module's defaults later
  const s = mergeDefaults(DEFAULT_SETTINGS, src, "");
  s.version = SETTINGS_VERSION;
  s.modules = isObject(modules) ? (structuredClone(modules) as Settings["modules"]) : {};
  s.theme = oneOf(s.theme, THEMES, DEFAULT_SETTINGS.theme, "theme");
  s.logLevel = oneOf(s.logLevel, LOG_LEVELS, DEFAULT_SETTINGS.logLevel, "logLevel");
  s.minSizeMB = clamp(s.minSizeMB, LIMITS.minSizeMB);
  s.ask.timeoutSeconds = clamp(s.ask.timeoutSeconds, LIMITS.askTimeoutSeconds);
  s.ask.onTimeout = oneOf(s.ask.onTimeout, ["ignore", "capture", "cancel"], "ignore", "ask.onTimeout");
  s.notify.windowCloseSeconds = clamp(s.notify.windowCloseSeconds, LIMITS.windowCloseSeconds);
  s.downloader.retrySeconds = clamp(s.downloader.retrySeconds, LIMITS.retrySeconds);
  s.downloader.connections = clamp(Math.round(s.downloader.connections), LIMITS.connections);
  s.downloader.parts = clamp(Math.round(s.downloader.parts), LIMITS.parts);
  s.downloader.trackSeconds = clamp(s.downloader.trackSeconds, LIMITS.trackSeconds);
  s.downloader.trackStoppedSeconds = clamp(s.downloader.trackStoppedSeconds, LIMITS.trackStoppedSeconds);
  s.history.maxEntries = clamp(s.history.maxEntries, LIMITS.maxEntries);
  return s;
}

/** Downloader URL check: http(s), no path needed. Returns an error message or null. */
export function checkDownloaderUrl(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "Must start with http:// or https://";
    return null;
  } catch {
    return "Not a valid URL";
  }
}
