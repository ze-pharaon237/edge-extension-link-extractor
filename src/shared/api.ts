// Downloader API (NgBlays - Downloader 0.7): the part the extension uses. Shared by the
// worker (sending, following the sent links) and the pages (live view).
//
// Every /api/* route but /api/health needs the token (Authorization: Bearer). Errors come as
// application/problem+json: { title, status, detail, errors? }.
import { DL_STATES, type DlErrorKind, type DlState } from "./history";
import type { Settings } from "./settings";

export const TIMEOUT_MS = 10_000;

/** What the extension reads of a download snapshot (a "light" snapshot may hold less) */
export interface DlSnapshot {
  id: string;
  url?: string;
  name?: string;
  state: string;
  size?: number;
  received?: number;
  speed?: number;
  error?: string;
  errorKind?: DlErrorKind;
  notice?: string;
}

/** Downloader state -> history state; null for a state this version doesn't know */
export function toDlState(state: string): DlState | null {
  return state !== "removed" && (DL_STATES as readonly string[]).includes(state) ? (state as DlState) : null;
}

function headers(s: Settings, json: boolean, accept = "application/json"): Record<string, string> {
  const h: Record<string, string> = { accept };
  if (json) h["content-type"] = "application/json";
  if (s.downloader.token) h.authorization = `Bearer ${s.downloader.token}`;
  return h;
}

export async function request(s: Settings, method: "GET" | "POST", path: string, body?: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(s.downloader.url + path, {
    method,
    headers: headers(s, body !== undefined),
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  let json: any = null;
  try {
    json = await res.json();
  } catch {
    // no body (204) or not JSON: the callers go by the status
  }
  return { status: res.status, json };
}

export function httpError(status: number, json: any): string {
  const detail = json?.detail ?? json?.error ?? "";
  const hint: Record<number, string> = {
    401: "token missing or wrong",
    404: "not found",
    409: "not possible in the current state",
    413: "request too large",
    422: "invalid request",
  };
  return `HTTP ${status}${hint[status] ? ` (${hint[status]})` : ""}${detail ? `: ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`;
}

/** Match pattern of the downloader's host (match patterns can't hold a port) */
export function hostPattern(url: string): string | null {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.hostname}/*`;
  } catch {
    return null;
  }
}

/**
 * URL of the downloader's event stream (Server-Sent Events), for EventSource: it can't send
 * headers, so the token goes in the URL (local only). "light" asks for smaller snapshots.
 * The stream sends nothing on connection nor while idle: read GET /api/downloads first.
 */
export function eventsUrl(s: Settings): string {
  return `${s.downloader.url}/api/events?light=true&token=${encodeURIComponent(s.downloader.token)}`;
}
