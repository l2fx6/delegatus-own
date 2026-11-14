import { describe, expect, test } from "bun:test";
import { evidenceRecordPath, parseEvidenceSelection } from "./evidenceSelection";

const catalog = { states: ["empty", "saved"], viewports: [{ width: 1440, height: 900 }, { width: 390, height: 844 }] };
describe("diagnostic evidence selection", () => {
  test("no filters preserves the full campaign and final record", () => {
    const selection = parseEvidenceSelection({}, catalog);
    expect(selection.coverage).toEqual({ kind: "full", finalEvidence: true, states: ["empty", "saved"], viewports: ["1440x900", "390x844"], languages: ["en", "uk"], themes: ["light", "dark"] });
    expect(evidenceRecordPath(selection.coverage, "evidence/agents-ui/phone.json", "frames/partial.json")).toBe("evidence/agents-ui/phone.json");
    expect(selection.wants("saved", "390x844", "uk", "dark")).toBe(true);
  });
  test("lists trim, deduplicate and intersect all four dimensions", () => {
    const s = parseEvidenceSelection({ LLV_CAPTURE_STATES: " saved, saved ", LLV_CAPTURE_VIEWPORTS: "390x844", LLV_CAPTURE_LANGUAGES: "uk", LLV_CAPTURE_THEMES: "dark" }, catalog);
    expect(s.coverage).toEqual({ kind: "partial", finalEvidence: false, states: ["saved"], viewports: ["390x844"], languages: ["uk"], themes: ["dark"] });
    expect(s.wantsAny(["empty"])).toBe(false);
    expect(s.wantsAny(["empty", "saved"])).toBe(true);
    expect(s.wants("saved", "390x844", "uk", "dark")).toBe(true);
    for (const args of [["empty", "390x844", "uk", "dark"], ["saved", "1440x900", "uk", "dark"], ["saved", "390x844", "en", "dark"], ["saved", "390x844", "uk", "light"]] as const) expect(s.wants(args[0], args[1], args[2], args[3])).toBe(false);
    expect(() => s.assertCaptured(["empty"])).toThrow("saved");
    s.assertCaptured(["saved"]);
  });
  for (const [key, value] of [["LLV_CAPTURE_STATES", "typo"], ["LLV_CAPTURE_VIEWPORTS", "1440"], ["LLV_CAPTURE_LANGUAGES", "fr"], ["LLV_CAPTURE_THEMES", "sepia"], ["LLV_CAPTURE_STATES", ""], ["LLV_CAPTURE_THEMES", "light,"], ["LLV_CAPTURE_STATES", "empty,,saved"]]) {
    test(`invalid ${key}=${value} refuses before capture`, () => expect(() => parseEvidenceSelection({ [key!]: value }, catalog)).toThrow(key!));
  }
  test("each filter alone, including the whole list, forces partial coverage through JSON round trip", () => {
    for (const env of [{ LLV_CAPTURE_STATES: "empty,saved" }, { LLV_CAPTURE_VIEWPORTS: "1440x900,390x844" }, { LLV_CAPTURE_LANGUAGES: "en,uk" }, { LLV_CAPTURE_THEMES: "light,dark" }]) {
      const coverage = JSON.parse(JSON.stringify(parseEvidenceSelection(env, catalog).coverage));
      expect(coverage.kind).toBe("partial");
      expect(coverage.finalEvidence).toBe(false);
      expect(evidenceRecordPath(coverage, "evidence/agents-ui/phone.json", "frames/partial.json")).toBe("frames/partial.json");
      expect(() => evidenceRecordPath(coverage, "evidence/agents-ui/phone.json", "evidence/agents-ui/partial.json")).toThrow("Partial coverage");
      expect(() => evidenceRecordPath(coverage, "frames/partial.json", "frames/partial.json")).toThrow("Partial coverage");
    }
  });
});
