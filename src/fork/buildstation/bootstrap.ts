import { registerPalettePage } from "../palette/pages";
import { registerRailHeaderWidget } from "../slots/railHeader";
import { settingsContributions } from "../slots/settings";
import { BuildStationBadge } from "./BuildStationBadge";
import { BuildStationRow } from "./BuildStationRow";
import { startKeySync } from "./client";
import { buildStationPage } from "./palettePage";

/** One optional mount owns every contribution; its disposer removes all of them. */
export function registerBuildStation(): () => void {
  /* Learns whether the server holds a key, and moves one an earlier build kept in the browser. */
  if (typeof window !== "undefined") void startKeySync().catch(() => undefined);
  const dispose = [
    registerPalettePage(buildStationPage),
    registerRailHeaderWidget("buildstation", BuildStationBadge),
    settingsContributions.add({ id: "buildstation", Component: BuildStationRow }),
  ];
  return () => { for (const off of dispose) off(); };
}
