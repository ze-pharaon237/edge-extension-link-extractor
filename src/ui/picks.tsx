// Links found in a selection (context menu): check boxes, then open or send the chosen ones.
import { useEffect, useState } from "preact/hooks";
import { watchHistory } from "../shared/history";
import { createLogger } from "../shared/log";
import { PICKS_KEY, send, type LinkPick, type PickAction } from "../shared/messages";
import { useSession } from "./hooks";

const log = createLogger("picks");

/** Open lists, oldest first (null while loading) */
export function useLinkPicks(): LinkPick[] | null {
  const picks = useSession<Record<string, LinkPick>>(PICKS_KEY, true);
  if (picks === undefined) return null;
  return Object.values(picks ?? {}).sort((a, b) => a.at - b.at);
}

function Pick({ pick, known }: { pick: LinkPick; known: Set<string> }) {
  const [checked, setChecked] = useState<Set<string>>(() => new Set(pick.links.map((l) => l.url)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const all = checked.size === pick.links.length;

  const toggle = (url: string, on: boolean) => {
    const next = new Set(checked);
    if (on) next.add(url);
    else next.delete(url);
    setChecked(next);
  };
  const apply = async (action: PickAction) => {
    setBusy(true);
    const urls = pick.links.map((l) => l.url).filter((u) => checked.has(u)); // page order
    try {
      await send("pick:apply", { id: pick.id, urls, action });
    } catch (e) {
      log.error("pick:apply failed:", e);
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };
  let host = "";
  try {
    host = pick.pageUrl ? new URL(pick.pageUrl).hostname : "";
  } catch {
    // no page
  }

  return (
    <section class="asks pick">
      <h2>
        Links in selection{host ? ` · ${host}` : ""}
      </h2>
      <label class="toggle">
        <input
          type="checkbox"
          checked={all}
          ref={(el) => {
            if (el) el.indeterminate = checked.size > 0 && !all;
          }}
          onChange={(e) => setChecked(e.currentTarget.checked ? new Set(pick.links.map((l) => l.url)) : new Set())}
        />
        <b>All</b>
        <span class="dim small">
          {checked.size} of {pick.links.length} selected
        </span>
      </label>
      <ul class="picklist">
        {pick.links.map((l) => (
          <li key={l.url}>
            <label class="row">
              <input type="checkbox" checked={checked.has(l.url)} onChange={(e) => toggle(l.url, e.currentTarget.checked)} />
              <span class="grow">
                <span class="ellipsis block" title={l.text || l.url}>
                  {l.text || l.url}
                  {known.has(l.url) ? <span class="tag">in history</span> : null}
                </span>
                {l.text ? (
                  <span class="dim small ellipsis block" title={l.url}>
                    {l.url}
                  </span>
                ) : null}
              </span>
            </label>
          </li>
        ))}
      </ul>
      <div class="row">
        <button class="primary" disabled={busy || checked.size === 0} onClick={() => apply("open")}>
          Open in tabs
        </button>
        <button disabled={busy || checked.size === 0} onClick={() => apply("send")}>
          Send to downloader
        </button>
        <span class="grow" />
        <button disabled={busy} onClick={() => apply("cancel")}>
          Cancel
        </button>
      </div>
      {error ? <div class="error small">{error}</div> : null}
    </section>
  );
}

export function Picks({ list }: { list: LinkPick[] }) {
  const [known, setKnown] = useState<Set<string>>(new Set());
  useEffect(() => watchHistory((h) => setKnown(new Set(h.map((e) => e.url)))), []);
  return (
    <>
      {list.map((p) => (
        <Pick key={p.id} pick={p} known={known} />
      ))}
    </>
  );
}
