# Architecture

This document describes how audio, signaling, and Azure Speech services fit together in this demo. It explains **what travels over WebSocket**, **what travels over WebRTC**, and **why the app never builds MP3 files**.

## Design goals

1. **Low-latency conversation** — stream PCM in small frames (~20 ms), not batch files  
2. **Secure Azure credentials** — subscription key stays on the server; browsers use short-lived tokens  
3. **Browser-native playback** — partner hears audio through WebRTC media tracks (Opus/RTP + jitter buffer), like VoIP apps  
4. **No file pipeline** — no MP3/WAV encoding, upload, or download in the app; Azure returns raw PCM chunks as speech is synthesized  

## High-level picture

Each participant runs the same pipeline in their browser. Azure handles **recognition + translation + neural TTS** in one continuous cloud session per side.

```mermaid
flowchart TB
  subgraph CallerBrowser["Caller browser"]
    CMic[Microphone 16 kHz PCM]
    CAzure[Azure Live Interpreter session]
    CSynth[Synthesized PCM chunks]
    CPcmSend[StreamingPcmSender]
    CTrack[WebRTC outbound audio track]
    CRecv[WebRTC inbound audio track]
    CSpeaker[Speaker / headphones]
    CMic --> CAzure
    CAzure --> CSynth
    CSynth --> CPcmSend
    CPcmSend --> CTrack
    CRecv --> CSpeaker
  end

  subgraph CalleeBrowser["Callee browser"]
    DMic[Microphone 16 kHz PCM]
    DAzure[Azure Live Interpreter session]
    DSynth[Synthesized PCM chunks]
    DPcmSend[StreamingPcmSender]
    DTrack[WebRTC outbound audio track]
    DRecv[WebRTC inbound audio track]
    DSpeaker[Speaker / headphones]
    DMic --> DAzure
    DAzure --> DSynth
    DSynth --> DPcmSend
    DPcmSend --> DTrack
    DRecv --> DSpeaker
  end

  subgraph AzureCloud["Azure Speech (per side)"]
    V2[v2 Live Interpreter endpoint]
    LID[Auto language detection]
    STT[Speech recognition]
    MT[Translation]
    TTS[Neural voice synthesis]
    V2 --> LID --> STT --> MT --> TTS
  end

  subgraph SignalingServer["Node.js server"]
    SIO[Socket.IO signaling only]
    Token["/api/token STS tokens"]
    Logs[Activity + pipeline logs]
  end

  CMic -.->|WebSocket WSS| V2
  DMic -.->|WebSocket WSS| V2
  TTS -.->|synthesizing events PCM| CSynth
  TTS -.->|synthesizing events PCM| DSynth

  CTrack <-->|WebRTC Opus/RTP peer connection| DRecv
  DTrack <-->|WebRTC Opus/RTP peer connection| CRecv

  CallerBrowser <-->|Socket.IO: offer/answer/ICE only| SignalingServer
  CalleeBrowser <-->|Socket.IO: offer/answer/ICE only| SignalingServer
  CallerBrowser --> Token
  CalleeBrowser --> Token
```

## What uses which protocol

This section answers: **when you speak, where does the sound go, and over what kind of connection?**

Think of it like a relay race. Your voice is the baton. It passes through your **microphone**, your **browser**, **Microsoft Azure in the cloud**, your **browser again**, then over the **internet** to your partner’s **browser** and **speakers**. Some legs are physical (air → mic → air). Some happen entirely inside one computer. Some cross the internet.

**The demo server (Node.js) is not in the audio path.** It never hears or forwards your voice. It only helps the two browsers connect and hands out Azure login tokens.

---

### Plain-language summary

| Question | Answer |
|----------|--------|
| Does my voice go through the demo server? | **No.** Audio never passes through `localhost:3000` as speech. |
| Does Socket.IO carry my translated voice? | **No.** Socket.IO only carries short text messages to set up the call. |
| Where is my speech translated? | In **Azure Live Interpreter** (Microsoft’s cloud), over a live streaming connection. |
| Does the app save or send MP3 files? | **No.** Audio stays as a continuous stream of small raw chunks. |
| How does my partner hear me? | Your browser sends translated audio over a **WebRTC phone-style audio channel** (Opus/RTP). |

---

### Full audio path — Caller speaks → Callee hears

Below is **one direction** only (Caller’s mic → Callee’s ears). The reverse path (Callee → Caller) is the same pattern on the other side.

