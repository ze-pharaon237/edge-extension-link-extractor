// Console logger with levels, the time and a per-context prefix:
//   14:03:27.512 [NgBlays:bg] …
// The level comes from the settings; until they are loaded it is "debug".
//
// Log copy (ADR-037): the worker and the extension pages also keep their last lines in
// chrome.storage.session, one key per page kind ("log:bg", "log:popup"…), shown in
// Options → Log. Content scripts can't use storage.session: their lines stay in the
// page's console.

export type LogLevel = "error" | "warn" | "info" | "debug";

const ORDER: Record<LogLevel, number> = { error: 0, warn: 1, info: 2, debug: 3 };

let current: LogLevel = "debug";

export function setLogLevel(level: LogLevel): void {
  current = level;
}

export interface Logger {
  error(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  info(...args: unknown[]): void;
  debug(...args: unknown[]): void;
}

export interface LogLine {
  t: number;
  level: LogLevel;
  ctx: string;
  msg: string;
}

export const LOG_KEY_PREFIX = "log:";
const KEEP_LINES = 500;
const FLUSH_MS = 1000;

let sinkKey: string | null = null;
let buffer: LogLine[] = [];
let flushTimer: ReturnType<typeof setTimeout> | undefined;
let flushing: Promise<void> = Promise.resolve();

/** Turns on the log copy for this page (call once, at the entry point): "bg", "popup"… */
export function keepLog(kind: string): void {
  sinkKey = LOG_KEY_PREFIX + kind;
}

function flush(): void {
  flushTimer = undefined;
  const key = sinkKey;
  const lines = buffer;
  buffer = [];
  if (!key || !lines.length) return;
  // One write at a time from this page: no lost lines between two flushes
  flushing = flushing
    .then(async () => {
      const old = ((await chrome.storage.session.get(key))[key] as LogLine[] | undefined) ?? [];
      await chrome.storage.session.set({ [key]: old.concat(lines).slice(-KEEP_LINES) });
    })
    .catch((e) => console.warn("[NgBlays:log] could not keep the log lines:", e));
}

function text(arg: unknown): string {
  if (typeof arg === "string") return arg;
  if (arg instanceof Error) return arg.message;
  try {
    return JSON.stringify(arg);
  } catch {
    return String(arg);
  }
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/** hh:mm:ss.SSS, local time */
export function clock(t: number): string {
  const d = new Date(t);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

export function createLogger(context: string): Logger {
  const prefix = `[NgBlays:${context}]`;
  const at =
    (level: LogLevel, write: (...args: unknown[]) => void) =>
    (...args: unknown[]) => {
      if (ORDER[level] > ORDER[current]) return;
      const t = Date.now();
      write(`${clock(t)} ${prefix}`, ...args);
      if (sinkKey) {
        buffer.push({ t, level, ctx: context, msg: args.map(text).join(" ") });
        flushTimer ??= setTimeout(flush, FLUSH_MS);
      }
    };
  return {
    error: at("error", console.error),
    warn: at("warn", console.warn),
    info: at("info", console.info),
    debug: at("debug", console.debug),
  };
}
