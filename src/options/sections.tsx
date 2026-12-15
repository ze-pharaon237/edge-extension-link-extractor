// Sections of the options page. Each one gets the current settings and the update function.
import { Field, NumberInput, Select, TextInput, Toggle } from "../ui/components";
import { checkDownloaderUrl, DEFAULT_DOWNLOADER_URL, LIMITS, LOG_LEVELS, type Settings, type Theme } from "../shared/settings";
import { createLogger, type LogLevel } from "../shared/log";
import { watchHistory } from "../shared/history";
import { ago } from "../shared/format";
import { DOWNLOADER_STATE_KEY, send, type DownloaderState } from "../shared/messages";
import { useEffect, useState } from "preact/hooks";

const log = createLogger("options");

export interface SectionProps {
  s: Settings;
  update: (change: (s: Settings) => void) => Promise<void>;
}

export function GeneralSection({ s, update }: SectionProps) {
  return (
    <>
      <Field label="Extension" help="When off, nothing is intercepted and nothing is clicked. Manual sending still works.">
        <Toggle checked={s.enabled} label="Enabled" onChange={(v) => update((x) => void (x.enabled = v))} />
      </Field>
      <Field label="Theme">
        <Select<Theme>
          value={s.theme}
          options={[
            { value: "dark", label: "Dark" },
            { value: "light", label: "Light" },
            { value: "system", label: "System" },
          ]}
          onChange={(v) => update((x) => void (x.theme = v))}
        />
      </Field>
      <Field
        label="InPrivate only"
        help="Only intercept downloads from InPrivate windows. Once allowed in InPrivate, the extension also runs in normal windows."
      >
        <Toggle checked={s.incognitoOnly} label="Ignore normal windows" onChange={(v) => update((x) => void (x.incognitoOnly = v))} />
      </Field>
      <Field label="Ask mode" help="For modules set to “Ask”: how long the question waits, and what happens without an answer.">
        <div class="row">
          <NumberInput
            value={s.ask.timeoutSeconds}
            {...LIMITS.askTimeoutSeconds}
            unit="s, then"
            onSave={(v) => update((x) => void (x.ask.timeoutSeconds = v))}
          />
          <Select<Settings["ask"]["onTimeout"]>
            value={s.ask.onTimeout}
            options={[
              { value: "ignore", label: "let Edge download" },
              { value: "capture", label: "capture" },
              { value: "cancel", label: "cancel" },
            ]}
            onChange={(v) => update((x) => void (x.ask.onTimeout = v))}
          />
        </div>
      </Field>
      <Field label="Minimum size" help="Smaller downloads are left to Edge (only when the size is known). 0 = no limit.">
        <NumberInput
          value={s.minSizeMB}
          {...LIMITS.minSizeMB}
          unit="MB"
          onSave={(v) => update((x) => void (x.minSizeMB = v))}
        />
      </Field>
      <Field label="Log level" help="Logs go to the console of each page and of the service worker (edge://extensions → service worker).">
        <Select<LogLevel>
          value={s.logLevel}
          options={LOG_LEVELS.map((l) => ({ value: l, label: l }))}
          onChange={(v) => update((x) => void (x.logLevel = v))}
        />
      </Field>
    </>
  );
}

export function DownloaderSection({ s, update }: SectionProps) {
  return (
    <>
      <Field label="URL" help="Address of the downloader API (NgBlays - Downloader 0.7 or later).">
        <TextInput
          type="url"
          wide
          value={s.downloader.url}
          placeholder={DEFAULT_DOWNLOADER_URL}
          validate={checkDownloaderUrl}
          onSave={(v) => update((x) => void (x.downloader.url = v.replace(/\/+$/, "")))}
        />
      </Field>
      <Field label="Token" help="Required: the token shown in the downloader's Settings → API. Sent as Authorization: Bearer <token>.">
        <TextInput type="password" value={s.downloader.token} onSave={(v) => update((x) => void (x.downloader.token = v))} />
      </Field>
      <Field label="Retry every" help="Pending links are sent again at this interval (30 s minimum).">
        <NumberInput
          value={s.downloader.retrySeconds}
          {...LIMITS.retrySeconds}
          unit="s"
          onSave={(v) => update((x) => void (x.downloader.retrySeconds = v))}
        />
      </Field>
      <Field label="Each download" help="Sent with each link. 0 = the downloader's own setting.">
        <div class="row">
          <NumberInput
            value={s.downloader.connections}
            {...LIMITS.connections}
            unit="connections,"
            onSave={(v) => update((x) => void (x.downloader.connections = v))}
          />
          <NumberInput value={s.downloader.parts} {...LIMITS.parts} unit="parts" onSave={(v) => update((x) => void (x.downloader.parts = v))} />
        </div>
      </Field>
      <Field
        label="Follow downloads"
        help="How often the sent links are read in the downloader: while it works on them, and when they are stopped (paused, file already there, error), waiting for you. Pages showing links follow them live."
      >
        <div class="row">
          <NumberInput
            value={s.downloader.trackSeconds}
            {...LIMITS.trackSeconds}
            unit="s, stopped:"
            onSave={(v) => update((x) => void (x.downloader.trackSeconds = v))}
          />
          <NumberInput
            value={s.downloader.trackStoppedSeconds}
            {...LIMITS.trackStoppedSeconds}
            unit="s"
            onSave={(v) => update((x) => void (x.downloader.trackStoppedSeconds = v))}
          />
        </div>
      </Field>
      <HostAccess
        patterns={[hostPattern(s.downloader.url)].filter((p): p is string => p !== null)}
        help="Lets the extension call the downloader without being blocked by the browser (CORS)."
      />
      <ConnectionTest />
      <PendingQueue />
    </>
  );
}

