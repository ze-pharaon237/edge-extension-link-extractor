// Preact hook: current settings (live), plus an update function.
// Also applies the theme and the log level of the page.
import { useEffect, useState } from "preact/hooks";
import { createLogger, setLogLevel } from "../shared/log";
import type { Settings } from "../shared/settings";
import { updateSettings, watchSettings } from "../shared/storage";
import { applyTheme } from "./theme";

const log = createLogger("ui");

export function useSettings(): [Settings | null, (change: (s: Settings) => void) => Promise<void>] {
  const [settings, setSettings] = useState<Settings | null>(null);

  useEffect(() => {
    let stop: (() => void) | undefined;
    watchSettings((s) => {
      setLogLevel(s.logLevel);
      applyTheme(s.theme);
      setSettings(s);
    })
      .then((fn) => (stop = fn))
      .catch((e) => log.error("could not load the settings:", e));
    return () => stop?.();
  }, []);

  const update = async (change: (s: Settings) => void) => {
    try {
      await updateSettings(change);
    } catch (e) {
      log.error("could not save the settings:", e);
    }
  };

  return [settings, update];
}
