# Private repositories without rulesets

The Merge runner reads required checks in `src/lib/forge/autoMerge.ts`,
in `requiredContexts()`. It first reads classic protection from
`GET /repos/{owner}/{repo}/branches/{branch}`, then reads active rulesets with
`GET /repos/{owner}/{repo}/rules/branches/{branch}`. The second call is the
plan-gated feature in the recorded 2026-11-12 merge failure. The runner does
not call the branch-protection configuration endpoint or list rulesets.

GitHub Docs, “About rulesets”, under “Who can use this feature?” (checked
2026-11-14), documents rulesets for public repositories on Free and for
private repositories on Pro, Team and Enterprise Cloud. Its REST reference,
“Get rules for a branch”, identifies the second endpoint as the reader of
all active rules, including inherited rulesets.

The recorded CLI diagnostic was:

```text
gh: Upgrade to GitHub Pro or make this repository public to enable this feature. (HTTP 403)
```

Only this diagnostic from the active-rules read means ruleset data is
unavailable. Classic requirements still apply. Other failures, including
permission refusals, bad credentials and rate limits, retain their existing
handling. The same diagnostic on another endpoint is still a read failure.
The fallback uses the existing bounded repository-facts cache lifetime, so
newly available rules are read again after expiry.

The local gate is independent of this discovery. `runRepositoryGate()` in
`src/lib/forge/mergeGate.ts` runs `scripts/merge-pr.ts --dry-run --expect-head`.
That script runs `scripts/local-gate.ts pre-merge` on the expected head. Only
after a gate pass does the runner dispatch a merge with `--match-head-commit`.

Regression coverage in `src/lib/forge/autoMerge.test.ts` replays the recorded
diagnostic with fake GitHub responses and checks gate pass/refusal behavior.
`src/lib/forge/mergeGate.test.ts` exercises the real merge script and gate
subprocess with offline forge ports and a small local-gate fixture. Neither
test calls the live repository API.
