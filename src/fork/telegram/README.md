# Telegram media reports

Set `LLV_TELEGRAM_REPORT_BOT` in the private MCP runtime environment to the
expected bot username. Media attachments require a matching text receipt;
missing configuration or a mismatching bot leaves the report text-only.

`build:mcp` packages the optional hook and the existing board capture case in
`dist/telegram`. The capture requires a locally available Chromium or Chrome.
It permits only GET requests to the configured loopback Viewer origin and
rejects redirects before following them. Removing the optional artifacts keeps
text report delivery available.

Each eligible report currently attaches one board PNG. Video and before/after
capture, and Telegram commands and task control, remain deferred.