```mermaid
flowchart LR
  subgraph Physical1["1 · Physical"]
    Mouth1[Caller speaks]
    Mic1[Caller microphone]
    Mouth1 --> Mic1
  end

  subgraph CallerBrowser["2–6 · Caller browser (same laptop)"]
    Capture[Mic capture + AudioWorklet]
    AzureSDK[Azure Speech SDK client]
    WebAudio[Streaming PCM sender / Web Audio]
    Encoder[WebRTC Opus encoder]
    Mic1 --> Capture
    Capture -->|PCM chunks| AzureSDK
    AzureSDK -->|PCM chunks| WebAudio
    WebAudio -->|MediaStream track| Encoder
  end

  subgraph Azure["3–4 · Microsoft Azure cloud"]
    WSSIn[Live Interpreter v2]
    Brain[Detect language · Translate · Synthesize voice]
    WSSIn --> Brain
    Brain --> WSSIn
  end

  subgraph Internet["7–8 · Internet"]
    UDP[WebRTC media UDP/SRTP]
  end

  subgraph CalleeBrowser["9 · Callee browser (partner laptop)"]
    Decoder[WebRTC Opus decoder + jitter buffer]
    Player[Inbound audio track → speaker output]
    Decoder --> Player
  end

  subgraph Physical2["10 · Physical"]
    Ear[Callee hears translation]
    Player --> Ear
  end

  AzureSDK <-->|Secure WebSocket WSS| WSSIn
  Encoder -->|Opus/RTP packets| UDP
  UDP --> Decoder
```

---

### Step-by-step: every stop the audio makes

| Step | From → To | What is moving | Protocol or mechanism | In everyday terms |
|------|-----------|----------------|----------------------|-------------------|
| **1** | You → Microphone | Sound in the air | Physical | You talk into the mic. |
| **2** | Microphone → Caller browser | Digitized mic signal | Browser **Web Audio** / device driver | Your laptop turns sound into numbers inside the browser. |
| **3** | Caller browser → **Azure cloud** | Raw PCM audio (~20 ms chunks) | **Secure WebSocket (WSS)** | A live stream of your voice is sent to Microsoft — like an open phone line to the cloud, not a file upload. |
| **4** | Inside **Azure Live Interpreter** | Your speech (internal) | Azure processing (STT + translate + TTS) | Azure detects language, understands words, translates, and generates a new voice in the partner’s language. |
| **5** | **Azure cloud** → Caller browser | Translated **PCM audio chunks** | **Secure WebSocket (WSS)** | Translated speech comes back in small pieces as it is spoken — still not an MP3 file. |
| **6** | Inside Caller browser | PCM → scheduled playback buffer | **Web Audio API** (memory only) | The browser queues those chunks into a virtual “speaker wire” used as the WebRTC outbound source. |
| **7** | Caller browser → Internet | Compressed **Opus** audio packets | **WebRTC media (SRTP over UDP)** | The browser encodes and sends a phone-style audio stream toward your partner. |
| **8** | Internet → Callee browser | Same Opus packets | **WebRTC media (SRTP over UDP)** | Partner’s browser receives the stream (often direct between laptops; a **STUN** helper may assist with network address discovery). |
| **9** | Inside Callee browser | Decode + smooth playback | **WebRTC jitter buffer + Opus decode** | Partner’s browser uncompresses and plays smoothly, like Zoom or Teams. |
| **10** | Callee browser → Ears | Sound in the air | Physical (speakers/headphones) | Partner hears the translated voice. |

**Key point:** Steps **2, 6, and 9** happen **inside** a browser — no single “browser ↔ browser” label covers the whole trip. Azure sits in the middle of **your** side, and WebRTC carries **translated** audio to the partner — not your raw microphone signal.

---

### What each major component does (non-technical)

| Component | Role in the story | Carries voice? |
|-----------|-------------------|----------------|
| **Your microphone** | Picks up what you say | Input only |
| **Caller/Callee web app (browser)** | Captures mic, talks to Azure, sends/receives partner audio | Yes — inside the browser and to/from Azure & partner |
| **Azure Live Interpreter** | Understands, translates, and speaks in the target language | Yes — cloud processing |
| **Demo server (`npm start`)** | Serves web pages, room presence, WebRTC setup messages, Azure tokens | **No voice** — text/control only |
| **Socket.IO (on demo server)** | “Join room”, “here is how to connect WebRTC” | **No voice** |
| **WebRTC media channel** | Carries **already translated** audio between browsers | Yes — partner leg only |
| **STUN server** (Google public STUN in this demo) | Helps browsers find each other on the network | **No voice** — addressing helper only |
| **Partner’s speakers** | Plays what they hear | Output only |

---

### Protocol reference (technical detail)

