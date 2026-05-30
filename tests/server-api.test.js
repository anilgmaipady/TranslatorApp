import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import { createServer } from "http";
import { Server } from "socket.io";
import { io as ioClient } from "socket.io-client";
import { resolveSpeechConfig, buildConfigError } from "../server/speech-config.js";
import { createApp, attachSocketHandlers, attachDebugRoutes } from "../server/create-app.js";
import { RoomStore } from "../server/room-store.js";

describe("HTTP API", () => {
  const speechConfig = resolveSpeechConfig({
    speechKey: "test-key",
    speechRegion: "westus2",
  });

  const app = createApp({
    speechKey: "test-key",
    speechRegion: "westus2",
    usePersonalVoice: false,
    httpsPort: 3443,
    speechConfig,
    configError: null,
    issueToken: async () => ({ token: "azure-token-123" }),
  });

  it("GET /api/health returns ok when configured", async () => {
    const res = await request(app).get("/api/health");
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.region).toBe("westus2");
  });

  it("GET /api/config returns speech settings", async () => {
    const res = await request(app).get("/api/config");
    expect(res.status).toBe(200);
    expect(res.body.v2Endpoint).toContain("westus2");
    expect(res.body.usePersonalVoice).toBe(false);
  });

  it("GET /api/token returns token from issuer", async () => {
    const res = await request(app).get("/api/token");
    expect(res.status).toBe(200);
    expect(res.body.token).toBe("azure-token-123");
    expect(res.body.expiresIn).toBe(600);
  });

  it("GET /api/config fails when config error present", async () => {
    const badApp = createApp({
      speechKey: "test-key",
      speechRegion: "westus2",
      speechConfig: { error: "bad" },
      configError: { error: "bad config" },
      issueToken: async () => ({ token: "x" }),
    });
    const res = await request(badApp).get("/api/config");
    expect(res.status).toBe(500);
    expect(res.body.error).toBe("bad config");
  });

  it("GET / redirects to caller", async () => {
    const res = await request(app).get("/");
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/caller/");
  });

  it("GET /api/debug/pipeline returns signaling snapshot", async () => {
    const roomStore = new RoomStore();
    attachDebugRoutes(app, roomStore);
    const res = await request(app).get("/api/debug/pipeline");
    expect(res.status).toBe(200);
    expect(res.body.recentSignaling).toBeDefined();
    expect(res.body.pipelineByRoom).toBeDefined();
    expect(res.body.activityLogApi).toBe("/api/debug/logs");
  });

  it("GET /api/debug/logs returns saved activity entries", async () => {
    const roomStore = new RoomStore();
    attachDebugRoutes(app, roomStore);
    const { sessionLogStore } = await import("../server/session-log-store.js");
    await sessionLogStore.append({
      roomId: "demo-room-1",
      role: "caller",
      entries: [{ source: "azure", message: "Translated hello" }],
    });

    const res = await request(app).get("/api/debug/logs?roomId=demo-room-1");
    expect(res.status).toBe(200);
    expect(res.body.entries[0].message).toBe("Translated hello");
  });
});

describe("Socket.IO signaling", () => {
  let httpServer;
  let port;
  let callerSocket;
  let calleeSocket;

  beforeAll(async () => {
    const speechConfig = resolveSpeechConfig({
      speechKey: "test-key",
      speechRegion: "eastus",
    });

    const app = createApp({
      speechKey: "test-key",
      speechRegion: "eastus",
      speechConfig,
      configError: buildConfigError(speechConfig),
      issueToken: async () => ({ token: "t" }),
    });

    httpServer = createServer(app);
    const io = new Server(httpServer, { cors: { origin: "*" } });
    attachSocketHandlers(io);

    await new Promise((resolve) => httpServer.listen(0, resolve));
    port = httpServer.address().port;
  });

  afterAll(async () => {
    callerSocket?.disconnect();
    calleeSocket?.disconnect();
    await new Promise((resolve) => httpServer.close(resolve));
  });

  it("emits room-status when both peers join", async () => {
    callerSocket = ioClient(`http://localhost:${port}`, {
      transports: ["websocket"],
    });
    calleeSocket = ioClient(`http://localhost:${port}`, {
      transports: ["websocket"],
    });

    await Promise.all([
      new Promise((resolve) => callerSocket.on("connect", resolve)),
      new Promise((resolve) => calleeSocket.on("connect", resolve)),
    ]);

    const roomReady = new Promise((resolve) => {
      calleeSocket.on("room-status", (status) => {
        if (status.callerConnected && status.calleeConnected) resolve(status);
      });
    });

    callerSocket.emit("join-room", { roomId: "test-room", role: "caller" });
    calleeSocket.emit("join-room", { roomId: "test-room", role: "callee" });

    const status = await roomReady;
    expect(status).toEqual({ callerConnected: true, calleeConnected: true });
  });
});
