# Azure Live Interpreter Call Demo

Two-browser web demo for **real-time speech-to-speech translation** between two people on a call, powered by the [Azure Live Interpreter API](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/how-to-translate-speech#using-live-interpreter-for-real-time-speech-to-speech-translation-with-personal-voice) (Azure Speech Translation v2 endpoint with automatic language detection).

## What you get

| App | URL | Role |
|-----|-----|------|
| **Caller** | http://localhost:3000/caller/ | Starts the room and waits for the other party |
| **Callee** | http://localhost:3000/callee/ | Joins the same room to connect the call |

Each side:

1. Connects via **WebRTC** (signaling over Socket.io)
2. Captures microphone audio
3. Sends it to **Azure Live Interpreter** (v2 endpoint + open-range language ID)
4. Streams synthesized translated speech to the partner over a WebRTC data channel

## Prerequisites

- Node.js 18+
- An [Azure Speech resource](https://portal.azure.com/#create/Microsoft.CognitiveServicesSpeechServices) in a region that supports speech translation / Live Interpreter
- Microphone access in the browser

### Personal voice (optional)

Live Interpreter’s **personal voice** feature requires separate approval from Microsoft. This demo works with standard neural voices by default. Set `USE_PERSONAL_VOICE=true` in `.env` after you have access.

## Setup

```bash
cd azure-live-interpreter-demo
cp .env.example .env
# Edit .env with your Speech key, region, and resource name
npm install
npm start
```

### Environment variables

| Variable | Description |
|----------|-------------|
| `SPEECH_KEY` | Azure Speech subscription key |
| `SPEECH_REGION` | Azure region (e.g. `eastus`) |
| `SPEECH_RESOURCE_NAME` | Speech resource name (used in the v2 endpoint URL) |
| `USE_PERSONAL_VOICE` | `true` to use `personal-voice` (requires approval) |
| `PORT` | HTTP server port (default `3000`) |

## How to test

1. Start the server: `npm start`
2. Open **Caller** in one browser tab/window: http://localhost:3000/caller/
3. Open **Callee** in another tab, device, or browser profile: http://localhost:3000/callee/
4. Use the **same room ID** on both sides (default: `demo-room-1`)
5. Set **“Language partner hears”** on each side to the other person’s language  
   - Example: Caller hears Spanish → set partner language to Spanish on Callee side, and English on Caller side
6. Click **Join** on both sides
7. Allow microphone access and speak — the partner should hear translated speech

**Use headphones** on both sides to reduce echo and feedback.

## Architecture

```
┌─────────────┐     WebRTC (data channel)      ┌─────────────┐
│  Caller app │◄──────────────────────────────►│  Callee app │
└──────┬──────┘                                └──────┬──────┘
       │ mic                                           │ mic
       ▼                                               ▼
 Azure Live Interpreter (v2)                   Azure Live Interpreter (v2)
 auto LID + speech-to-speech                   auto LID + speech-to-speech
       │ synthesized PCM                               │ synthesized PCM
       └──────────────► partner speakers ◄─────────────┘
```

- **Signaling**: Express + Socket.io (`server/index.js`)
- **Azure auth**: Server issues short-lived STS tokens (`/api/token`) so the subscription key stays off the client
- **Translation**: Browser Speech SDK `TranslationRecognizer` with `AutoDetectSourceLanguageConfig.fromOpenRange()` and v2 endpoint

## Troubleshooting

| Issue | Fix |
|-------|-----|
| “Missing SPEECH_KEY” | Create `.env` from `.env.example` |
| Azure cancellation errors | Confirm resource name/region; check Live Interpreter regional availability |
| No audio on partner side | Ensure WebRTC shows “connected”; use headphones; check browser mic permissions |
| Personal voice errors | Set `USE_PERSONAL_VOICE=false` unless approved |

## References

- [Speech translation overview](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/speech-translation)
- [Live Interpreter announcement](https://techcommunity.microsoft.com/blog/azure-ai-foundry-blog/announcing-live-interpreter-api---now-in-public-preview/4453649)
- [How to translate speech (Live Interpreter section)](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/how-to-translate-speech)
