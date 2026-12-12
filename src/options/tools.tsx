// Sections "Log", "Import / export" and "Permissions" (PLAN §4.8, §4.12, §4.13; ADR-037).
import { useEffect, useMemo, useState } from "preact/hooks";
import { clock, createLogger, LOG_KEY_PREFIX, type LogLevel, type LogLine } from "../shared/log";
import { DEFAULT_SETTINGS, migrateSettings } from "../shared/settings";
import { saveSettings } from "../shared/storage";
import { MODULES } from "../modules";
import { Field } from "../ui/components";
import { download, pickFile } from "./files";
import type { SectionProps } from "./sections";

const log = createLogger("options");

// --- Log -----------------------------------------------------------------------------------
const LEVELS: LogLevel[] = ["error", "warn", "info", "debug"];

async function readLog(): Promise<LogLine[]> {
  const all = await chrome.storage.session.get(null);
  return Object.entries(all)
    .filter(([k]) => k.startsWith(LOG_KEY_PREFIX))
    .flatMap(([k, v]) => (v as LogLine[]).map((l) => ({ ...l, ctx: `${k.slice(LOG_KEY_PREFIX.length)}:${l.ctx}` })))
    .sort((a, b) => a.t - b.t);
}

function format(l: LogLine): string {
  return `${clock(l.t)} ${l.level.toUpperCase().padEnd(5)} [${l.ctx}] ${l.msg}`;
}

export function LogSection({ s }: SectionProps) {
  const [lines, setLines] = useState<LogLine[] | null>(null);
  const [level, setLevel] = useState<LogLevel>("debug");
  const [query, setQuery] = useState("");
  const [paused, setPaused] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    if (paused) return;
    const load = () => readLog().then(setLines);
    load();
    const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === "session" && Object.keys(changes).some((k) => k.startsWith(LOG_KEY_PREFIX))) load();
    };
    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }, [paused]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const max = LEVELS.indexOf(level);
    return (lines ?? []).filter((l) => LEVELS.indexOf(l.level) <= max && (!q || format(l).toLowerCase().includes(q)));
  }, [lines, level, query]);

  const text = () => shown.map(format).join("\n") + "\n";
  const clear = async () => {
    const keys = Object.keys(await chrome.storage.session.get(null)).filter((k) => k.startsWith(LOG_KEY_PREFIX));
    await chrome.storage.session.remove(keys);
    setLines([]);
  };

  return (
    <>
      <p class="dim">
        The last 500 lines of the service worker and of each extension page (popup, options, window), kept until Edge
        closes. Lines below the log level (General: <code>{s.logLevel}</code>) are not recorded. Module pages (Datanodes)
        log in the page's own console (F12).
      </p>
      <div class="row wrap filters-bar">
        <input type="search" placeholder="Filter…" value={query} onInput={(e) => setQuery(e.currentTarget.value)} />
        <select
          value={level}
          title="Shows this level and the more serious ones"
          onChange={(e) => setLevel(e.currentTarget.value as LogLevel)}
        >
          {[...LEVELS].reverse().map((l) => (
            <option value={l}>{l}</option>
          ))}
        </select>
        <button onClick={() => setPaused(!paused)}>{paused ? "Resume" : "Pause"}</button>
        <button
          onClick={() =>
            navigator.clipboard.writeText(text()).then(
              () => setNote(`${shown.length} lines copied`),
              (e) => log.error("copy failed:", e),
            )
          }
        >
          Copy
        </button>
        <button onClick={() => download(`ngblays-log-${Date.now()}.txt`, text(), "text/plain")}>Save .txt</button>
        <button onClick={clear}>Clear</button>
        {note ? <span class="ok">{note}</span> : null}
      </div>
      <pre class="logview">
        {lines === null
          ? "Loading…"
          : shown.length
            ? shown
                .slice()
                .reverse()
                .map((l) => <div class={`lv-${l.level}`}>{format(l)}</div>)
            : "No line."}
      </pre>
    </>
  );
}

