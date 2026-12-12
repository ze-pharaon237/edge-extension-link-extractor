// Small Preact hooks shared by the pages.
import { useEffect, useState } from "preact/hooks";

/**
 * Value of a storage.session key, live. null when absent; with `withLoading`,
 * undefined until the first read.
 */
export function useSession<T>(key: string, withLoading = false): T | null | undefined {
  const [value, setValue] = useState<T | null | undefined>(withLoading ? undefined : null);
  useEffect(() => {
    chrome.storage.session.get(key).then((d) => setValue((d[key] as T) ?? null));
    const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === "session" && key in changes) setValue((changes[key].newValue as T) ?? null);
    };
    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }, [key]);
  return value;
}

/** Re-renders every `ms`, for countdowns and "… ago" texts */
export function useTick(ms = 5000): void {
  const [, set] = useState(0);
  useEffect(() => {
    const t = setInterval(() => set((n) => n + 1), ms);
    return () => clearInterval(t);
  }, [ms]);
}
