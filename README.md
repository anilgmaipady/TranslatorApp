# Azure Live Interpreter Call Demo

Two-browser web demo for **real-time speech-to-speech translation** between two people on a call, powered by the [Azure Live Interpreter API](https://learn.microsoft.com/azure/ai-services/speech-service/how-to-translate-speech#using-live-interpreter-for-real-time-speech-to-speech-translation-with-personal-voice).

## What you get

| App | URL | Role |
|-----|-----|------|
| **Caller** | https://localhost:3443/caller/ | Starts the room and waits for the other party |
| **Callee** | https://localhost:3443/callee/ | Joins the same room to connect the call |

Each side:

1. Streams microphone PCM to **Azure Live Interpreter** (v2 WebSocket — no audio files)
2. Receives **raw synthesized PCM chunks** as Azure speaks the translation
3. Feeds that PCM into a **WebRTC audio track** (Opus/RTP) for the partner
4. Uses **Socket.IO only for signaling** (SDP/ICE) — not for speech payload

## Documentation

| Doc | Contents |
|-----|----------|
| **[Usage guide](docs/USAGE.md)** | Setup, testing, mute/echo guard, debug APIs, troubleshooting |
| **[Architecture](docs/ARCHITECTURE.md)** | Protocols (WSS vs WebRTC vs Socket.IO), Azure streaming model, flow diagrams |

### Audio flow (summary)

```
Mic (PCM) ──WSS──► Azure Live Interpreter ──PCM chunks──► Web Audio ──► WebRTC track ──RTP──► Partner
                         ▲
                   STS token from server

Socket.IO ──► WebRTC setup only (offer / answer / ICE)
```

The app **does not** create MP3/WAV files or send audio over Socket.IO. Translation is **streaming end-to-end**: mic PCM in, synthesized PCM out, then Opus/RTP to the peer.

## Quick start

```bash
cd azure-live-interpreter-demo
cp .env.example .env
# Edit .env: SPEECH_KEY, SPEECH_REGION
npm install
npm start
```

Open **Caller** and **Callee** on the same protocol (HTTPS recommended):

- https://localhost:3443/caller/
- https://localhost:3443/callee/

Use the same room ID, join both sides, allow the microphone, and speak in full sentences with brief pauses.

See **[docs/USAGE.md](docs/USAGE.md)** for language settings, debug panel, server logs, and tests.

## Prerequisites

- Node.js 18+
- [Azure Speech resource](https://portal.azure.com/#create/Microsoft.CognitiveServicesSpeechServices) with Live Interpreter / v2 in your region
- Microphone + **headphones** (strongly recommended)

### Environment variables

| Variable | Description |
|----------|-------------|
| `SPEECH_KEY` | Azure Speech subscription key |
| `SPEECH_REGION` | Azure region (e.g. `westus2`) |
| `USE_PERSONAL_VOICE` | `true` only if Microsoft approved personal voice |
| `PORT` | HTTP port (default `3000`) |
| `HTTPS_PORT` | HTTPS port (default `3443`) |

## Tests

```bash
npm test              # Vitest unit tests
npm run test:e2e      # Playwright (mock Azure)
npm run test:e2e:live # Live Azure E2E (needs .env)
```

## References

- [Speech translation overview](https://learn.microsoft.com/azure/ai-services/speech-service/speech-translation)
- [Live Interpreter announcement](https://techcommunity.microsoft.com/blog/azure-ai-foundry-blog/announcing-live-interpreter-api---now-in-public-preview/4453649)
- [Voice Live with WebRTC](https://learn.microsoft.com/azure/ai-services/speech-service/voice-live-webrtc)