// --- Import / export ----------------------------------------------------------------------------
export function BackupSection({ s }: SectionProps) {
  const [msg, setMsg] = useState<{ text: string; cls: string } | null>(null);

  const exportSettings = () => {
    const name = `ngblays-settings-v${__VERSION__}.json`;
    download(name, JSON.stringify(s, null, 2), "application/json");
    log.info(`settings exported to ${name}`);
    setMsg({ text: `Saved as ${name}`, cls: "ok" });
  };

  const importSettings = async () => {
    const text = await pickFile(".json,application/json");
    if (text === null) return;
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (e) {
      setMsg({ text: `Not a JSON file: ${e instanceof Error ? e.message : e}`, cls: "error" });
      return;
    }
    if (typeof raw !== "object" || raw === null || !("downloader" in raw)) {
      setMsg({ text: "This file doesn't look like NgBlays settings.", cls: "error" });
      return;
    }
    if (!confirm("Replace all the current settings with this file?")) return;
    // Same checks as at start-up: wrong or unknown values fall back to the defaults (see the log)
    await saveSettings(migrateSettings(raw));
    log.info("settings imported");
    setMsg({ text: "Settings imported. Invalid values, if any, were reset (see Log).", cls: "ok" });
  };

  const reset = async () => {
    if (!confirm("Reset every setting to its default value? The history is kept.")) return;
    await saveSettings(structuredClone(DEFAULT_SETTINGS));
    log.info("settings reset to defaults");
    setMsg({ text: "Settings reset to defaults.", cls: "ok" });
  };

  return (
    <>
      <Field label="Export" help="Every setting, in a JSON file (the downloader token included).">
        <button onClick={exportSettings}>Export settings</button>
      </Field>
      <Field label="Import" help="Replaces the current settings. Values that are invalid or unknown fall back to their default.">
        <button onClick={importSettings}>Import settings…</button>
      </Field>
      <Field label="Reset" help="Back to the default settings. The history is not touched.">
        <button onClick={reset}>Reset to defaults</button>
      </Field>
      {msg ? <p class={msg.cls}>{msg.text}</p> : null}
      <p class="dim">The history is exported from the History section.</p>
    </>
  );
}

// --- Permissions -----------------------------------------------------------------------------------
const REQUIRED: { name: string; why: string }[] = [
  { name: "downloads", why: "See, pause, cancel and erase downloads." },
  { name: "storage", why: "Settings, history and the queue." },
  { name: "alarms", why: "Send the waiting links again." },
  { name: "contextMenus", why: "Right-click entries." },
  { name: "notifications", why: "System notifications (if turned on)." },
  { name: "tabs", why: "Know the page of each tab; open and close tabs." },
  { name: "scripting", why: "Run the module scripts in their sites." },
  { name: "activeTab", why: "Read the links of a selection, only after you use the menu." },
];

/** Which feature uses a granted site access */
function usedBy(origin: string): string {
  const mods = MODULES.filter((m) => m.pageMatches.includes(origin)).map((m) => m.name);
  if (mods.length) return `module ${mods.join(", ")}`;
  if (/localhost|127\.0\.0\.1/.test(origin)) return "downloader";
  return "";
}

export function PermissionsSection() {
  const [origins, setOrigins] = useState<string[] | null>(null);
  const [incognito, setIncognito] = useState<boolean | null>(null);

  useEffect(() => {
    const load = () => chrome.permissions.getAll().then((p) => setOrigins(p.origins ?? []));
    load();
    chrome.extension.isAllowedIncognitoAccess().then(setIncognito);
    chrome.permissions.onAdded.addListener(load);
    chrome.permissions.onRemoved.addListener(load);
    return () => {
      chrome.permissions.onAdded.removeListener(load);
      chrome.permissions.onRemoved.removeListener(load);
    };
  }, []);

  const revoke = async (origin: string) => {
    if (!confirm(`Remove the access to ${origin}?`)) return;
    const ok = await chrome.permissions.remove({ origins: [origin] });
    log.info(`access to ${origin}: ${ok ? "removed" : "not removed"}`);
  };

  const details = () => chrome.tabs.create({ url: `edge://extensions/?id=${chrome.runtime.id}` });

  return (
    <>
      <h3>Site access (optional)</h3>
      <p class="dim">Granted from the Downloader and Modules sections. Removing one turns off what uses it.</p>
      {origins === null ? (
        <p class="dim">Loading…</p>
      ) : origins.length ? (
        <table class="matrix">
          <tbody>
            {origins.map((o) => (
              <tr key={o}>
                <td>
                  <code>{o}</code> <span class="dim small">{usedBy(o)}</span>
                </td>
                <td>
                  <button onClick={() => revoke(o)}>Remove</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p class="dim">None granted.</p>
      )}

      <h3>InPrivate</h3>
      <p>
        {incognito === null ? "…" : incognito ? <span class="ok">Allowed in InPrivate</span> : <span class="error">Not allowed in InPrivate</span>}{" "}
        <button onClick={details}>Extension details</button>
      </p>

      <h3>Always granted</h3>
      <table class="matrix">
        <tbody>
          {REQUIRED.map((p) => (
            <tr key={p.name}>
              <td>
                <code>{p.name}</code>
              </td>
              <td class="left">{p.why}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
