// Options page: side menu + one section at a time, selected by the URL hash (#general, #downloader…).
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { createLogger, keepLog } from "../shared/log";
import { useSettings } from "../ui/useSettings";
import {
  AboutSection,
  DownloaderSection,
  GeneralSection,
  type SectionProps,
} from "./sections";
import { FiltersSection } from "./filters";
import { ModulesSection } from "./modules";
import { NotificationsSection } from "./notifications";
import { HistorySection } from "./history";
import { BackupSection, LogSection, PermissionsSection } from "./tools";

keepLog("options");

const log = createLogger("options");

const SECTIONS: { id: string; title: string; render: (p: SectionProps) => ComponentChildren }[] = [
  { id: "general", title: "General", render: (p) => <GeneralSection {...p} /> },
  { id: "notifications", title: "Notifications", render: (p) => <NotificationsSection {...p} /> },
  { id: "downloader", title: "Downloader", render: (p) => <DownloaderSection {...p} /> },
  { id: "filters", title: "Filters", render: (p) => <FiltersSection {...p} /> },
  { id: "modules", title: "Modules", render: (p) => <ModulesSection {...p} /> },
  { id: "history", title: "History", render: (p) => <HistorySection {...p} /> },
  { id: "log", title: "Log", render: (p) => <LogSection {...p} /> },
  { id: "backup", title: "Import / export", render: (p) => <BackupSection {...p} /> },
  { id: "permissions", title: "Permissions", render: () => <PermissionsSection /> },
  { id: "about", title: "About", render: () => <AboutSection /> },
];

function currentSection(): string {
  const id = location.hash.slice(1);
  return SECTIONS.some((s) => s.id === id) ? id : "general";
}

function Options() {
  const [settings, update] = useSettings();
  const [section, setSection] = useState(currentSection);

  useEffect(() => {
    const onHash = () => setSection(currentSection());
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, []);

  const active = SECTIONS.find((s) => s.id === section)!;

  return (
    <div class="layout">
      <nav>
        <div class="brand">
          NgBlays <span class="dim">Link Extractor</span>
        </div>
        {SECTIONS.map((s) => (
          <a href={`#${s.id}`} class={s.id === section ? "active" : ""}>
            {s.title}
          </a>
        ))}
      </nav>
      <main>
        <h2>{active.title}</h2>
        {settings ? active.render({ s: settings, update }) : <p class="dim">Loading…</p>}
      </main>
    </div>
  );
}

log.info("options page opened");
render(<Options />, document.getElementById("app")!);
