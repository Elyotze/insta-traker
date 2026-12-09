<p align="center">
  <img src="icons/icon128.png" width="72" alt="Traker">
</p>

<h1 align="center">Traker</h1>

<p align="center">
  A Chrome extension to track your Instagram followers — new followers, unfollows, mutuals and history.<br>
  100% local: no data ever leaves your browser.
</p>

<p align="center">
  <a href="https://github.com/Elyotze/traker/actions/workflows/ci.yml"><img src="https://github.com/Elyotze/traker/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <img src="https://img.shields.io/badge/Manifest-V3-111" alt="Manifest V3">
  <img src="https://img.shields.io/badge/license-MIT-111" alt="MIT">
</p>

<p align="center"><img src="docs/screenshot.png" width="860" alt="Traker dashboard"></p>

## Features

- **Activity** — new followers, unfollows, mutuals gained or lost, username changes, with the exact time when Instagram provides it.
- **Relations** — followers, following, mutuals, accounts that don't follow you back, favourites.
- **Unfollows** — who removed you, who you removed, quick follow/unfollow patterns, unavailable accounts told apart from real unfollows.
- **Actions** — follow, unfollow, remove a follower, bulk unfollow through a rate-limited queue.
- **Stories, statistics, history and account comparison.**
- **On instagram.com** — a small badge shows your relation with every profile you visit.
- **Scans** — quick or full, manual or automatic (can be switched off), notifications, automatic backups.

The interface is in French.

## Installation

1. Download the latest [release](https://github.com/Elyotze/traker/releases/latest) and unzip it, or clone this repository.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select the folder.
4. Sign in to instagram.com, then click the Traker icon → **Suivre mon compte**.

To update, replace the files and click ↻ in `chrome://extensions` — your data is kept.
A backup is also written to `Downloads/Traker` and can be restored from the welcome screen.

## Privacy

Traker works with the Instagram session already open in your browser. All data stays in
`chrome.storage.local`: no server, no account, no password, no telemetry. See [SECURITY.md](SECURITY.md).

## Development

```bash
npm test
```

No dependencies: plain JavaScript, Manifest V3, Chrome 116 or later.

## Disclaimer

Independent project, not affiliated with Instagram or Meta. It relies on Instagram's unofficial web
interface, which may change at any time. Heavy use (very frequent scans, mass unfollowing) can lead to
temporary limits on your account: use it reasonably and at your own risk.

## License

[MIT](LICENSE)