/** Match pattern for the downloader's host (any port: match patterns can't hold one) */
function hostPattern(url: string): string | null {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.hostname}/*`;
  } catch {
    return null;
  }
}

/**
 * An optional host permission, with a Grant button. Used for the downloader (without
 * it, its requests may be blocked by CORS) and for the module sites (content scripts).
 */
export function HostAccess(props: { patterns: string[]; label?: string; help?: string }) {
  const { patterns } = props;
  const key = patterns.join(" ");
  const [granted, setGranted] = useState<boolean | null>(null);

  useEffect(() => {
    if (!patterns.length) return;
    const check = () => chrome.permissions.contains({ origins: patterns }).then(setGranted);
    check();
    chrome.permissions.onAdded.addListener(check);
    chrome.permissions.onRemoved.addListener(check);
    return () => {
      chrome.permissions.onAdded.removeListener(check);
      chrome.permissions.onRemoved.removeListener(check);
    };
  }, [key]);

  const grant = async () => {
    try {
      const ok = await chrome.permissions.request({ origins: patterns });
      log.info(`access to ${key}: ${ok ? "granted" : "refused"}`);
    } catch (e) {
      log.error(`permission request for ${key} failed:`, e);
    }
  };

  const where = patterns.map((p) => <code>{p}</code>);
  return (
    <Field label={props.label ?? "Access"} help={props.help}>
      {!patterns.length ? (
        <span class="error">Invalid address</span>
      ) : granted === null ? (
        <span class="dim">Checking…</span>
      ) : granted ? (
        <span class="ok">Granted for {where}</span>
      ) : (
        <div class="row">
          <span class="error">Not granted for {where}</span>
          <button onClick={grant}>Grant</button>
        </div>
      )}
    </Field>
  );
}


function ConnectionTest() {
  const [state, setState] = useState<DownloaderState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Last known state, kept up to date by the service worker
  useEffect(() => {
    chrome.storage.session.get(DOWNLOADER_STATE_KEY).then((d) => setState((d[DOWNLOADER_STATE_KEY] as DownloaderState) ?? null));
    const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === "session" && DOWNLOADER_STATE_KEY in changes) setState(changes[DOWNLOADER_STATE_KEY].newValue as DownloaderState);
    };
    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }, []);

  const test = async () => {
    setBusy(true);
    setError(null);
    try {
      setState(await send("downloader:check"));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Field label="Connection">
      <div class="row">
        <button onClick={test} disabled={busy}>
          {busy ? "Testing…" : "Test connection"}
        </button>
        {state ? (
          <span style={{ paddingTop: "4px" }}>
            {state.ok ? <span class="ok">Reachable</span> : <span class="error">Unreachable: {state.error}</span>}{" "}
            <span class="dim">
              · {state.url} · {ago(state.checkedAt)}
            </span>
          </span>
        ) : (
          <span class="dim" style={{ paddingTop: "4px" }}>
            Not checked yet
          </span>
        )}
      </div>
      {error ? <div class="field-error">{error}</div> : null}
    </Field>
  );
}

function PendingQueue() {
  const [pending, setPending] = useState<number | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => watchHistory((list) => setPending(list.filter((e) => e.status === "pending").length)), []);

  const retry = async () => {
    setBusy(true);
    try {
      const r = await send("queue:flush");
      setResult(r.error ? `Not sent: ${r.error}` : `${r.sent} sent, ${r.rejected} rejected, ${r.pending} still pending`);
    } catch (e) {
      setResult(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Field label="Pending links" help="Links captured while the downloader was unreachable. They are sent again automatically.">
      <div class="row">
        <span style={{ paddingTop: "4px" }}>{pending ?? "…"}</span>
        <button onClick={retry} disabled={busy || !pending}>
          {busy ? "Sending…" : "Retry now"}
        </button>
        {result ? (
          <span class="dim" style={{ paddingTop: "4px" }}>
            {result}
          </span>
        ) : null}
      </div>
    </Field>
  );
}

export function AboutSection() {
  return (
    <>
      <p>
        NgBlays - Link Extractor <span class="dim">v{__VERSION__}</span>
      </p>
      <p class="dim">Captures direct download links and sends them to the local downloader.</p>
    </>
  );
}

