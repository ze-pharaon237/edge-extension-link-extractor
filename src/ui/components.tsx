// Small form components shared by the popup and the options page.
// Every input saves on "change" (checkbox/select: right away; text/number: on blur or Enter).
import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";

export function Field(props: { label: string; help?: ComponentChildren; error?: string | null; children: ComponentChildren }) {
  return (
    <div class="field">
      <label class="field-label">{props.label}</label>
      <div class="field-control">
        {props.children}
        {props.error ? <div class="field-error">{props.error}</div> : null}
        {props.help ? <div class="field-help">{props.help}</div> : null}
      </div>
    </div>
  );
}

export function Toggle(props: { checked: boolean; onChange: (v: boolean) => void; label?: string }) {
  return (
    <label class="toggle">
      <input type="checkbox" checked={props.checked} onChange={(e) => props.onChange(e.currentTarget.checked)} />
      {props.label ? <span>{props.label}</span> : null}
    </label>
  );
}

export function Select<T extends string>(props: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <select value={props.value} onChange={(e) => props.onChange(e.currentTarget.value as T)}>
      {props.options.map((o) => (
        <option value={o.value}>{o.label}</option>
      ))}
    </select>
  );
}

/**
 * Text input with optional validation: an invalid value is shown with its error
 * and not saved. The draft follows the stored value when it changes elsewhere.
 */
export function TextInput(props: {
  value: string;
  onSave: (v: string) => void;
  validate?: (v: string) => string | null;
  /** Cleans the value before it is checked and saved (the field then shows the cleaned value). */
  normalize?: (v: string) => string;
  placeholder?: string;
  type?: "text" | "password" | "url";
  wide?: boolean;
}) {
  const [draft, setDraft] = useState(props.value);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setDraft(props.value);
    setError(null);
  }, [props.value]);

  const commit = (input: string) => {
    const v = props.normalize ? props.normalize(input) : input.trim();
    setDraft(v);
    const err = props.validate?.(v) ?? null;
    setError(err);
    if (!err && v !== props.value) props.onSave(v);
  };

  return (
    <>
      <input
        // Preact 11 types want a single literal here, not a union
        type={(props.type ?? "text") as "text"}
        class={props.wide ? "wide" : ""}
        value={draft}
        placeholder={props.placeholder}
        spellcheck={false}
        onInput={(e) => setDraft(e.currentTarget.value)}
        onChange={(e) => commit(e.currentTarget.value)}
      />
      {error ? <div class="field-error">{error}</div> : null}
    </>
  );
}

export function NumberInput(props: { value: number; min: number; max: number; step?: number; unit?: string; onSave: (v: number) => void }) {
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <input
        type="number"
        class="number"
        value={props.value}
        min={props.min}
        max={props.max}
        step={props.step ?? 1}
        onChange={(e) => {
          const n = e.currentTarget.valueAsNumber;
          if (!Number.isFinite(n) || n < props.min || n > props.max) {
            setError(`Between ${props.min} and ${props.max}`);
            return;
          }
          setError(null);
          if (n !== props.value) props.onSave(n);
        }}
      />
      {props.unit ? <span class="dim unit">{props.unit}</span> : null}
      {error ? <div class="field-error">{error}</div> : null}
    </>
  );
}
