// "Notifications" section (ADR-032, ADR-040): every kind of feedback, and where it can show:
//   Window = the extension's own small window · System = Windows notifications (via Edge)
//   Page   = the "Last action" box in module pages (Datanodes)
// A dash means the channel can't show that kind.
import type { ComponentChildren } from "preact";
import { LIMITS, type NotifyEvent, type Settings } from "../shared/settings";
import { Field, NumberInput, Toggle } from "../ui/components";
import type { SectionProps } from "./sections";

/** A channel cell: a setting to switch, "always" (no choice), or not available */
type Cell = { get: (s: Settings) => boolean; set: (s: Settings, v: boolean) => void } | "always" | null;

interface Row {
  label: string;
  help: string;
  window: Cell;
  system: Cell;
  page: Cell;
}

const ev = (e: NotifyEvent, channel: "window" | "system"): Cell => ({
  get: (s) => s.notify[channel][e],
  set: (s, v) => void (s.notify[channel][e] = v),
});
const flag = (k: "progress" | "pageBox"): Cell => ({ get: (s) => s.notify[k], set: (s, v) => void (s.notify[k] = v) });
const both = (e: NotifyEvent) => ({ window: ev(e, "window"), system: ev(e, "system"), page: null });

const GROUPS: { title: string; rows: Row[] }[] = [
  {
    title: "Questions",
    rows: [
      {
        label: "Capture this download? · Use for a dead download?",
        help: "Ask mode: Capture, Let Edge download or Cancel (a system notification only has room for the first two). Dead link: use the link just captured for the dead download, or send it as new. The window comes in front.",
        ...both("ask"),
      },
      {
        label: "Links in selection",
        help: "Right click → Choose links in selection…: the list with check boxes.",
        window: "always",
        system: null,
        page: null,
      },
    ],
  },
  {
    title: "Capture and sending",
    rows: [
      { label: "Link captured", help: "A download was intercepted, or a link was sent by hand or from the menu.", ...both("captured") },
      { label: "Sent", help: "The downloader accepted the link (same line as “captured”, updated).", ...both("sent") },
      { label: "Waiting", help: "The downloader can't be reached: the link is queued and retried.", ...both("waiting") },
      { label: "Rejected", help: "The downloader refused the link.", ...both("rejected") },
      { label: "Already captured", help: "Same URL already in the history, with “Send anyway”.", ...both("duplicate") },
      { label: "Cancelled", help: "A download was stopped and sent nowhere (Cancel).", ...both("cancelled") },
    ],
  },
  {
    title: "In the downloader",
    rows: [
      {
        label: "Download progress",
        help: "Live bar (size, speed, time left) in the line of a sent link, while the downloader works on it.",
        window: flag("progress"),
        system: null,
        page: null,
      },
      { label: "Download finished", help: "Finished, or removed from the downloader's list.", ...both("finished") },
      {
        label: "Action needed",
        help: "File already there (choose in the downloader), dead link (Update link), disk error. A ⚑ flag also marks these links in the lists.",
        ...both("action"),
      },
    ],
  },
  {
    title: "Module pages",
    rows: [
      {
        label: "Last action",
        help: "Box at the top left of Datanodes pages: “Last action: clicked Continue · 12 s ago”, also captures and cancellations from that tab.",
        window: null,
        system: null,
        page: flag("pageBox"),
      },
    ],
  },
  {
    title: "Other",
    rows: [{ label: "Summaries and errors", help: "Manual send, tabs opened, nothing found, could not resume…", ...both("info") }],
  },
];

function CellView({ cell, s, update, what }: { cell: Cell; s: Settings; update: SectionProps["update"]; what: string }): ComponentChildren {
  if (cell === null) return <span class="dim" title={`Not available in the ${what}`}>—</span>;
  if (cell === "always") return <input type="checkbox" checked disabled title="Always shown here" />;
  return <input type="checkbox" checked={cell.get(s)} onChange={(e) => update((x) => cell.set(x, e.currentTarget.checked))} />;
}

export function NotificationsSection({ s, update }: SectionProps) {
  const askNowhere = !s.notify.window.ask && !s.notify.system.ask;
  return (
    <>
      <p class="dim">
        <b>Window</b>: the extension's own small window, top right of Edge, silent; it closes by itself.{" "}
        <b>System</b>: Windows notifications (via Edge); Windows may play a sound. <b>Page</b>: the box shown inside
        module pages. A dash means the place can't show it. The popup always shows the open questions and the last links.
      </p>
      <table class="matrix">
        <thead>
          <tr>
            <th>Notification</th>
            <th>Window</th>
            <th>System</th>
            <th>Page</th>
          </tr>
        </thead>
        {GROUPS.map((g) => (
          <tbody key={g.title}>
            <tr class="group">
              <td colSpan={4}>{g.title}</td>
            </tr>
            {g.rows.map((r) => (
              <tr key={r.label}>
                <td>
                  {r.label}
                  <div class="field-help">{r.help}</div>
                </td>
                <td>
                  <CellView cell={r.window} s={s} update={update} what="window" />
                </td>
                <td>
                  <CellView cell={r.system} s={s} update={update} what="system notifications" />
                </td>
                <td>
                  <CellView cell={r.page} s={s} update={update} what="page" />
                </td>
              </tr>
            ))}
          </tbody>
        ))}
      </table>
      {askNowhere ? <p class="error">Questions need somewhere to show: the window is used anyway.</p> : null}

      <h3>Window</h3>
      <Field label="In front" help="Off: the window opens without taking the focus (questions still come in front), but Windows may keep it behind Edge.">
        <Toggle checked={s.notify.windowFront} label="Bring it to the front for every event" onChange={(v) => update((x) => void (x.notify.windowFront = v))} />
      </Field>
      <Field label="Close by itself" help="After the last event, unless a question or a link list is open, or the mouse is over it.">
        <NumberInput
          value={s.notify.windowCloseSeconds}
          {...LIMITS.windowCloseSeconds}
          unit="s"
          onSave={(v) => update((x) => void (x.notify.windowCloseSeconds = v))}
        />
      </Field>
      <Field label="While downloading" help="Keeps the window open as long as a link it shows is still in the downloader (queued or downloading).">
        <Toggle
          checked={s.notify.keepOpenWhileDownloading}
          label="Stay open until the download ends"
          onChange={(v) => update((x) => void (x.notify.keepOpenWhileDownloading = v))}
        />
      </Field>
      <p class="dim">If system notifications don't show, check that Windows allows notifications from Microsoft Edge.</p>
    </>
  );
}
