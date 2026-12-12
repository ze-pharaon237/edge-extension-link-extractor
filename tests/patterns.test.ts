import { describe, expect, it } from "vitest";
import { firstMatch, normalizePattern, parsePattern } from "../src/shared/patterns";

const matches = (p: string, v: string, kind: "file" | "host" = "file") => {
  const r = parsePattern(p, kind);
  if (!r.ok) throw new Error(r.error);
  return r.regex.test(v);
};

describe("file globs", () => {
  it("matches extensions, case-insensitive", () => {
    expect(matches("*.png", "photo.PNG")).toBe(true);
    expect(matches("*.png", "photo.png.zip")).toBe(false);
  });
  it("? is one character, other characters are literal", () => {
    expect(matches("part?.rar", "part1.rar")).toBe(true);
    expect(matches("part?.rar", "part12.rar")).toBe(false);
    expect(matches("a+b (1).zip", "a+b (1).zip")).toBe(true);
    expect(matches("a.zip", "abzip")).toBe(false);
  });
});

describe("invalid patterns", () => {
  it("rejects empty patterns and host names with odd characters", () => {
    expect(parsePattern("   ", "file").ok).toBe(false);
    expect(parsePattern("/\\.zip$/", "host").ok).toBe(false);
  });
  it("treats regex-looking text as a literal glob", () => {
    expect(matches("/a/", "/a/")).toBe(true);
    expect(matches("(a|b).zip", "a.zip")).toBe(false);
  });
});

describe("host patterns", () => {
  it("plain domain matches itself and subdomains", () => {
    expect(matches("example.com", "example.com", "host")).toBe(true);
    expect(matches("example.com", "a.b.example.com", "host")).toBe(true);
    expect(matches("example.com", "notexample.com", "host")).toBe(false);
  });
  it("*.domain matches subdomains only", () => {
    expect(matches("*.example.com", "www.example.com", "host")).toBe(true);
    expect(matches("*.example.com", "example.com", "host")).toBe(false);
  });
  it("rejects URLs and odd characters, normalizes pasted URLs", () => {
    expect(parsePattern("https://x.com/", "host").ok).toBe(false);
    expect(normalizePattern("  https://Www.Example.com/path?q=1 ", "host")).toBe("www.example.com");
  });
});

describe("firstMatch", () => {
  it("returns the first matching pattern, skipping invalid ones", () => {
    expect(firstMatch(["bad host!", "*.com", "*"], "a.com", "host")).toBe("*.com");
    expect(firstMatch(["*.rar"], "a.zip", "file")).toBeNull();
  });
});
