// Site and file filters (PLAN §4.1). Pure code: used by the capture and by the
// "Test" box of the options page.
import { firstMatch } from "../shared/patterns";
import type { Settings } from "../shared/settings";

export interface FilterInput {
  /** Page the download comes from (tab or referrer), if known */
  pageUrl: string | null;
  downloadUrl: string;
  fileName: string | null;
  /** Bytes, null if unknown */
  size: number | null;
}

export type FilterResult = { pass: true; site: string } | { pass: false; site: string; reason: string };

export function hostOf(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

/** Order: excluded site -> not included -> excluded file -> minimum size. Exclusion wins. */
export function checkFilters(s: Pick<Settings, "filters" | "minSizeMB">, input: FilterInput): FilterResult {
  const site = hostOf(input.pageUrl) ?? hostOf(input.downloadUrl) ?? "";
  const f = s.filters;

  const excluded = firstMatch(f.excludedSites, site, "host");
  if (excluded) return { pass: false, site, reason: `site ${site} is excluded ("${excluded}")` };

  if (f.includedSites.length > 0 && !firstMatch(f.includedSites, site, "host")) {
    return { pass: false, site, reason: `site ${site} is not in the included sites` };
  }

  if (input.fileName) {
    const file = firstMatch(f.excludedFiles, input.fileName, "file");
    if (file) return { pass: false, site, reason: `file "${input.fileName}" is excluded ("${file}")` };
  }

  if (s.minSizeMB > 0 && input.size !== null && input.size < s.minSizeMB * 1024 * 1024) {
    return { pass: false, site, reason: `smaller than ${s.minSizeMB} MB (${(input.size / 1024 / 1024).toFixed(2)} MB)` };
  }

  return { pass: true, site };
}
