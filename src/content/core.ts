// Shared helpers for module content scripts (bundled into each one).
// Runs in the site's page, never inside the Cloudflare frame (allFrames: false).
import { createLogger, setLogLevel, type Logger } from "../shared/log";
import { send } from "../shared/messages";
import type { Settings } from "../shared/settings";
import { watchSettings } from "../shared/storage";
import { getModuleSettings } from "../modules";
import type { ModuleSettings } from "../modules/types";

/** Message from the service worker to a module page */
export interface ToastMessage {
  type: "toast";
  text: string;
  kind?: "info" | "ok" | "error";
}

// --- in-page status box, isolated from the site's CSS (Shadow DOM, ADR-012) ----------------
// Top left: "Last action: … · 12 s ago". It never hides by itself, only updates; the ×
// hides it until the next action. A quick log to see if the page is stuck.
let box: { root: HTMLDivElement; action: HTMLSpanElement; age: HTMLSpanElement } | null = null;
let lastAt = 0;
let hidden = false;
/** Settings: notify.pageBox */
let boxEnabled = true;

function setBoxEnabled(on: boolean): void {
  boxEnabled = on;
  if (box) box.root.classList.toggle("hidden", !on || hidden);
}

const BOX_CSS = `
  :host { all: initial; }
  .b { position: fixed; left: 10px; top: 10px; z-index: 2147483647; max-width: 380px;
       display: flex; align-items: baseline; gap: 8px;
       padding: 6px 8px 6px 10px; border-radius: 6px; border-left: 3px solid #7a8aa3;
       background: rgba(28,29,32,.94); color: #e6e6e6; font: 12.5px/1.4 system-ui, sans-serif;
       box-shadow: 0 2px 10px rgba(0,0,0,.35); }
  .b.ok { border-left-color: #5fa36b; }
  .b.error { border-left-color: #c0625b; }
  .b.hidden { display: none; }
  .t { min-width: 0; overflow-wrap: anywhere; }
  .age { color: #9a9ca2; white-space: nowrap; }
  b { color: #fff; font-weight: 600; }
  button { all: unset; cursor: pointer; color: #9a9ca2; padding: 0 2px; font-size: 14px; line-height: 1; }
  button:hover { color: #fff; }
`;

/** "8 s", "3 min 05 s", "1 h 02 min" */
function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${String(s % 60).padStart(2, "0")} s`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
}

function createBox(): NonNullable<typeof box> {
  const host = document.createElement("div");
  const shadow = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = BOX_CSS;
  const root = document.createElement("div");
  root.className = "b";
  const text = document.createElement("span");
  text.className = "t";
  const label = document.createElement("b");
  label.textContent = "Last action: ";
  const action = document.createElement("span");
  const age = document.createElement("span");
  age.className = "age";
  text.append(label, action, " ", age);
  const close = document.createElement("button");
  close.textContent = "×";
  close.title = "Hide until the next action";
  close.addEventListener("click", () => {
    hidden = true;
    root.classList.add("hidden");
  });
  root.append(text, close);
  shadow.append(style, root);
  document.documentElement.appendChild(host);
  setInterval(() => {
    if (!hidden) age.textContent = `· ${elapsed(Date.now() - lastAt)} ago`;
  }, 1000);
  return { root, action, age };
}

/** Shows an action in the status box (and shows the box again if it was hidden). */
export function toast(text: string, kind: ToastMessage["kind"] = "info"): void {
  if (!boxEnabled) return;
  box ??= createBox();
  lastAt = Date.now();
  hidden = false;
  box.root.className = `b ${kind}`;
  box.action.textContent = text;
  box.age.textContent = "· 0 s ago";
}

// --- helpers -----------------------------------------------------------------------------
export function textOf(el: Element): string {
  const h = el as HTMLElement & { value?: string };
  return (h.innerText || h.textContent || h.value || "").replace(/\s+/g, " ").trim();
}

export function isVisible(el: Element): boolean {
  const r = el.getBoundingClientRect();
  const s = getComputedStyle(el);
  return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
}

export interface ClickRule<S> {
  name: string;
  match: RegExp;
  /** Rule switched on by the module settings */
  on(settings: S): boolean;
}

export interface ModulePageOptions<S extends ModuleSettings> {
  module: string;
  /** Canonical URL of the page (the address bar may not identify the file) */
  pageUrl(): string;
  /** Elements that may be clicked */
  selector: string;
  /** In priority order */
  rules: ClickRule<S>[];
  isUsable(el: Element): boolean;
  /** Milliseconds a button must stay usable before the click */
  clickDelayMs(settings: S): number;
  /** The same element is clicked again at most this often (ms) */
  reclickMs(settings: S): number;
  /** How often the page is checked (ms) */
  intervalMs?: number;
}

/**
 * Starts a module page: reports it to the service worker, follows the settings,
 * clicks the buttons (if auto click is on) and shows the toasts sent by the worker.
 */
export function startModulePage<S extends ModuleSettings>(o: ModulePageOptions<S>): void {
  const log: Logger = createLogger(o.module);
  const intervalMs = o.intervalMs ?? 100;
  let settings: S | null = null;
  let alive = true;

  // After an extension reload, this old copy of the script can't talk to the worker any more
  const delivered = (p: Promise<unknown>, what: string) =>
    p.catch((e) => {
      if (String(e).includes("context invalidated")) {
        alive = false;
        log.warn("extension reloaded: reload this page to use it again");
      } else log.warn(`${what} not reported:`, e);
    });

  watchSettings((s: Settings) => {
    setLogLevel(s.logLevel);
    setBoxEnabled(s.notify.pageBox);
    const was = settings;
    settings = getModuleSettings<S>(s, o.module);
    if (!was || was.autoClick !== settings.autoClick || was.enabled !== settings.enabled)
      log.info(`auto click ${settings.enabled && settings.autoClick && s.enabled ? "on" : "off"}`);
    if (!s.enabled) settings = { ...settings, enabled: false };
  }).catch((e) => log.error("could not read the settings:", e));

  chrome.runtime.onMessage.addListener((msg: ToastMessage) => {
    if (msg?.type === "toast") toast(msg.text, msg.kind);
  });

  log.info(`page ${o.pageUrl()}`);
  toast("page opened");
  delivered(send("module:page", { module: o.module, page: o.pageUrl() }), "page");

  const firstUsable = new WeakMap<Element, number>();
  const lastClick = new WeakMap<Element, number>();

  const timer = setInterval(() => {
    if (!alive) return clearInterval(timer);
    const s = settings;
    if (!s || !s.enabled || !s.autoClick) return;
    const delayMs = o.clickDelayMs(s);
    const reclickMs = o.reclickMs(s);
    const els = document.querySelectorAll(o.selector);
    const now = Date.now();
    for (const rule of o.rules) {
      if (!rule.on(s)) continue;
      for (const el of els) {
        if (!rule.match.test(textOf(el))) continue;
        if (!o.isUsable(el)) {
          firstUsable.delete(el);
          continue;
        }
        const since = firstUsable.get(el) ?? (firstUsable.set(el, now), now);
        if (now - since < delayMs) return; // wait for the delay on the best button
        const prev = lastClick.get(el);
        if (prev && now - prev < reclickMs) return;
        lastClick.set(el, now);
        (el as HTMLElement).click();
        log.info(`clicked "${rule.name}"${prev ? " (again)" : ""}`);
        toast(`clicked “${rule.name}”${prev ? " (again)" : ""}`);
        delivered(send("module:click", { module: o.module, page: o.pageUrl(), button: rule.name }), "click");
        return;
      }
    }
  }, intervalMs);
}