| Path | Protocol | Payload | Carries speech audio? |
|------|----------|---------|------------------------|
| Microphone → Browser | Web Audio / `getUserMedia` | PCM at 16 kHz | Yes (capture) |
| Browser → Azure Speech | **WebSocket (WSS)** | Raw PCM mic frames | Yes (your voice in) |
| Azure → Browser | **WebSocket (WSS)** | Raw synthesized PCM chunks | Yes (translated voice out) |
| Browser internal (pre-WebRTC) | Web Audio `MediaStreamDestination` | PCM scheduled in memory | Yes (staging for send) |
| Caller browser → Callee browser | **WebRTC audio track** → Opus over **RTP/UDP (SRTP)** | Compressed translated speech | Yes (partner delivery) |
| Browser → Demo server | **Socket.IO** | Room join, SDP, ICE candidates | **No** |
| Browser → Demo server | **HTTPS REST** (`/api/token`) | Short-lived Azure token | **No** |
| Browser → Demo server | **Socket.IO** (debug) | Log text, counter snapshots | **No** (metadata only) |
| Demo server → Azure | **HTTPS** (server-side token issue only) | API key exchange for token | **No** (auth only) |

**Important:** Socket.IO is **not** used to carry translated speech. The app does **not** build MP3/WAV files or push whole recordings through the server. Translation is **streaming**: small PCM chunks to Azure, small PCM chunks back, then a live WebRTC audio stream to the partner — the same pattern used by modern voice and video apps.

#### What is a “PCM chunk”? (plain language)

**PCM** (*Pulse Code Modulation*) is the simplest form of digital audio: a long list of numbers that describe how loud the air pressure should be at each tiny moment in time — like a connect-the-dots drawing of a sound wave. It is **uncompressed** raw sound, not an MP3 file.

| Term | Meaning |
|------|---------|
| **PCM** | Raw audio samples (numbers), not a finished music file |
| **Chunk** | One small slice of that stream — in this demo about **20 milliseconds** of sound |
| **PCM chunk** | A small packet of raw audio numbers sent or received at once |

**Analogy:** An MP3 is like mailing a whole recorded voicemail as one attachment. **PCM chunks** are like reading the message live over the phone, one syllable at a time — the app sends and receives **slices** continuously.

In this demo specifically:

- **Mic → Azure:** chunks of ~640 bytes (~20 ms of speech at 16 kHz mono)
- **Azure → browser:** similar small slices as the translated voice is generated
- **Browser → partner:** those slices are fed into WebRTC, which **compresses** them to Opus for the internet leg

So “PCM chunks” does **not** mean “audio files on disk.” It means **tiny raw audio buffers in memory**, streamed in real time.

---

### What does *not* happen (common misconceptions)

| Misconception | Reality |
|---------------|---------|
| “The server translates my voice” | Translation happens in **Azure**, not on the Node.js demo server. |
| “Socket.IO streams the audio” | Socket.IO only sets up the call. **WebRTC** carries the translated voice. |
| “Audio goes directly from browser to browser without Azure” | Each side sends **its own mic** to **its own Azure session**. The partner only receives the **translated output**, not your raw mic. |
| “The app creates an MP3 and sends it” | No files. Raw PCM streams and Opus RTP packets only. |
| “Both sides share one Azure session” | **Two sessions** — one per browser/tab — each translating that person’s speech for the other. |

## Azure Live Interpreter — how it works here

### Endpoint

The app targets the regional **Speech Translation v2** endpoint:

```
wss://{region}.stt.speech.microsoft.com/speech/universal/v2
```

Configured in `server/speech-config.js` and passed to the browser via `/api/config`.

### SDK session (browser)

Each side creates a `TranslationRecognizer` with:

- **Authorization** — token from `/api/token` (refreshed every ~9 minutes)
- **Input** — push stream of 16 kHz PCM from the mic (`pcm-stream-capture.js` + AudioWorklet)
- **Language detection** — `AutoDetectSourceLanguageConfig.fromOpenRange()`
- **Target language** — partner’s locale (e.g. `es-ES`, `en-US`)
- **Voice** — neural voice name (e.g. `en-US-JennyNeural`) or personal voice if enabled

### Streaming model (no MP3)

Azure Live Interpreter is built for **streaming**, not file exchange:

| Stage | Format | Where |
|-------|--------|--------|
| Mic capture | PCM16 16 kHz mono | Browser AudioWorklet → push stream |
| Cloud processing | Streaming STT + MT + TTS | Azure v2 WebSocket session |
| Synthesis output | **Raw PCM** (`raw-16khz-16bit-mono-pcm`) | `recognizer.synthesizing` callback |
| Partner delivery | PCM → Web Audio → MediaStream → **Opus/RTP** | WebRTC audio track |

The application **does not**:

- Record to WAV/MP3  
- Upload audio files to a server  
- Download translated files  
- Base64-encode whole utterances for Socket.IO  

It **does**:

- Push mic PCM frames continuously (~20 ms)  
- Receive synthesis PCM chunks as they are generated  
- Schedule those chunks into a `MediaStreamDestination` for WebRTC  

This matches Microsoft’s guidance for conversational speech-to-speech: keep audio in the media plane (RTP), not the signaling/data plane.

Relevant tuning in `conversation-audio.js`:

