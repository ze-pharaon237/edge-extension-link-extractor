// Applies the theme to the current page: data-theme="dark|light" on <html>.
// "system" follows prefers-color-scheme, live.
import type { Theme } from "../shared/settings";

const media = matchMedia("(prefers-color-scheme: light)");

export function applyTheme(theme: Theme): void {
  const set = () => {
    document.documentElement.dataset.theme = theme === "system" ? (media.matches ? "light" : "dark") : theme;
  };
  set();
  media.onchange = theme === "system" ? set : null;
}
