// Registry of site modules. To add a site: create modules/<site>/ and add it to the list.
// "default" stays last: it takes every download the others don't claim.
import type { Settings } from "../shared/settings";
import { datanodesModule } from "./datanodes/module";
import { defaultModule } from "./default/module";
import type { ModuleSettings, SiteModule } from "./types";

export const MODULES: SiteModule[] = [datanodesModule as unknown as SiteModule, defaultModule];

/** Modules with pages (everything but "default") */
export const SITE_MODULES = MODULES.filter((m) => m.pageMatches.length > 0);

export function getModule(id: string): SiteModule | undefined {
  return MODULES.find((m) => m.id === id);
}

/** Settings of a module: stored values over the module's defaults (wrong types are ignored). */
export function getModuleSettings<S extends ModuleSettings = ModuleSettings>(s: Settings, id: string): S {
  const defaults = (getModule(id)?.defaults ?? defaultModule.defaults) as unknown as Record<string, unknown>;
  const stored = (s.modules[id] ?? {}) as Record<string, unknown>;
  const out: Record<string, unknown> = { ...defaults };
  for (const [k, v] of Object.entries(stored)) {
    if (k in defaults && typeof v === typeof defaults[k]) out[k] = v;
  }
  return out as unknown as S;
}

/** Module whose page this is, if any */
export function moduleOfPage(url: string | null | undefined): SiteModule | undefined {
  return SITE_MODULES.find((m) => m.isPage(url));
}
