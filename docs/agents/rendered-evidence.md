# Rendered evidence: call the driver that exists, do not write a new one

A rendered surface is part of correctness, so new UI work still owes rendered
evidence. What it does not owe is a new one-shot driver: #1761 deleted about
22 000 lines of per-issue capture scripts and browser drivers that no workflow
ran and no second issue reused. There is exactly one driver of each kind, and
an issue adds a case to it:

- board geometry in a real browser — `scripts/capture-board-geometry.ts`
- run directories — `scripts/capture-directory.ts`
- the kanban board — `src/components/kanban/kanbanBoard.browser.test.tsx`, one
  `describe` block per issue over `issue1695Evidence.fixture.tsx`, gated by
  `LLV_KANBAN_BROWSER_TEST=1` plus `CHROME_BIN`
- the phone — `src/components/mobile/issue1671Evidence.browser.test.tsx`, gated
  by `LLV_SWIPE_BROWSER_TEST=1`

The committed `evidence/**/*.json` files are the record and stay, including the
ones whose driver is gone. Do not name a new file after your issue number; a
driver whose only caller is the issue that wrote it is dead the day it merges.

A visual critic frames product screens through the kanban board driver
(`src/components/kanban/kanbanBoard.browser.test.tsx`), the conversation-window
driver (`src/components/conversation/conversationWindow.browser.test.tsx`), the
phone driver (`src/components/mobile/issue1671Evidence.browser.test.tsx`) and the
board geometry capture (`scripts/capture-board-geometry.ts`). Run them in
isolated state: a private HOME, TMPDIR and state directory, the Viewer control
URL on a closed port, a short Chrome TMPDIR. This product ships in en and uk,
light and dark.

## Iterate on a selected state

Use a diagnostic selection while adjusting a surface, then run the full case
once on the final source head. An unfiltered agents case still runs its entire
campaign. No new driver is needed.

Both agents cases accept these environment variables, as comma-separated lists:

| Variable | Values |
| --- | --- |
| `LLV_CAPTURE_STATES` | Exact frame names in `src/test-helpers/agentsCaptureStates.ts`, such as `K6-unchanged`, `M4-edit-refused`, or `K4-filter-empty` |
| `LLV_CAPTURE_VIEWPORTS` | Desktop: `1440x900,1280x800,1000x700,768x900`; phone: `390x844` |
| `LLV_CAPTURE_LANGUAGES` | `en,uk` |
| `LLV_CAPTURE_THEMES` | `light,dark` |

Omitted dimensions retain the full list. Empty lists, misspellings and unknown
values fail. Setting any filter, even to every value, declares **partial**
coverage with `coverage.kind: "partial"` and `coverage.finalEvidence: false`.
Output includes the selection and the actual frame readings. A named state that
produces no frame fails, including an incompatible viewport or theme. Creation
frames on desktop exist at 1440×900/light in each language; the lifecycle frame
exists at 1440×900/light/en. The board-menu frame name depends on the rendered
trigger; a conditional name such as `N2-board-more` may be absent from the supported viewport matrix. These
special cases retain their original prerequisites.

For desktop, run the existing agents case against an isolated production build:

```sh
LLV_CAPTURE_STATES=K6-unchanged LLV_CAPTURE_VIEWPORTS=1440x900 \
LLV_CAPTURE_LANGUAGES=en LLV_CAPTURE_THEMES=light \
BOARD_CAPTURE_CASE=agents bun scripts/capture-board-geometry.ts
```

For phone, select the existing test case as well as its state:

```sh
LLV_CAPTURE_STATES=K6-unchanged LLV_CAPTURE_VIEWPORTS=390x844 \
LLV_CAPTURE_LANGUAGES=en LLV_CAPTURE_THEMES=light \
LLV_SWIPE_BROWSER_TEST=1 CHROME_BIN="$CHROME_BIN" \
bun test src/components/mobile/issue1671Evidence.browser.test.tsx -t 'agents on the phone'
```

Run these through `scripts/gate-slot.sh`, from a scratch export with fresh
`HOME`, `XDG_CONFIG_HOME`, `TMPDIR` and `LLV_STATE_DIR`, a closed Viewer control
URL, and frames under `LLV_EVIDENCE_DIR`. Desktop copies frames and its marked
`agents-desktop.json` to `$LLV_EVIDENCE_DIR/agents-desktop` by default
(`AGENTS_RENDER_DIR` overrides it). Phone defaults to
`$LLV_EVIDENCE_DIR/agents-phone` (`LLV_AGENTS_PHONE_OUT` overrides it).
Its selected record is `agents-phone.partial.json` beside the frames; it cannot
overwrite `evidence/agents-ui/phone.json`. Desktop records always carry their
coverage marker, including when copied into the committed evidence tree.
Full phone runs also save `agents-phone.json` beside the frames, so removing
the scratch export preserves the readings and coverage record.
Never promote a partial record as final evidence. Clear all four filters for
the final campaign and review every required state, size, language and theme.

