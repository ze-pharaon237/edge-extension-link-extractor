// Pending decisions, shown in the popup and in the window: "Ask" questions, and the dead link
// question ("use this captured link for the dead download?").
import { formatSize } from "../shared/format";
import type { HistoryEntry } from "../shared/history";
import { createLogger } from "../shared/log";
import {
  ASKS_KEY,
  FIX_ASK_KEY,
  FIX_TARGET_KEY,
  send,
  type AskChoice,
  type FixChoice,
  type FixTarget,
  type PendingAsk,
  type PendingFix,
} from "../shared/messages";
import { useSession, useTick } from "./hooks";

const log = createLogger("asks");

/** Open questions, live (null while loading) */
export function usePendingAsks(): PendingAsk[] | null {
  const asks = useSession<Record<string, PendingAsk>>(ASKS_KEY, true);
  useTick(1000);
  if (asks === undefined) return null;
  return Object.values(asks ?? {}).filter((a) => a.expiresAt > Date.now());
}

function answer(a: PendingAsk, choice: AskChoice): void {
  send("ask:resolve", { downloadId: a.downloadId, choice }).catch((e) => log.error("ask:resolve failed:", e));
}

export function Asks({ list, title = "Capture this download?" }: { list: PendingAsk[]; title?: string }) {
  if (!list.length) return null;
  return (
    <section class="asks">
      <h2>{title}</h2>
      {list.map((a) => (
        <div class="ask" key={a.downloadId}>
          <div class="ellipsis" title={a.link.url}>
            <b>{a.link.fileName ?? a.link.url}</b>
          </div>
          <div class="dim small ellipsis">
            {[a.site, formatSize(a.link.size), `${Math.max(0, Math.round((a.expiresAt - Date.now()) / 1000))} s left`]
              .filter(Boolean)
              .join(" · ")}
          </div>
          <div class="row">
            <button class="primary" onClick={() => answer(a, "capture")}>
              Capture
            </button>
            <button onClick={() => answer(a, "ignore")}>Let Edge download</button>
            <button onClick={() => answer(a, "cancel")} title="Stop the download, send it nowhere">
              Cancel
            </button>
          </div>
        </div>
      ))}
    </section>
  );
}

/** Open dead link question, live (undefined while loading, null if none) */
export function usePendingFix(): PendingFix | null | undefined {
  const q = useSession<PendingFix>(FIX_ASK_KEY, true);
  useTick(1000);
  if (q === undefined) return undefined;
  return q && q.expiresAt > Date.now() ? q : null;
}

function answerFix(q: PendingFix, choice: FixChoice): void {
  send("fix:answer", { id: q.id, choice }).catch((e) => log.error("fix:answer failed:", e));
}

export function FixAsk({ q }: { q: PendingFix | null | undefined }) {
  if (!q) return null;
  return (
    <section class="asks">
      <h2>Use this link for a dead download?</h2>
      <div class="ask">
        <div class="ellipsis" title={q.entryName}>
          <b>{q.entryName}</b>
        </div>
        <div class="dim small ellipsis" title={q.link.url}>
          {`New link: ${q.link.fileName ?? q.link.url} · ${Math.max(0, Math.round((q.expiresAt - Date.now()) / 1000))} s, then sent as new`}
        </div>
        <div class="row">
          <button class="primary" onClick={() => answerFix(q, "fix")} title="The downloader checks it is the same file and resumes">
            Use for the dead download
          </button>
          <button onClick={() => answerFix(q, "new")}>Send as new</button>
        </div>
      </div>
    </section>
  );
}

/** "Update link" in progress: which download waits for a new link, with a Stop button */
export function FixBanner({ history }: { history: HistoryEntry[] }) {
  const t = useSession<FixTarget>(FIX_TARGET_KEY) ?? null;
  const e = t ? history.find((x) => x.id === t.entryId) : undefined;
  if (!t || !e) return null;
  return (
    <section class="asks">
      <div class="row">
        <span class="grow small">
          Waiting for a new link for <b>{e.fileName ?? e.url}</b>: capture the file again from its page.
        </span>
        <button onClick={() => send("fix:cancel").catch((err) => log.error("fix:cancel failed:", err))}>Stop</button>
      </div>
    </section>
  );
}