- Segmentation silence ~300 ms for phrase boundaries  
- 16 kHz mono PCM end-to-end before WebRTC encode  
- Low-latency Opus SDP hints in `webrtc-media.js`  

## Browser audio pipeline (one side)

```mermaid
sequenceDiagram
  participant Mic as Microphone
  participant Worklet as PCM capture worklet
  participant Azure as Azure v2 WSS
  participant Synth as synthesizing handler
  participant Sender as StreamingPcmSender
  participant PC as RTCPeerConnection
  participant Partner as Partner browser

  Mic->>Worklet: float32 @ 16 kHz
  Worklet->>Azure: PCM16 push stream (WSS)
  Note over Worklet,Azure: Echo guard may pause mic while partner speaks

  Azure->>Synth: translated text + PCM chunks
  Synth->>Sender: ArrayBuffer PCM
  Sender->>Sender: Web Audio schedule → MediaStreamDestination
  Sender->>PC: outbound audio track
  PC->>Partner: Opus/RTP (SRTP)

  Partner->>PC: inbound audio track
  PC->>Mic: partner voice on speaker (use headphones)
```

### Key modules

| Module | Role |
|--------|------|
| `mic-capture.js` | `getUserMedia`, mute, shared stream |
| `pcm-stream-capture.js` | AudioWorklet → Azure push stream |
| `azure-interpreter.js` | `LiveInterpreterSession`, SDK wiring, dedupe |
| `streaming-pcm-sender.js` | PCM → `MediaStreamDestination` for WebRTC |
| `webrtc-call.js` | Socket.IO signaling, `RTCPeerConnection`, media tracks |
| `mic-input-gate.js` | Echo guard — pause mic→Azure during partner playback |

## WebRTC signaling flow

Socket.IO events (no audio payload):

```mermaid
sequenceDiagram
  participant Caller
  participant Server as Socket.IO server
  participant Callee

  Caller->>Server: join-room (role=caller)
  Callee->>Server: join-room (role=callee)
  Server->>Caller: room-status (both online)
  Server->>Callee: room-status (both online)

  Caller->>Caller: addTrack(outbound PCM stream)
  Caller->>Server: webrtc-offer (SDP)
  Server->>Callee: webrtc-offer
  Callee->>Callee: addTrack(outbound PCM stream)
  Callee->>Server: webrtc-answer (SDP)
  Server->>Caller: webrtc-answer

  Caller->>Server: webrtc-ice (candidates)
  Server->>Callee: webrtc-ice
  Callee->>Server: webrtc-ice (candidates)
  Server->>Caller: webrtc-ice

  Note over Caller,Callee: Media flows directly peer-to-peer when possible (STUN)
```

Negotiation details:

- Callee creates `RTCPeerConnection` **when the offer arrives** (not before)  
- Both sides use `addTrack()` with the Azure synthesis `MediaStream`  
- Local SDP tuned for low-latency Opus; remote SDP is never modified  
- Caller may send a new offer on ICE `failed` / `disconnected`  

## Server responsibilities

| Component | File | Responsibility |
|-----------|------|----------------|
| HTTP/HTTPS static + API | `server/index.js`, `create-app.js` | Serve UI, `/api/config`, `/api/token`, debug routes |
| Token issuer | `issue-azure-token.js` | Exchange `SPEECH_KEY` for 10-minute STS token |
| Room store | `room-store.js` | Track caller/callee presence per room |
| Debug hub | `debug-hub.js` | Signaling logs, pipeline snapshots |
| Session logs | `session-log-store.js` | Persist client activity to `logs/*.jsonl` |
| TLS | `tls.js` | Local HTTPS certs for microphone on Mac |

The server **never** proxies speech audio. It only issues tokens and helps browsers find each other for WebRTC.

## Feedback prevention

Speaker → mic → Azure → partner → speaker loops are a common failure mode.

Mitigations in this demo:

1. **Echo guard** — while partner audio level is high, mic PCM is not sent to Azure  
2. **Duplicate phrase suppression** — same finalized text within 6 s is ignored  
3. **Manual mute** — for one-sided testing  
4. **Headphones** — still the most reliable fix for loud speakers  

## Security notes

- `SPEECH_KEY` lives only in server `.env`  
- Browsers receive expiring tokens via `/api/token`  
- Use HTTPS in non-localhost deployments  
- Activity logs may contain spoken text — treat `logs/` as sensitive in production  

## References

- [Azure Live Interpreter / speech translation](https://learn.microsoft.com/azure/ai-services/speech-service/how-to-translate-speech#using-live-interpreter-for-real-time-speech-to-speech-translation-with-personal-voice)
- [Voice Live with WebRTC (Microsoft guidance)](https://learn.microsoft.com/azure/ai-services/speech-service/voice-live-webrtc)
- [Speech translation overview](https://learn.microsoft.com/azure/ai-services/speech-service/speech-translation)
