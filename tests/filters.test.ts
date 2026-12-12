import { describe, expect, it } from "vitest";
import { checkFilters } from "../src/background/filters";

const base = { minSizeMB: 0, filters: { excludedFiles: [], excludedSites: [], includedSites: [] } };
const dl = {
  pageUrl: "https://datanodes.to/abc123def456",
  downloadUrl: "https://node42.datanodes.to:8443/d/xyz/file.zip",
  fileName: "file.zip",
  size: 50 * 1024 * 1024,
};

describe("checkFilters", () => {
  it("passes with no filters; site = page of origin", () => {
    expect(checkFilters(base, dl)).toEqual({ pass: true, site: "datanodes.to" });
  });
  it("falls back to the download host without a page", () => {
    expect(checkFilters(base, { ...dl, pageUrl: null }).site).toBe("node42.datanodes.to");
  });
  it("exclusion wins over inclusion", () => {
    const s = { ...base, filters: { ...base.filters, includedSites: ["datanodes.to"], excludedSites: ["datanodes.to"] } };
    expect(checkFilters(s, dl).pass).toBe(false);
  });
  it("non-empty included list keeps only those sites", () => {
    const s = { ...base, filters: { ...base.filters, includedSites: ["example.com"] } };
    const r = checkFilters(s, dl);
    expect(r.pass).toBe(false);
    expect(!r.pass && r.reason).toMatch(/not in the included/);
  });
  it("excluded file patterns", () => {
    const s = { ...base, filters: { ...base.filters, excludedFiles: ["*.zip"] } };
    expect(checkFilters(s, dl).pass).toBe(false);
    expect(checkFilters(s, { ...dl, fileName: "a.rar" }).pass).toBe(true);
    expect(checkFilters(s, { ...dl, fileName: null }).pass).toBe(true);
  });
  it("minimum size only when the size is known", () => {
    const s = { ...base, minSizeMB: 100 };
    expect(checkFilters(s, dl).pass).toBe(false);
    expect(checkFilters(s, { ...dl, size: null }).pass).toBe(true);
    expect(checkFilters({ ...base, minSizeMB: 10 }, dl).pass).toBe(true);
  });
});
