// Module "datanodes" (PLAN §4.4, from v1). Page logic is in content.ts.
import type { ModuleSettings, SiteModule } from "../types";

export interface DatanodesSettings extends ModuleSettings {
  /** Milliseconds a button must stay usable before it is clicked */
  clickDelayMs: number;
  /** The same button is clicked again at most this often (ms) */
  reclickMs: number;
  clickContinue: boolean;
  clickFreeDownload: boolean;
}

export const CLICK_DELAY_LIMITS = { min: 0, max: 30000, step: 50 };
export const RECLICK_LIMITS = { min: 1000, max: 60000, step: 500 };

const PAGE_RE = /^https?:\/\/([^/]*\.)?datanodes\.to(?::\d+)?\//i;

export const datanodesModule: SiteModule<DatanodesSettings> = {
  id: "datanodes",
  name: "Datanodes",
  description: "datanodes.to: clicks Continue and Free download for you; the Cloudflare check box is always yours.",
  defaults: {
    enabled: true,
    onDownload: "capture",
    autoClick: true,
    closeTabAfterCapture: false,
    clickDelayMs: 300,
    reclickMs: 8000,
    clickContinue: true,
    clickFreeDownload: true,
  },
  commonFields: ["enabled", "onDownload", "autoClick", "closeTabAfterCapture"],
  pageMatches: ["*://datanodes.to/*", "*://*.datanodes.to/*"],
  contentScript: "modules/datanodes/content.js",
  isPage: (url) => PAGE_RE.test(url ?? ""),
  // The direct link comes from a datanodes host (nodeN.datanodes.to) or a proxy
  // (…dlproxy.uk), with the datanodes page as referrer; a recent click also counts.
  isDownload(ctx) {
    return this.isPage(ctx.referrer) || this.isPage(ctx.url) || ctx.clickedPage !== null;
  },
};
