# Chrome Web Store listing

## Store listing

**Name** (from manifest): Traker — Follower tracker for Instagram

**Summary** (manifest description, max 132 characters):
Track your Instagram followers locally: new followers, unfollows, mutuals and history. No data ever leaves your browser.

**Category:** Social & Communication · **Language:** English

**Description:**

Traker shows who followed you, who unfollowed you and how your audience changes over time — without sending your data anywhere.

Features
• Activity feed: new followers, unfollows, mutuals gained or lost, username changes
• Relations: followers, following, mutuals, accounts that don't follow you back, favourites
• Unfollows: who removed you, who you removed, quick follow/unfollow patterns
• Actions: follow, unfollow or remove a follower, with a rate-limited bulk unfollow queue
• Story viewers, statistics, history and account comparison
• A small badge on instagram.com profiles shows your relation with each account
• Quick and full scans, manual or automatic (can be switched off), notifications and automatic backups

Privacy
Traker works with the Instagram session already open in your browser. Everything is stored locally: no server, no account, no analytics. The extension never reads your password or cookies.

Open source: https://github.com/Elyotze/insta-traker

Traker is an independent project and is not affiliated with Instagram or Meta. The interface is in French.

**Homepage URL / Support URL:** https://github.com/Elyotze/insta-traker

**Graphics:** `icons/icon128.png` · screenshots `docs/store/1-5*.png` (1280×800) · small tile `promo-small-440x280.png` · marquee `promo-marquee-1400x560.png`

## Privacy practices

**Single purpose:** Let users keep track of their own Instagram followers and the accounts they follow, and manage who they follow.

**Permission justifications**

- `storage`, `unlimitedStorage` — Store follower lists and their history locally; history grows over time.
- `scripting` — Run read requests (and user-triggered follow/unfollow) inside the user's instagram.com tab, using their existing session.
- `alarms` — Run optional automatic scans and daily backups at the interval the user chooses.
- `notifications` — Notify the user of unfollows and other changes they opted into.
- `downloads`, `downloads.ui` — Write the optional local backup file to Downloads/Traker without showing a download bubble.
- `offscreen` — Create the backup file and small profile picture thumbnails (not possible in a service worker).
- Host `www.instagram.com` — Read the user's follower lists and show their relation on profiles.
- Hosts `*.cdninstagram.com`, `*.fbcdn.net` — Display and cache profile pictures.

**Remote code:** No. All code is included in the package.

**Data usage:** Collects "Personally identifiable information" (usernames of followers) and "Website content"; data stays on the device, is not sold or transferred, not used for unrelated purposes, credit or lending.

**Privacy policy URL:** https://github.com/Elyotze/insta-traker/blob/main/PRIVACY.md
