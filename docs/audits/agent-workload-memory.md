# Automatic memory for merge and screenshot work

## Acceptance step 1: measured baseline

The pinned 2026-11-13/14 requirement permits more RAM for work blocking
harness development. This investigation starts from `d16084b1`, which already
carries explicit stage memory overrides through replacement launches.

Read-only observations at 2026-11-14 12:15 UTC, inside the stage namespace:

| Observation | Value |
| --- | ---: |
| Linux `MemTotal` (`/proc/meminfo`) | 20,974,882,816 bytes = 19.534 GiB |
| Linux `MemAvailable` at this sample | 15.173 GiB |
| Default reserve | 4 GiB |
| Shared agent budget | 16,679,915,520 bytes = 15.534 GiB |
| Actual `delegatus-agents.slice/memory.max` | 16,679,915,520 bytes |
| This stage's scope `memory.max` | 4,294,967,296 bytes = 4 GiB |
| Gate service's default requested ceiling | 14 GiB |

The four installation cap/reserve environment variables (both prefixes) were
unset. The operator's physical-machine figure is 32 GB; the planner correctly
uses the RAM Linux exposes rather than that larger figure.

The existing automatic calculation is `agentMemoryCeiling` in
`src/lib/runtime/agentMemory.ts:31`. With total T, reserve R is
`max(4 GiB, ceil(0.15*T/GiB)*GiB)`, and shared budget B is
`max(1 GiB, T-R)`. For N live agents, the ordinary ceiling is
`max(lo, min(max(B/2, lo), floor(2*B/N/(0.5 GiB))*(0.5 GiB)))`,
where `lo=min(4 GiB, B)`. On this Linux budget it reaches the 4 GiB floor at
N=7 and above. The scopes remain under the same shared slice; ceilings are
limits, not independent reservations. The existing aggregate watchdog budget
also remains unchanged on platforms using that mechanism.

## Chosen default and scope

Use 8 GiB for merger and visual-critic roles, Builders with `domain=frontend`
or `mode=prototype|merge-resolve`, and any role explicitly marked with
`role.params.workload=merge-gate|browser-screenshots`. Workload selection uses
the existing validated, durable role parameters. It never interprets task prose.
For example, a general Builder running screenshot-driver campaigns or a
Reviewer running the merge gate can declare the corresponding workload.
Omission or `workload=standard` adds no workload override; the role and its
other parameters still apply. General and docs Builders and ordinary
Reviewers, Verifiers, seats and other roles keep their existing formula.

The pinned incident evidence is a merger type check killed with exit 137 at
4 GiB and successful after an explicit 8 GiB stage cap; screenshot Builders
killed at both 4 and 5 GiB; and a Reviewer killed while running gate tests.
Thus 8 GiB is the demonstrated successful merger cap and a conservative
starting ceiling above both failed screenshot caps. It is not a measured
claim that every screenshot campaign fits. The earlier gate-service experiment
also recorded a 7.5 GiB type-check peak, including page cache
(`docs/design/agent-signal-sandbox.md#gate-service-entry-2026-10-21`).

Eight GiB leaves 7.534 GiB inside the observed agent budget and the separate
4 GiB reserve outside it. Concurrent agent ceilings can sum above B, as before;
the unchanged parent `MemoryMax=B` caps their combined actual use. Every
workload default is clamped to B, including small machines and custom reserves.
Explicit installation, project, role/variant and stage choices all still win,
including choices below 8 GiB. The receipt records automatic source, requested
bytes, effective bytes and any budget clamping. Previews and OOM recovery use
the same selector as process launches; retries require the new cap's headroom.

## Why the gate inherits the agent cap

The gate prefers its own user service. `scripts/gate-slot.sh:95` documents the
fallback, and its `run` function probes `systemctl --user show-environment`.
When that fails inside a verified signal domain it selects `owned-runner.ts
--namespace`, which runs a bounded leaf under the agent's scope. A requested
14 GiB child limit cannot raise a 4 GiB ancestor limit. Both wrappers announce
this fallback; it is expected behavior, not a missing cap propagation fix.

The read-only probe found both runtime-directory bus sockets present.
`systemctl --user show-environment` answered exit 1, `Failed to connect to bus:
No data available`. Connecting with an AF_UNIX socket and sending D-Bus
`AUTH EXTERNAL` succeeded on both the user bus and systemd's private socket.
`getsockopt(SOL_SOCKET, SO_PEERCRED)` reported peer PID 0 on both, with the
expected local UID/GID. The bus and manager are outside the agent's PID
namespace, so their peer PID is not visible to its caller. This points to
namespace peer-credential discovery, rather than missing sockets or a stopped
manager, as the cause of the systemd client failure. The same nested-systemd
failure is recorded in `docs/design/agent-signal-sandbox.md:90`.

Restoring manager access would require a separately designed cross-namespace
service admission path. It is not a small environment correction, and this
change retains the deliberately supported bounded fallback rather than altering
signal isolation. No runtime-host, gate wrapper, systemd scope or process is
changed by the investigation or its tests.

Decision continuation (2026-11-14): retain the documented bounded fallback
with the 8 GiB workload defaults. Cross-namespace service admission is deferred
to separate work; the evidence for that boundary is the successful socket
authentication with `SO_PEERCRED` peer PID 0 across the PID namespace. This
change does not attempt to restore independent gate-service admission.

## Paths and verification

The default enters `agentMemoryScopes` in
`src/lib/runtime/agentMemorySettings.ts`, below explicit settings in
`agentMemoryCeiling`. Its producers and consumers are:

- Role parameter validation and the existing role registry expose the bounded
  workload selector to pipeline stages and direct role spawns.
- `pipelineStageRuntimeProfile` copies role params to `agentMemoryRoleParams`;
  stage launch and replacement paths already carry that profile after #64.
- Direct spawn profiles copy resolved role params. Resume successors preserve
  omitted selectors in `mergeResumeLaunchProfile`; migrations retain profiles.
- `structuredHostCell` resolves the profile on each fresh process launch;
  setup execution uses the same scopes. Headless role launches continue to
  select by their role; their existing API supplies no workload parameters.
- Pipeline previews and OOM headroom call the same scope resolver. Existing
  receipt normalization accepts automatic requested bytes without a schema
  change. Reconnecting a live process retains its existing scope.

Focused tests cover role/workload selection, unchanged ordinary roles,
installation/project/role/stage precedence, invalid selectors and caps, small
budgets, resume/restart persistence and retry headroom. Systemd operations use
fakes; no test acts on the machine's scopes or unrelated processes.

From the final scratch export, through the installed `scripts/gate-slot.sh`
with `--record` and one `wait_for_check`, and fresh HOME, XDG_CONFIG_HOME,
TMPDIR and LLV_STATE_DIR, the test command was:

```sh
bun run test src/lib/runtime/agentMemory.test.ts src/lib/runtime/agentMemorySettings.test.ts src/lib/roles/registry.test.ts
```

Result: **99 pass, 0 fail**, 737 assertions, 1.53 seconds of test execution.
The same three files on the pinned base passed **94 tests, 0 failures**.
Disabling the automatic workload request in scratch made three new behavioral
tests fail (ceiling precedence/clamping, generated scope cap and restart/retry
headroom); restoring the file returned the export to the verified sources.
The gate log also reproduced the announced 4 GiB ancestor / 14 GiB gate
fallback. No full suite, type check, build or screenshot campaign was run.
