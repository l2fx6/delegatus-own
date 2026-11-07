# Telegram reports and topic commands

`LLV_TELEGRAM_COMMANDS=0` disables all command hooks. They are enabled by
default when the optional module is present. Set this in the private Viewer
and connector runtime environment, including relay workers. Removing
`src/fork/telegram/` and its `dist/telegram/` artifacts also restores ordinary
Delegatus behavior; there is no static core import of the fork. Disabling the
module restores the existing report-reply and owner-relay handling.

The existing Bot API poller and paired owner-relay intake answer `/tasks`,
`/status`, `/board` and `/help` before any agent launch or seat delivery.
Commands accept no arguments. Telegram's `/command@bot` form is accepted only
for the receiving bot (the configured report bot for paired relay requests).
Supported commands addressed to another bot, unauthorized messages, ambiguous
topics and unmapped topics are consumed without a reply or an owner relay.
Ordinary messages retain their existing routing. No new poller or webhook is
registered.

Local updates require the active team owner's linked Telegram identity, or the
existing decision-form paired owner when there is no team owner record. An
unlinked or revoked team owner never falls back to the pairing. Both paths use
the numeric Telegram user id, never a username or the first incoming sender.
Messages must be ordinary unedited, unforwarded human messages in a forum topic. Relay requests
require the existing verified owner-tier check and the service's validated
owner-delivery chat and topic. Both resolve the current project report
destination, including inherited workspace settings and the step-1 topic map:
Delegatus-own → 2, Rings-sand-puzzle → 4, Rings-sand-editor-tool → 6.
A topic number alone never grants access in another chat. Conflicting project
mappings answer nothing. Authorization and destination are checked again after
asynchronous reads and capture.

Replies use the operator's `en`/`uk` preference, plain text, at most twelve task
titles and 2400 UTF-16 units. Titles pass the existing public-report privacy
detectors and known account, team, chat-author and local-name lists before
truncation. No task ids, details, account data or paths are included.
`/status` counts running/provisioning lanes, lanes waiting for a decision or
review, and live agents from the bounded liveness catalog. Incomplete agent
coverage is shown as unavailable.

`/board` reuses the step-1 capture and media sender. Command captures crop to
the board and expose only privacy-checked task labels; other text and media
are hidden. Missing Chrome, absent media artifacts, send refusals and capture
failures fall back to the compact task list. The existing bot allowlist,
file checks and durable send receipts still apply. Text and photo keys are
stable per incoming message; an uncertain send is never retried with a new key.

Set `LLV_TELEGRAM_REPORT_BOT` in the private MCP runtime environment to the
expected bot username. Media attachments require a matching text receipt;
missing configuration or a mismatching bot leaves the report text-only.

`build:mcp` packages the optional hook and the existing board capture case in
`dist/telegram`. The capture requires a locally available Chromium or Chrome.
It permits only GET requests to the configured loopback Viewer origin and
rejects redirects before following them. Removing the optional artifacts keeps
text report delivery available.

Each eligible report currently attaches one board PNG. Video, before/after
capture, task creation, decisions and task control remain deferred.
