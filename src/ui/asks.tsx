// Pending "Ask" decisions: shown in the popup and in the question window.
import { formatSize } from "../shared/format";
import { createLogger } from "../shared/log";
import { ASKS_KEY, send, type AskChoice, type PendingAsk } from "../shared/messages";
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
