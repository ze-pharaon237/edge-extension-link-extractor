// Typed access to chrome.storage. Every read-modify-write goes through a queue
// so two concurrent updates from the same context can't overwrite each other (ADR-009).
import { createLogger } from "./log";
import { migrateSettings, type Settings } from "./settings";

const log = createLogger("storage");

const SETTINGS_KEY = "settings";

/**
 * Returns a function that runs each task after the previous ones (of this queue) have finished.
 * Use one queue per stored key: a task must never wait on its own queue.
 */
export function createQueue(): <T>(fn: () => Promise<T>) => Promise<T> {
  let chain: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>) => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => {}); // a failure must not block the next tasks
    return run;
  };
}

const serial = createQueue();

export async function loadSettings(): Promise<Settings> {
  const data = await chrome.storage.local.get(SETTINGS_KEY);
  return migrateSettings(data[SETTINGS_KEY]);
}

export function saveSettings(settings: Settings): Promise<void> {
  return serial(async () => {
    await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
    log.debug("settings saved");
  });
}

/** Loads the latest settings, lets `change` modify them, then saves them. */
export function updateSettings(change: (s: Settings) => void): Promise<Settings> {
  return serial(async () => {
    const s = await loadSettings();
    change(s);
    await chrome.storage.local.set({ [SETTINGS_KEY]: s });
    log.debug("settings updated");
    return s;
  });
}

/** Calls `cb` each time the settings change (in any context). Returns an unsubscribe function. */
export function onSettingsChanged(cb: (s: Settings) => void): () => void {
  const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area === "local" && SETTINGS_KEY in changes) cb(migrateSettings(changes[SETTINGS_KEY].newValue));
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

/** Calls `cb` now with the current settings, then on every change. */
export async function watchSettings(cb: (s: Settings) => void): Promise<() => void> {
  const stop = onSettingsChanged(cb);
  cb(await loadSettings());
  return stop;
}
