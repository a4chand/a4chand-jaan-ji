# A4CHAND Jaan ji — Android APK wrapper (`android-app/`)

Thin native Android wrapper around the live A4CHAND Jaan ji panel
(https://money-is-everything.up.railway.app). The WebView loads the live
panel — web changes need no APK rebuild; only wrapper changes do.

Package: `com.a4chand.jaanji` — current build: **1.18-final**
(versionCode 19, see `app/src/main/AndroidManifest.xml`).

## What the wrapper does

- Plain WebView (1.7-original) — no edge-to-edge / system-bar colour code.
- Login-token bridging: the panel stores its token in WebView localStorage
  (`a4s_token`); the wrapper copies it to native storage so the background
  notification service can poll while the app is closed.
- Native notifications (`NotifyService` + `ReplyReceiver`): Chat V2 messages,
  calls, admin/slot/editor updates. Notification tap opens Chat V2 home
  (`/chat-v2/index.html`); inline reply from the notification shade works and
  always dismisses the notification (success or fail).
- Downloads: `DownloadListener` → Android DownloadManager (with panel login
  cookie for protected files); `blob:` downloads via the `A4DownloadBridge`
  JS interface.
- External links: only the panel's own domain stays in the WebView; everything
  else (incl. `tel:`/`mailto:`) opens the system chooser. `_blank` links are
  routed via `WebChromeClient.onCreateWindow` + in-page interception
  (`A4PanelBridge.openExternal()`).
- View-once protection: Chat V2 calls `A4PanelBridge.setSecure(true)` while a
  view-once page is open → `FLAG_SECURE` blocks screenshots / screen
  recording for that page only; cleared on close, with a per-load sync so the
  flag can never get stuck.

## Build

Manual native build (Gradle is not used in this VM):

```bash
./build-money-notify.sh
```

Needs Android SDK build-tools 34.0.0 + platform android-34 and Java 17.
Output: `a4chand-jaanji-money.apk` (signed with the local debug keystore).

## NOT in this repo (by design)

- `debug.keystore` — local signing key, never committed.
- `app/src/main/res/mipmap-*/` launcher PNGs — binary; re-add your own
  `ic_launcher` / `ic_launcher_round` PNGs before building.
- `app/src/main/assets/www/` — stale bundled copy of the panel web app; the
  APK loads the live panel, so this is optional. Create an (empty)
  `app/src/main/assets/` dir before building, or a fresh bundle.
- `gradle.properties` — the build VM's copy carries proxy lines with a
  VM-local credential. Use `gradle.properties.example` as a starting point.

## Version history (wrapper)

- 1.7-original — plain wrapper, system-default bars (revert of the
  status-bar/header experiments).
- 1.8-replyfix — notification inline reply always dismisses.
- 1.9-download-links — DownloadManager + blob bridge + external chooser.
- 1.10-download-fix — `_blank` handling, `/uploads/` missing-file toast.
- 1.11-open-website-fix — no temp WebView (fixed restart-on-link crash).
- 1.12-vo-secure — `FLAG_SECURE` for view-once pages.
- 1.13-notif404 — notification tap opens `/chat-v2/index.html` (was `/chat`,
  removed with Chat V1).
- 1.14-notif404-v2 — notification 404 guard (stale `/chat` URLs rewritten,
  stale notifications purged on upgrade).
- 1.15-storage — Auto Editor Storage deep-link build (versionCode 16).
- 1.16-downloadfix — in-app authenticated downloader (Bearer token +
  MediaStore, DownloadManager removed), JS-bridge download intercept,
  3-option external-link chooser (Chrome / in-app / Copy link).
- 1.18-final — Chat V2 notifications show the sender's DP as the large icon (server actorAvatar + FCM avatar_url; NotifyService downloads it, circular-cropped, 4s timeout, app icon fallback).
- 1.17-final — notification deep links for EVERY kind (campaign-ready/
  saved → Storage campaign, drive_* → Drive Connect, editors_* →
  Editors, slot_* → New Slots, approved_* → Approved Slots,
  draft_order_shared → Draft Orders, channel_post → Channels), unique
  PendingIntent per notification (tap opens its own page), download
  progress notification (MB / total + %), /uploads/ any-extension
  downloads, plain download-link interception in-page, branded splash
  screen until first load + load-error toast.
