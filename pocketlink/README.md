# PocketLink

PocketLink is a cross-platform desktop app (Windows, macOS, Linux) that connects your phone and PC over the same Wi-Fi network. Scan a QR code on your PC to open a lightweight mobile web app on iPhone or Android—no phone app installation required.

## Features

- **Instant QR Pairing:** Local HTTP + WebSocket server on your LAN (`47821`, with automatic fallback to a random free port). Rotate the pairing code at any time to disconnect all phones.
- **Device Approval:** Every new phone must be explicitly approved via a native desktop prompt (defaulting to **Deny**). Trusted device IDs persist locally so your own phone reconnects seamlessly.
- **Phone Trackpad & Remote Control:** One-finger cursor movement with gentle acceleration, tap-to-click, two-finger tap right-click, two-finger natural scrolling, drag toggle, text typing, navigation/shortcut keypad (`Copy`, `Paste`, `Cut`, `Undo`, `Select All`), and media controls.
- **Text & Clipboard Sharing:** Send notes and links either way, pull or push the PC clipboard on demand, or optionally enable automatic PC-to-phone clipboard sync (off by default to protect copied passwords).
- **Bidirectional File Transfer:** Upload multiple files or photos from your phone with per-file progress bars, or drag-and-drop files onto the desktop app to download them from your phone.
- **System Tray & Auto-Launch:** Closing the window keeps PocketLink running in the tray with quick toggles for remote control and clipboard sync. Packaged builds support launching hidden at login.

## Installation

Download the installer for your platform from the **GitHub Releases** page:

- **Windows:** `.exe` (NSIS installer)
- **macOS:** `.dmg` (Universal / x64 / arm64)
- **Linux:** `.AppImage`

> **Unsigned Build Warning:** Release binaries are not code-signed with paid developer certificates.
> - **Windows:** SmartScreen may show *"Windows protected your PC"*. Click **More info → Run anyway** if you trust the release.
> - **macOS:** Gatekeeper may block the app on first launch. Right-click **PocketLink.app → Open**, or allow it under **System Settings → Privacy & Security**.
> - **Linux:** Make the AppImage executable (`chmod +x PocketLink-*.AppImage`) before running it.

## Security Model

- **Plain HTTP on LAN:** PocketLink serves the phone web app and WebSocket connection over **plain unencrypted HTTP/WS on your local Wi-Fi network**. **Do not use PocketLink on public, hotel, cafe, or untrusted Wi-Fi networks**, where other devices on the same network could observe traffic.
- **Pairing Token:** Each session uses a 24-byte cryptographically random (`base64url`) token compared with `crypto.timingSafeEqual`. Only the static phone UI files (`/`, `/app.js`, `/styles.css`) are served without a token; all WebSocket connections and `/api/*` endpoints require a valid token. Clicking **New code** rotates the token and disconnects every active phone.
- **Explicit Device Approval:** New devices are placed in a `pending` state and all messages other than `hello` (as well as file uploads) are ignored until approved on the PC.
- **Hardened Electron Renderer:** `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, a strict Content Security Policy, blocked navigation on file drops, `http(s)`-only external link opening, and ID-only file reveal (the renderer never passes raw file paths to reveal).
- **Safe Uploads & Input Injection:** Uploaded filenames are sanitized, stripped of traversal paths and leading dots, capped at 180 characters, and written exclusively (`wx`) with automatic `(1)`, `(2)` deduplication. Remote input deltas are clamped, keys/media actions are strictly whitelisted, and all control events are dropped when remote control is disabled.

## Known Limitations

- **Clipboard API requires HTTPS:** Mobile browsers restrict automatic `navigator.clipboard` access on plain HTTP origins. PocketLink automatically falls back to a hidden-textarea `execCommand('copy')` when you tap **Copy** on your phone.
- **Guest Wi-Fi isolation:** Many guest, corporate, or university Wi-Fi networks enable AP/client isolation, which blocks device-to-device LAN traffic.
- **Linux Wayland input injection:** Wayland restricts synthetic mouse and keyboard input from third-party applications. Remote control works best on X11 (or XWayland where permitted); file and text/clipboard sharing continue to work regardless.
- **macOS Accessibility permission:** macOS requires granting **Accessibility** permission (**System Settings → Privacy & Security → Accessibility**) to PocketLink before remote mouse and keyboard control will take effect.

## Development Guide

### Prerequisites

- Node.js 18+ (Node 20 recommended)
- npm 9+

### Setup & Commands

```bash
npm install
npm run dev        # Run Electron + Vite in development mode
npm run typecheck  # Typecheck main, preload, renderer, and scripts
npm run build      # Build production bundles into out/
npm run smoke      # Run server integration smoke tests (no Electron required)
npm run dist       # Build and package installers with electron-builder
```

## Project Layout

```text
pocketlink/
├── .github/workflows/release.yml   # Matrix CI release workflow (.exe, .dmg, .AppImage)
├── src/
│   ├── main/
│   │   ├── index.ts                # Window, tray, approval dialog, clipboard sync, IPC, auto-launch
│   │   ├── server.ts               # HTTP + WebSocket server, token auth, uploads/downloads
│   │   ├── input.ts                # Lazy @nut-tree-fork/nut-js input injection with whitelists
│   │   ├── network.ts              # LAN IPv4 discovery skipping virtual adapters
│   │   └── store.ts                # Persistent JSON settings store in userData
│   ├── preload/
│   │   ├── index.ts                # Typed contextBridge API + webUtils.getPathForFile
│   │   └── index.d.ts              # Global Window.pocketlink types
│   ├── shared/
│   │   └── types.ts                # Shared TypeScript interfaces
│   └── renderer/                   # React UI (App.tsx, PairPanel, SendPanel, InboxPanel, SettingsPanel)
├── phone/                          # Zero-build plain HTML/CSS/JS phone web app
├── scripts/
│   └── smoke.ts                    # Integration tests for PocketLinkServer
├── assets/
│   └── icon.png                    # App & tray icon
├── electron.vite.config.ts
├── electron-builder.yml
├── package.json
├── LICENSE
└── README.md
```

## Release Steps

1. Bump `"version"` in `package.json` and commit the change.
2. Create and push a version tag matching `v*`:
   ```bash
   git tag v1.0.0
   git push origin v1.0.0
   ```
3. GitHub Actions (`.github/workflows/release.yml`) will automatically typecheck, build, and publish `.exe`, `.dmg`, and `.AppImage` artifacts to GitHub Releases via `electron-builder --publish always`.

## License

MIT — see [LICENSE](./LICENSE).
