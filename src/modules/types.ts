// Site modules: shared types. Pure code (no chrome.* calls here, ADR-013).

/** Settings shared by every module (PLAN §4.2). Module-specific ones are stored next to them. */
export interface ModuleSettings {
  enabled: boolean;
  /** capture: to the downloader; ignore: Edge downloads; cancel: stopped, sent nowhere */
  onDownload: "capture" | "ask" | "ignore" | "cancel";
  autoClick: boolean;
  closeTabAfterCapture: boolean;
}

export type CommonField = keyof ModuleSettings;

/** What is known about a download when deciding which module it belongs to */
export interface DownloadContext {
  url: string;
  referrer: string | null;
  /** Page of the last click reported by this module's content script, if recent */
  clickedPage: string | null;
}

export interface SiteModule<S extends ModuleSettings = ModuleSettings> {
  id: string;
  name: string;
  description: string;
  defaults: S;
  /** Common settings that mean something for this module (shown in the options, in this order) */
  commonFields: CommonField[];
  /** Match patterns of the site's pages: content script and site access (empty for default) */
  pageMatches: string[];
  /** Content script bundle (path in the built extension), injected in those pages */
  contentScript?: string;
  /** Is this URL one of the site's pages? */
  isPage(url: string | null | undefined): boolean;
  /** Does this download belong to the module? */
  isDownload(ctx: DownloadContext): boolean;
}
