# ADR 0003 — An agent's id is a project-like key

- Status: accepted
- Date: 2026-11-12
- Design: `docs/design/agents-entity.md` §3.3 (option K1), lane 1a of §10

## Context

An Agent is a stored, user-created specialist with its own chats, allowed
accounts, memory and cost. Every one of those already exists for projects and
is keyed by the project key a conversation carries: the catalog and the
sidebar group by it, needs-you counts and search scope by it, account
bindings fence by it, role memory scopes by it and cost is attributed by it.
Project keys are derived from where a conversation runs (`repo-<hash>`,
`dir-<hash>`), may move (succession, forge renames) and are joined by aliases.

An agent's own runs need a key too. Giving them none leaves them unresolved;
pooling all agents under one key makes bindings, memory and counts per "all
agents". The key gets persisted widely (conversation ownership, bindings,
memory scopes, receipts), so the choice is hard to reverse.

## Decision

**An agent's id, `agent-<32 hex>`, is carried wherever a project key goes.**
It is minted at random when the agent is created and never derived from a
path or a name, so renaming moves nothing.

Rules that travel with it:

1. **It is not a project id.** `isCanonicalProjectId` stays `repo-`/`dir-`
   only; `isAgentProjectKey` names the agent shape and `isDurableProjectKey`
   covers both for callers that only ask "is this key final?".
2. **It never moves.** `canonicalProject` resolves it to itself; no alias is
   recorded with an agent key on either side, and an alias read from disk that
   names one is ignored, so no project resolves into an agent and no agent
   into a project. It has no succession and no forge rename.
3. **It groups by path.** The agent home `<state>/agents/agent-<id>/home` is
   recognized by a pure path recognizer in `projectInfoFromCwd`, so an
   agent's chats group under its key live or after the home is deleted
   (AGENTS.md, worktree grouping). The chat's explicit project ownership is the
   same key.
4. **It is never a project name.** Project-name resolution does not index an
   agent's name, so an agent named like a project cannot take or split that
   name; the exact key still resolves to itself. The files catalog keeps an
   agent's group apart, like a directory group, and never folds it into a
   repository by display name. Seats are refused for it.
5. **Only the agent's launcher uses it.** A spawn naming an agent key as its
   project, or starting in an agent home, is refused unless the in-process
   agent seam made it.

## Consequences

- Allowed accounts, the needs-you count, search scope, memory scope
  (`project:agent-<id>`) and cost need no new code path; each consumer only
  has to tell an agent key from a project key where the shape matters.
- A UI that lists projects must route `agent-` keys to the Agents section
  (lane 1b); until then an agent's chats show as a row of their own named
  after the agent, never inside a project.
- Deleting an agent keeps a tombstone record, so its runs keep grouping under
  its key, labelled "Deleted agent".
- Reverting means re-keying every record that carries an `agent-` key; the
  key shape is distinct, so they can be found by pattern.
