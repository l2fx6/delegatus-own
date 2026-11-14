import path from "node:path";

type Language = "en" | "uk";
type Theme = "light" | "dark";
export interface EvidenceCoverage {
  kind: "full" | "partial";
  finalEvidence: boolean;
  states: string[];
  viewports: string[];
  languages: Language[];
  themes: Theme[];
}

/** Any explicit filter is diagnostic, even if it names the complete matrix. */
export function parseEvidenceSelection(env: Record<string, string | undefined>, catalog: {
  states: readonly string[];
  viewports: readonly { width: number; height: number }[];
}) {
  let partial = false;
  const list = <T extends string>(key: string, allowed: readonly T[]): T[] => {
    if (env[key] === undefined) return [...allowed];
    partial = true;
    const values = env[key]!.split(",").map(value => value.trim());
    if (values.some(value => !value || !allowed.includes(value as T))) {
      throw new Error(`${key}: choose comma-separated values from ${allowed.join(", ")}`);
    }
    return [...new Set(values)] as T[];
  };
  const states = list("LLV_CAPTURE_STATES", catalog.states);
  const viewports = list("LLV_CAPTURE_VIEWPORTS", catalog.viewports.map(size => `${size.width}x${size.height}`));
  const languages = list("LLV_CAPTURE_LANGUAGES", ["en", "uk"] as const);
  const themes = list("LLV_CAPTURE_THEMES", ["light", "dark"] as const);
  const coverage: EvidenceCoverage = { kind: partial ? "partial" : "full", finalEvidence: !partial, states, viewports, languages, themes };
  return {
    ...coverage, coverage,
    wantsAny: (group: readonly string[]) => group.some(state => states.includes(state)),
    wants: (state: string, viewport: string, language: Language, theme: Theme) => states.includes(state) && viewports.includes(viewport) && languages.includes(language) && themes.includes(theme),
    assertCaptured: (captured: readonly string[]) => {
      // An explicitly requested state must have a real frame. Conditional states
      // (for example a narrow board menu) cannot silently produce empty success.
      if (env.LLV_CAPTURE_STATES !== undefined) {
        const missing = states.filter(state => !captured.includes(state));
        if (missing.length) throw new Error(`Selected states produced no frames: ${missing.join(", ")}`);
      }
    },
  };
}

/** Partial runs cannot overwrite the record consumed as final evidence. */
export function evidenceRecordPath(coverage: EvidenceCoverage, canonical: string, diagnostic: string): string {
  if (coverage.kind === "full" && coverage.finalEvidence) return canonical;
  if (path.resolve(canonical) === path.resolve(diagnostic) || path.resolve(diagnostic).startsWith(path.resolve("evidence") + path.sep)) {
    throw new Error("Partial coverage must be written outside committed evidence records");
  }
  return diagnostic;
}
