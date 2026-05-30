# Usage Guide

This document explains how to set up, run, and test the Azure Live Interpreter two-party call demo.

## What this demo does

Two people open the **Caller** and **Callee** web apps in separate browser tabs. Each person speaks in their own language; Azure Live Interpreter translates and synthesizes speech in the partner’s language. The translated voice is delivered to the other person in real time.

Each browser handles **one direction** of translation (your mic → Azure → partner). Both sides must join the same room for a full two-way conversation.

## Prerequisites

| Requirement | Notes |
|-------------|--------|
| Node.js 18+ | `node --version` |
| Azure Speech resource | With access to the **Live Interpreter / v2** endpoint in your region |
| Modern browser | Chrome or Edge recommended on macOS |
| Microphone | HTTPS or `http://localhost` required for mic access |
| Headphones | Strongly recommended to reduce acoustic feedback |

## Setup

```bash
cd azure-live-interpreter-demo
cp .env.example .env
```

Edit `.env`:

```env
SPEECH_KEY=your_azure_speech_subscription_key
SPEECH_REGION=westus2          # or your Azure region
USE_PERSONAL_VOICE=false       # true only if Microsoft approved personal voice
PORT=3000
HTTPS_PORT=3443
```

Install and start:

```bash
npm install
npm start
```

The server prints:

- **HTTP** — `http://localhost:3000/caller/` (mic works on localhost only)
- **HTTPS** — `https://localhost:3443/caller/` (recommended for microphone on Mac)
- **Debug API** — `http://localhost:3000/api/debug/pipeline`
- **Activity logs** — `http://localhost:3000/api/debug/logs` (saved under `logs/`)

> Use the **same protocol** (both HTTP or both HTTPS) in Caller and Callee tabs.

## Running a two-party test

### 1. Open both apps

| Role | URL (HTTPS recommended) |
|------|-------------------------|
| Caller | https://localhost:3443/caller/ |
| Callee | https://localhost:3443/callee/ |

### 2. Configure languages

On each side:

- **Your language** — reference only (what you speak)
- **Partner hears** — language Azure uses when **you** speak (what the other person understands)

Example (English ↔ Spanish):

| App | Your language | Partner hears |
|-----|---------------|---------------|
| Caller | English | Spanish |
| Callee | Spanish | English |

### 3. Join the room

1. Enter the same **Room ID** on both sides (default: `demo-room-1`)
2. Click **Join room** on both sides
3. Allow microphone access when prompted
4. Wait until status shows both peers connected and WebRTC **connected**
5. Speak in full sentences, then pause briefly so Azure can finalize a phrase

### 4. Controls during a call

| Control | Purpose |
|---------|---------|
| **Mute microphone** | Stops your mic from reaching Azure (useful when testing one direction only) |
| **Leave** | Ends the session and releases mic/WebRTC |

While the partner is speaking, **echo guard** automatically pauses your mic → Azure path to reduce feedback loops (speaker audio re-entering the mic).

### 5. Debug panel

The **Pipeline debug** card shows live counters for each hop:

1. Mic → Azure  
2. Azure synthesis out  
3. PCM → WebRTC  
4. RTP sent  
5. RTP received  

Add `?debug=1` to the URL for extra console logging, for example:

```
https://localhost:3443/caller/?debug=1
```

## Server-side logging

Activity from both browser tabs is sent to the server and appended to JSON Lines files:

```
logs/{roomId}-{YYYY-MM-DD}.jsonl
```

Query recent entries:

```bash
curl "http://localhost:3000/api/debug/logs?roomId=demo-room-1"
curl "http://localhost:3000/api/debug/logs?file=demo-room-1-2026-05-30.jsonl"
```

Server console also prints pipeline summaries every few seconds and activity lines like:

```
[activity:caller@demo-room-1] [azure] Translated (en-US): Hello
[pipeline:callee@demo-room-1] mic→az=… synth=… pcm→rtc=… rtp↑=… rtp↓=…
```

## Testing

```bash
npm test              # Unit tests (Vitest)
npm run test:e2e      # Playwright mock Azure E2E
npm run test:e2e:live # Live Azure E2E (requires .env credentials)
npm run test:all      # All of the above
```

## Troubleshooting

| Symptom | What to try |
|---------|-------------|
| Microphone blocked | Use `https://localhost:3443/…` or allow mic in System Settings → Privacy |
| Partner hears nothing | Confirm WebRTC status is **connected**; check pipeline RTP counters |
| Same phrase repeats in a loop | Use headphones; echo guard should pause mic while partner plays — lower speaker volume |
| `mic→az` grows but `synth=0` | Speak a full sentence and pause; check Azure region supports Live Interpreter |
| Mixed HTTP/HTTPS tabs | Open both tabs with the same scheme |
| Azure token errors | Verify `SPEECH_KEY` and `SPEECH_REGION` in `.env` |

## Related docs

- [Architecture](./ARCHITECTURE.md) — protocols, Azure streaming, audio flow diagrams
- [README](../README.md) — project overview
