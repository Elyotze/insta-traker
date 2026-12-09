# Security

## Model

- **Local data only.** Everything is stored in `chrome.storage.local`. No server, no telemetry.
  The only copy outside the extension is the optional backup written to `Downloads/Traker`.
- **No credentials handled.** Requests run in an instagram.com tab with the session you already have open;
  Traker never reads or stores passwords, cookies or tokens.
- **Minimal permissions.** Access is limited to `www.instagram.com` and Instagram's image CDNs.
  No resource is exposed to websites (no `web_accessible_resources`), and no external connection is accepted.
- **Privilege separation.** Only extension pages (dashboard, popup) can trigger actions (scans, follow / unfollow,
  deletion, backup). Scripts injected into instagram.com can only use three read or capture commands, which are
  validated and rate-limited.
- **Strict CSP** on extension pages: local scripts only, images restricted to Instagram's CDNs and local copies.
- **Safe rendering.** Any content coming from Instagram or from an imported file is escaped before display;
  the badge shown on instagram.com lives in a Shadow DOM and only uses `textContent`.
- **Validated imports.** Backups and Instagram exports are filtered by key and shape; CSV exports neutralise
  spreadsheet formulas.
- **Guarded actions.** Follow / unfollow go through Instagram's own client, one at a time, spaced out, capped at
  40 per hour, with a two-click confirmation.

## Reporting a vulnerability

Please do not open a public issue. Use **Security → Report a vulnerability** on this repository.