Selection skips unrelated interaction groups and screenshots. Within a needed
group it retains the real interaction sequence, scrolls, assertions and failure
checks. Selecting a later result still performs the additions or saves that
produce it; selecting a conflict still creates the competing write. A selected
run can therefore report a prerequisite failure as well as a selected-frame
failure. Desktop Keeper fixtures are seeded for the whole matrix even during a
selected run, so the rail and shelf data match the full campaign.

For board work, select an existing `describe`/test with Bun's `-t` option in
`src/components/kanban/kanbanBoard.browser.test.tsx`. The new-agent case already
supports `NEW_AGENT_ONLY='views=desktop-1440;langs=en;schemes=light;passes=header'`
with `-t 'creating a new agent'`. Views are `desktop-1440`, `desktop-1000`,
`phone-390`; passes include `header`, `task-card`, `image`, `refused`, `handoff`,
`handoff-lost`, `signed-out`, `copilot`, `image-only`. A pass walks its interaction
sequence. That diagnostic selection already refuses to write the canonical
`evidence/new-agent-redesign/built.json`; unset `NEW_AGENT_ONLY` for final
coverage. Other board cases have their own filters, for example
`LLV_BOARD_WIDTH`, `LLV_BOARD_LOCALE`, `LLV_BOARD_THEME` for `-t 'board columns: ready to merge'`.
Case selection is not a substitute for the full required matrix within a case.

## Selection timing (2026-11-14)

Measured the final driver source at `03854d17a` in one scratch export, with
three selected/full pairs per driver. Every run started with fresh `HOME`,
`XDG_CONFIG_HOME`, `TMPDIR` and `LLV_STATE_DIR` and the same existing agents
fixture corpus. Desktop seeded every Keeper in both modes. Runs were sequential
through `scripts/gate-slot.sh --record`, with the Viewer control URL closed.
Frames and their coverage records remain under
`$LLV_EVIDENCE_DIR/verified-<driver>-<mode>-<run>`.

The selected state was `K6-unchanged`, English/light, at 1440×900 on desktop
and 390×844 on phone. Full runs unset all four `LLV_CAPTURE_*` filters. Commands
were the desktop and phone commands above. The monotonic interval starts at
driver launch and ends after exit and record validation; it excludes gate
admission and the shared production build. This measures diagnostic iteration,
not total lane time. The machine was shared: Linux, Bun 1.4.4, Chrome for Testing
151.0.7922.34, a 6 GiB effective stage cap.

| Driver | Mode | Run 1 (s) | Run 2 (s) | Run 3 (s) | Median (s) | Frames/run |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| desktop | selected | 52.647 | 51.859 | 51.094 | 51.859 | 1 |
| desktop | full | 764.138 | 768.434 | 764.853 | 764.853 | 1125 |
| phone | selected | 6.654 | 6.449 | 6.555 | 6.555 | 1 |
| phone | full | 65.914 | 64.503 | 64.540 | 64.540 | 232 |

The ratio of full to selected medians is **14.75× desktop** and **9.85× phone**.
All twelve runs exited zero with no recorded failures; repeated runs had the
same frame-name matrix. Reviewed the selected frames and the complete campaign
contact sheets. Raw timings, source digests, commands, dimensions and artifact
locations are in `evidence/screenshot-driver-selection/measurement.json`.
That benchmark record declares `finalEvidence: false`; the selected UI records
also declare partial coverage.

The reused production bundle was built only in the scratch export, with a
2560 MiB heap, one build CPU, webpack parallelism 1, cache disabled, and Next's
memory optimizations/build worker enabled. Static type analysis was skipped for
that driver-only build. These build settings changed no product configuration
and were identical for every desktop timing.

Focused verification, with fresh isolated state through the gate wrapper:
`bun test src/test-helpers/evidenceSelection.test.ts` — 11 passed, zero failed.
In scratch copies, disabling the partial marker caused three failures and
disabling canonical-record protection caused two; both mutations were restored.
The browser checks were the existing agents cases above, each run three times
selected and three times full. Keep using selected runs for iteration and clear
the filters for the final campaign on the final source head.
