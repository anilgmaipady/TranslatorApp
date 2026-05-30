import "dotenv/config";
import { createServer as createHttpServer } from "http";
import { createServer as createHttpsServer } from "https";
import { Server } from "socket.io";
import { loadTlsCredentials } from "./tls.js";
import { resolveSpeechConfig, buildConfigError } from "./speech-config.js";
import { createApp, attachSocketHandlers, attachDebugRoutes } from "./create-app.js";
import { issueAzureToken } from "./issue-azure-token.js";
import { RoomStore } from "./room-store.js";

const PORT = Number(process.env.PORT || 3000);
const HTTPS_PORT = Number(process.env.HTTPS_PORT || 3443);

const SPEECH_KEY = process.env.SPEECH_KEY;
const SPEECH_REGION = process.env.SPEECH_REGION || "eastus";
const SPEECH_RESOURCE_NAME = process.env.SPEECH_RESOURCE_NAME?.trim() || "";
const USE_PERSONAL_VOICE = process.env.USE_PERSONAL_VOICE === "true";

const speechConfig = resolveSpeechConfig({
  speechKey: SPEECH_KEY,
  speechRegion: SPEECH_REGION,
  speechResourceName: SPEECH_RESOURCE_NAME,
});
const CONFIG_ERROR = buildConfigError(speechConfig);

const app = createApp({
  speechKey: SPEECH_KEY,
  speechRegion: SPEECH_REGION,
  usePersonalVoice: USE_PERSONAL_VOICE,
  httpsPort: HTTPS_PORT,
  speechConfig,
  configError: CONFIG_ERROR,
  issueToken: SPEECH_KEY
    ? () => issueAzureToken(SPEECH_KEY, SPEECH_REGION)
    : null,
});

const roomStore = new RoomStore();
attachDebugRoutes(app, roomStore);

const httpServer = createHttpServer(app);
const io = new Server({ cors: { origin: "*" } });
io.attach(httpServer);
attachSocketHandlers(io, roomStore);

httpServer.listen(PORT, () => {
  console.log(`HTTP  http://localhost:${PORT}/caller/`);
  console.log(`Debug API http://localhost:${PORT}/api/debug/pipeline`);
  console.log(`Activity logs http://localhost:${PORT}/api/debug/logs  (saved under logs/)`);
});

let tlsCredentials;
try {
  tlsCredentials = loadTlsCredentials();
} catch (err) {
  console.warn("HTTPS disabled:", err.message);
}

if (tlsCredentials) {
  const httpsServer = createHttpsServer(tlsCredentials, app);
  io.attach(httpsServer);
  httpsServer.listen(HTTPS_PORT, () => {
    console.log(`HTTPS https://localhost:${HTTPS_PORT}/caller/  ← recommended for microphone`);
    console.log(`      Use the SAME protocol (http or https) in BOTH tabs.`);
  });
}

if (CONFIG_ERROR) {
  console.warn("\nWarning: Fix .env before using Live Interpreter:");
  console.warn(`  - ${CONFIG_ERROR.error}`);
  if (CONFIG_ERROR.hint) console.warn(`  - ${CONFIG_ERROR.hint}`);
} else if (speechConfig.v2Endpoint) {
  console.log(`\nSpeech region: ${SPEECH_REGION}`);
  console.log(`v2 endpoint: ${speechConfig.v2Endpoint}`);
}
