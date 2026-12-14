# InkDrop — Zero-VPS Pure P2P Handwritten Notes to PC & AI Agent

**InkDrop** is a local-first, **Zero-VPS Pure P2P** application (inspired by Syncthing) that captures handwritten notebook pages from your phone and syncs them directly to date-partitioned folders on your PC via **WebRTC DataChannel (DTLS E2EE)** — with optional **OCR** (Gemini 2.5 Flash or Local Ollama) and **Plan-Only AI Agent Triggering**.

## Features
- **Pure P2P (Zero-VPS):** Photos travel directly from Mobile to PC over encrypted WebRTC DataChannels (`16 KB` chunks + SHA-256 verification). Signaling exchanges only SDP/ICE (~1 KB) and never stores or sees images.
- **Syncthing-Style PC Web GUI (`127.0.0.1:8787`):** Loopback-only management UI with Light/Dark mode, QR & 8-digit pairing, 1-click device revocation, native Windows folder picker, and per-project Folder Streams.
- **Offline-First Mobile App (PWA + Android APK):** Capture 1–10 handwritten pages even when your PC is turned off (`IndexedDB` FIFO queue). Notes sync automatically when your PC comes back online while preserving the original capture date (`YYYY-MM-DD/`).
- **Flexible OCR Adapters (PC-Only Keys):**
  - `off` — Keep raw high-res handwritten photos for multimodal AI agents.
  - `gemini` — **Gemini 2.5 Flash** Vision (API key stored strictly on PC, never sent to Mobile).
  - `ollama-local` — 100% offline local models (`glm-ocr`, `qwen2.5vl:3b`, `vintern-1b`).
- **Safe Plan-Only Agent Trigger:** Atomic writes (`.tmp -> rename`), idempotent project inbox (`.aevum/inkdrop_inbox.json`), Plan-Only prompt guard, and Windows Toast Notifications.

## Monorepo Structure
```text
├── packages/protocol/       # Pure TypeScript P2P wire protocol, crypto, chunker (0 Node/DOM deps)
├── apps/pc-node/            # Localhost PC Node server, WebRTC host, Storage, OCR, Agent Trigger & Web GUI
├── apps/pc-desktop/         # Electron Windows Desktop app (System Tray + NSIS .exe installer)
├── apps/mobile/             # React + Vite Mobile PWA & Capacitor Android app
├── apps/signaling-worker/   # Stateless WebSocket signaling (local dev & Cloudflare Workers Free)
└── .github/workflows/       # GitHub Actions CI to build InkDrop-Mobile.apk automatically
```

## Quick Start (Development)
Requires **Node.js >= 20**.

```powershell
npm install
npm run build        # Build protocol, PC Node, Web GUI & Mobile PWA
npm test             # Run Vitest unit, security & E2E WebRTC tests
```

Run services locally:
```powershell
npm run dev:pc       # InkDrop PC Node + Web GUI at http://127.0.0.1:8787
npm run dev:mobile   # InkDrop Mobile PWA at http://127.0.0.1:5173
npm run dev:signal   # Local stateless Signaling WebSocket at ws://127.0.0.1:8788
```

## Building Installers

### Windows Desktop Installer (`.exe`)
Builds a self-contained Windows installer (`release/InkDrop-Setup-0.1.0.exe`) with System Tray support:
```powershell
npm --prefix apps/pc-desktop install
npm run build:exe
```

### Android App (`.apk`) via GitHub Actions
Push to `main` (or trigger **Build InkDrop Android APK** manually under the **Actions** tab on GitHub) to automatically generate and download `InkDrop-Mobile.apk` — no local Android Studio required.

### Free Internet Signaling (Cloudflare Workers — Optional)
To sync over 4G/coffee-shop Wi-Fi without port forwarding, deploy the stateless signaling worker to Cloudflare Workers Free Tier:
```powershell
cd apps/signaling-worker
npx wrangler deploy
```
Then set `INKDROP_SIGNALING_URL=wss://<your-worker>.workers.dev` on PC Node.

## License
MIT — feel free to fork, customize, and improve.
