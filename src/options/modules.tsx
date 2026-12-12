// "Modules" section: one tab per module. The common settings are drawn from the
// module's `commonFields` (ADR-013); module-specific settings get their own component.
import { useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { getModuleSettings, MODULES } from "../modules";
import type { CommonField, ModuleSettings, SiteModule } from "../modules/types";
import { Field, Select, Toggle } from "../ui/components";
import { DatanodesSettingsPanel } from "../modules/datanodes/options";
import { HostAccess, type SectionProps } from "./sections";

type Setter = (change: Partial<ModuleSettings>) => void;

/** Module-specific settings (ADR-013): one small component per module that has some */
export type ModulePanel = (props: SectionProps & { id: string }) => ComponentChildren;
const PANELS: Record<string, ModulePanel> = {
  datanodes: DatanodesSettingsPanel,
};

const FIELDS: Record<CommonField, (v: ModuleSettings, set: Setter) => ComponentChildren> = {
  enabled: (v, set) => (
    <Field label="Module" help="When off, this module's downloads are left to Edge and nothing is clicked.">
      <Toggle checked={v.enabled} label="Enabled" onChange={(enabled) => set({ enabled })} />
    </Field>
  ),
  onDownload: (v, set) => (
    <Field
      label="On download"
      help={
        <>
          <b>Capture</b>: stopped in Edge and sent to the downloader. <b>Ask</b>: you choose each time (see General for
          the delay). <b>Ignore</b>: Edge downloads normally. <b>Cancel</b>: stopped in Edge, sent nowhere.
        </>
      }
    >
      <Select<ModuleSettings["onDownload"]>
        value={v.onDownload}
        options={[
          { value: "capture", label: "Capture" },
          { value: "ask", label: "Ask" },
          { value: "ignore", label: "Ignore" },
          { value: "cancel", label: "Cancel" },
        ]}
        onChange={(onDownload) => set({ onDownload })}
      />
    </Field>
  ),
  autoClick: (v, set) => (
    <Field label="Auto click" help="Clicks the site's download buttons for you. The Cloudflare check box is always left to you.">
      <Toggle checked={v.autoClick} label="Click the download buttons" onChange={(autoClick) => set({ autoClick })} />
    </Field>
  ),
  closeTabAfterCapture: (v, set) => (
    <Field label="After capture" help="Only the tab whose click started the download is closed, 2–3 s after its link is captured. No other tab is ever closed.">
      <Toggle
        checked={v.closeTabAfterCapture}
        label="Close the tab"
        onChange={(closeTabAfterCapture) => set({ closeTabAfterCapture })}
      />
    </Field>
  ),
};

function ModulePage({ mod, s, update }: SectionProps & { mod: SiteModule }) {
  const v = getModuleSettings(s, mod.id);
  const set: Setter = (change) => update((x) => void (x.modules[mod.id] = { ...getModuleSettings(x, mod.id), ...change }));
  return (
    <>
      <p class="dim">{mod.description}</p>
      {mod.pageMatches.length ? (
        <HostAccess
          label="Site access"
          patterns={mod.pageMatches}
          help="Needed to click the buttons, show messages in the page and know which tab a download comes from. Open pages must be reloaded after granting."
        />
      ) : null}
      {mod.commonFields.map((f) => FIELDS[f](v, set))}
      {PANELS[mod.id]?.({ s, update, id: mod.id })}
    </>
  );
}

export function ModulesSection(props: SectionProps) {
  const [current, setCurrent] = useState(MODULES[0].id);
  const mod = MODULES.find((m) => m.id === current) ?? MODULES[0];
  return (
    <>
      <div class="tabs">
        {MODULES.map((m) => {
          const on = getModuleSettings(props.s, m.id).enabled;
          return (
            <button class={m.id === mod.id ? "tab active" : "tab"} onClick={() => setCurrent(m.id)}>
              {m.name}
              {on ? null : <span class="dim"> (off)</span>}
            </button>
          );
        })}
      </div>
      <ModulePage {...props} mod={mod} />
    </>
  );
}
