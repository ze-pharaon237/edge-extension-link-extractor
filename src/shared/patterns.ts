// Filter patterns: glob only (no regex, ADR-026) -> RegExp. Pure code.
//
// - a glob is case-insensitive and matched against the whole value:
//     *  any characters      ?  one character
// - host patterns: a plain domain (no wildcard) also matches its subdomains:
//     example.com  -> example.com, www.example.com, a.b.example.com
//     *.example.com -> subdomains only

export type PatternKind = "file" | "host";

export type ParseResult = { ok: true; regex: RegExp } | { ok: false; error: string };

function escape(s: string): string {
  return s.replace(/[.+^${}()|[\]\\]/g, "\\$&");
}

function globToRegex(glob: string): string {
  return escape(glob).replace(/\*/g, ".*").replace(/\?/g, ".");
}

/** Cleans what the user typed: trims; for hosts, a pasted URL becomes its host name. */
export function normalizePattern(input: string, kind: PatternKind): string {
  let p = input.trim();
  if (kind === "host") {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(p)) {
      try {
        p = new URL(p).hostname;
      } catch {
        // kept as is: parsePattern reports it
      }
    }
    p = p.toLowerCase().replace(/\/+$/, "");
  }
  return p;
}

export function parsePattern(input: string, kind: PatternKind): ParseResult {
  const p = input.trim();
  if (p === "") return { ok: false, error: "Empty pattern" };

  if (kind === "host") {
    if (!/^[a-z0-9*?.-]+$/i.test(p)) return { ok: false, error: "Host names only (letters, digits, . - * ?), e.g. example.com or *.example.com" };
    const body = globToRegex(p.toLowerCase());
    const wildcard = /[*?]/.test(p);
    return { ok: true, regex: new RegExp(wildcard ? `^${body}$` : `^(?:.+\\.)?${body}$`, "i") };
  }
  return { ok: true, regex: new RegExp(`^${globToRegex(p)}$`, "i") };
}

/** First pattern matching `value` (invalid patterns are skipped), or null. */
export function firstMatch(patterns: string[], value: string, kind: PatternKind): string | null {
  for (const p of patterns) {
    const r = parsePattern(p, kind);
    if (r.ok && r.regex.test(value)) return p;
  }
  return null;
}
