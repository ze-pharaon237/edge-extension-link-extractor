// Datanodes page logic (content script). Runs in the datanodes page only, never in
// the Cloudflare frame: the check box is always ticked by you.
//
// Flow: wait page -> "Continue" -> [you tick the box] -> 5 s -> "Free download" -> direct link
import { isVisible, startModulePage } from "../../content/core";
import { CLICK_DELAY_LIMITS, RECLICK_LIMITS, type DatanodesSettings } from "./module";

const clamp = (v: number, l: { min: number; max: number }) => Math.min(Math.max(v, l.min), l.max);

function isUsable(el: Element): boolean {
  if ((el as HTMLButtonElement).disabled || el.getAttribute("aria-disabled") === "true") return false;
  if (el.closest(".dl-lane-locked")) return false; // locked until the check passes
  if (el.closest("header, footer, nav")) return false;
  const href = (el.getAttribute("href") ?? "").toLowerCase();
  if (href.includes("premium") || href.includes("pricing")) return false;
  const laneName = el.closest(".dl-lane")?.querySelector(".dl-lane-name"); // never the Premium lane
  if (laneName && /premium/i.test(laneName.textContent ?? "")) return false;
  return isVisible(el);
}

startModulePage<DatanodesSettings>({
  module: "datanodes",
  // The address bar may show /download; the file's URL is in og:url
  pageUrl: () => document.querySelector<HTMLMetaElement>('meta[property="og:url"]')?.content || location.href,
  selector: "button, a, [role=button], span.btn, input[type=submit]",
  rules: [
    { name: "Free download", match: /^free download\b/i, on: (s) => s.clickFreeDownload },
    { name: "Continue", match: /^continue( to download)?\b/i, on: (s) => s.clickContinue },
    { name: "Download", match: /^download$/i, on: (s) => s.clickFreeDownload },
    { name: "Start download", match: /^start download\b/i, on: (s) => s.clickFreeDownload },
  ],
  isUsable,
  clickDelayMs: (s) => clamp(s.clickDelayMs, CLICK_DELAY_LIMITS),
  reclickMs: (s) => clamp(s.reclickMs, RECLICK_LIMITS),
});
