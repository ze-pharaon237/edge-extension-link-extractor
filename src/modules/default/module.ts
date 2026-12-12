// Module "default": every download that no other module claims.
import type { SiteModule } from "../types";

export const defaultModule: SiteModule = {
  id: "default",
  name: "Default",
  description: "Downloads from sites without their own module.",
  defaults: {
    enabled: true,
    onDownload: "ignore", // Edge downloads normally unless told otherwise
    autoClick: false, // no effect: nothing to click on unknown sites
    closeTabAfterCapture: false, // no effect: the tab of an unknown download isn't tracked
  },
  commonFields: ["enabled", "onDownload"],
  pageMatches: [],
  isPage: () => false,
  isDownload: () => true,
};
