// "Filters" section: excluded files, excluded sites, included sites, and a test box.
import { useState } from "preact/hooks";
import { checkFilters } from "../background/filters";
import { createLogger } from "../shared/log";
import { normalizePattern, parsePattern, type PatternKind } from "../shared/patterns";
import type { Settings } from "../shared/settings";
import { Field } from "../ui/components";
import type { SectionProps } from "./sections";

const log = createLogger("options");

type ListKey = keyof Settings["filters"];

function PatternList(props: { values: string[]; kind: PatternKind; placeholder: string; onSave: (list: string[]) => void }) {
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);

  const add = () => {
    const p = normalizePattern(draft, props.kind);
    const r = parsePattern(p, props.kind);
    if (!r.ok) return setError(r.error);
    if (props.values.includes(p)) return setError("Already in the list");
    setError(null);
    setDraft("");
    log.info(`filter added: ${p}`);
    props.onSave([...props.values, p]);
  };

  const remove = (p: string) => {
    log.info(`filter removed: ${p}`);
    props.onSave(props.values.filter((x) => x !== p));
  };

  return (
    <div>
      {props.values.length === 0 ? <div class="dim">Empty</div> : null}
      <ul class="pattern-list">
        {props.values.map((p) => {
          const r = parsePattern(p, props.kind);
          return (
            <li key={p}>
              <code>{p}</code>
              {r.ok ? null : <span class="error"> {r.error}</span>}
              <button class="icon" title="Remove" onClick={() => remove(p)}>
                ×
              </button>
            </li>
          );
        })}
      </ul>
      <div class="row">
        <input
          type="text"
          class="wide"
          value={draft}
          placeholder={props.placeholder}
          spellcheck={false}
          onInput={(e) => {
            setDraft(e.currentTarget.value);
            setError(null);
          }}
          onKeyDown={(e) => e.key === "Enter" && add()}
        />
        <button onClick={add} disabled={!draft.trim()}>
          Add
        </button>
      </div>
      {error ? <div class="field-error">{error}</div> : null}
    </div>
  );
}

function FilterTest({ s }: { s: Settings }) {
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const result = url.trim()
    ? checkFilters(s, { pageUrl: url.trim(), downloadUrl: url.trim(), fileName: name.trim() || null, size: null })
    : null;
  return (
    <Field label="Test" help="Checks a site and a file name against the filters above (the minimum size is not tested here).">
      <div class="row">
        <input type="text" class="wide" placeholder="Page URL, e.g. https://example.com/file" value={url} onInput={(e) => setUrl(e.currentTarget.value)} />
        <input type="text" class="wide" placeholder="File name, e.g. movie.mkv" value={name} onInput={(e) => setName(e.currentTarget.value)} />
      </div>
      {result ? (
        <div style={{ marginTop: "6px" }}>
          {result.pass ? (
            <span class="ok">Passes the filters (site: {result.site || "?"})</span>
          ) : (
            <span class="error">Left to Edge: {result.reason}</span>
          )}
        </div>
      ) : null}
    </Field>
  );
}

export function FiltersSection({ s, update }: SectionProps) {
  const save = (key: ListKey) => (list: string[]) => update((x) => void (x.filters[key] = list));
  const syntax = (
    <>
      Glob (<code>*</code> any characters, <code>?</code> one character). Case-insensitive.
    </>
  );
  return (
    <>
      <p class="dim">
        Downloads that don't pass the filters are left to Edge. Checked in this order: excluded sites, included sites,
        excluded files, minimum size (General). Manual sends skip the filters.
      </p>
      <Field label="Excluded files" help={<>Compared with the file name. {syntax}</>}>
        <PatternList kind="file" values={s.filters.excludedFiles} placeholder="*.torrent" onSave={save("excludedFiles")} />
      </Field>
      <Field
        label="Excluded sites"
        help={
          <>
            Compared with the host of the page the download comes from. <code>example.com</code> also covers its subdomains;{" "}
            <code>*.example.com</code> only the subdomains. A pasted URL is reduced to its host.
          </>
        }
      >
        <PatternList kind="host" values={s.filters.excludedSites} placeholder="example.com" onSave={save("excludedSites")} />
      </Field>
      <Field label="Included sites" help="Empty = every site. Otherwise only these sites are handled. Exclusion wins.">
        <PatternList kind="host" values={s.filters.includedSites} placeholder="datanodes.to" onSave={save("includedSites")} />
      </Field>
      <FilterTest s={s} />
    </>
  );
}
