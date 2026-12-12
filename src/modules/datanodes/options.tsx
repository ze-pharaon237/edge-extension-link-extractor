// Datanodes-specific settings (options page).
import { getModuleSettings } from "..";
import { Field, NumberInput, Toggle } from "../../ui/components";
import type { SectionProps } from "../../options/sections";
import { CLICK_DELAY_LIMITS, RECLICK_LIMITS, type DatanodesSettings } from "./module";

export function DatanodesSettingsPanel({ s, update, id }: SectionProps & { id: string }) {
  const v = getModuleSettings<DatanodesSettings>(s, id);
  const set = (change: Partial<DatanodesSettings>) =>
    update((x) => void (x.modules[id] = { ...getModuleSettings<DatanodesSettings>(x, id), ...change }));
  return (
    <>
      <Field label="Buttons to click" help="Only when Auto click is on. The Premium lane is never clicked.">
        <Toggle checked={v.clickContinue} label="Continue" onChange={(clickContinue) => set({ clickContinue })} />
        <Toggle
          checked={v.clickFreeDownload}
          label="Free download"
          onChange={(clickFreeDownload) => set({ clickFreeDownload })}
        />
      </Field>
      <Field label="Click delay" help="How long a button must stay clickable before it is clicked. The page is checked every 100 ms.">
        <NumberInput value={v.clickDelayMs} {...CLICK_DELAY_LIMITS} unit="ms" onSave={(clickDelayMs) => set({ clickDelayMs })} />
      </Field>
      <Field label="Click again after" help="If the site doesn't react, the same button is clicked again after this delay.">
        <NumberInput value={v.reclickMs} {...RECLICK_LIMITS} unit="ms" onSave={(reclickMs) => set({ reclickMs })} />
      </Field>
    </>
  );
}
