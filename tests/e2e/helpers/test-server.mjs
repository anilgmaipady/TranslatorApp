import { createServer } from "http";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { config as loadEnv } from "dotenv";
import { Server } from "socket.io";
import { createApp, attachSocketHandlers } from "../../../server/create-app.js";
import { resolveSpeechConfig, buildConfigError } from "../../../server/speech-config.js";
import { issueAzureToken } from "../../../server/issue-azure-token.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = join(__dirname, "../../..");

export function loadProjectEnv() {
  loadEnv({ path: join(projectRoot, ".env") });
}

export async function startLiveTestServer() {
  loadProjectEnv();

  const speechKey = process.env.SPEECH_KEY?.trim();
  const speechRegion = process.env.SPEECH_REGION?.trim() || "eastus";
  const speechResourceName = process.env.SPEECH_RESOURCE_NAME?.trim() || "";
  const usePersonalVoice = process.env.USE_PERSONAL_VOICE === "true";

  if (!speechKey) {
    throw new Error("SPEECH_KEY is required for live Azure E2E (set in .env)");
  }

  const speechConfig = resolveSpeechConfig({
    speechKey,
    speechRegion,
    speechResourceName,
  });
  const configError = buildConfigError(speechConfig);
  if (configError) {
    throw new Error(configError.error);
  }

  const app = createApp({
    speechKey,
    speechRegion,
    speechResourceName,
    usePersonalVoice,
    httpsPort: Number(process.env.HTTPS_PORT || 3443),
    speechConfig,
    configError: null,
    issueToken: () => issueAzureToken(speechKey, speechRegion),
  });

  const httpServer = createServer(app);
  const io = new Server(httpServer, { cors: { origin: "*" } });
  attachSocketHandlers(io);

  await new Promise((resolve) => httpServer.listen(0, resolve));
  const port = httpServer.address().port;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    port,
    speechRegion,
    async close() {
      io.close();
      await new Promise((resolve, reject) => {
        httpServer.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}

export async function startTestServer() {
  const speechConfig = resolveSpeechConfig({
    speechKey: "e2e-test-key",
    speechRegion: "eastus",
  });

  const app = createApp({
    speechKey: "e2e-test-key",
    speechRegion: "eastus",
    usePersonalVoice: false,
    httpsPort: 3443,
    speechConfig,
    configError: null,
    issueToken: async () => ({ token: "e2e-fake-azure-token" }),
  });

  const httpServer = createServer(app);
  const io = new Server(httpServer, { cors: { origin: "*" } });
  attachSocketHandlers(io);

  await new Promise((resolve) => httpServer.listen(0, resolve));
  const port = httpServer.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    baseUrl,
    port,
    async close() {
      io.close();
      await new Promise((resolve, reject) => {
        httpServer.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}
