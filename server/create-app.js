import express from "express";
import path from "path";
import { fileURLToPath } from "url";
import { RoomStore } from "./room-store.js";
import { debugHub } from "./debug-hub.js";
import { sessionLogStore } from "./session-log-store.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function createApp({
  speechKey,
  speechRegion = "eastus",
  speechResourceName = "",
  usePersonalVoice = false,
  httpsPort = 3443,
  speechConfig,
  configError,
  issueToken = null,
}) {
  const app = express();
  app.use(express.json());
  app.use(express.static(path.join(__dirname, "../public")));

  app.get("/", (_req, res) => {
    res.redirect("/caller/");
  });

  app.get("/api/health", (_req, res) => {
    res.json({
      ok: Boolean(speechKey && !configError),
      region: speechRegion,
      usePersonalVoice,
      configError: configError?.error || null,
      httpsPort,
    });
  });

  app.get("/api/config", (_req, res) => {
    if (configError) {
      return res.status(500).json(configError);
    }

    res.json({
      region: speechConfig.region,
      resourceName: speechConfig.resourceName,
      usePersonalVoice,
      v2Endpoint: speechConfig.v2Endpoint,
    });
  });

  app.get("/api/token", async (_req, res) => {
    if (!speechKey) {
      return res.status(500).json({ error: "SPEECH_KEY is not configured" });
    }

    if (!issueToken) {
      return res.status(500).json({ error: "Token issuer not configured" });
    }

    try {
      const result = await issueToken();
      if (result.error) {
        return res.status(result.status || 500).json({ error: result.error });
      }
      res.json({
        token: result.token,
        region: speechRegion,
        expiresIn: 600,
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  return app;
}

export function attachDebugRoutes(app, roomStore) {
  app.get("/api/debug/pipeline", (_req, res) => {
    res.json(debugHub.getSnapshot(roomStore));
  });

  app.get("/api/debug/logs", async (req, res) => {
    try {
      const { roomId, role, limit, file } = req.query;
      if (file) {
        const entries = await sessionLogStore.readFile(file, limit);
        return res.json({
          at: new Date().toISOString(),
          file,
          entries,
        });
      }

      res.json({
        at: new Date().toISOString(),
        logDir: sessionLogStore.getLogDir(),
        files: await sessionLogStore.listFiles(),
        entries: sessionLogStore.query({
          roomId,
          role,
          limit: limit ? Number(limit) : 100,
        }),
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });
}

export function attachSocketHandlers(io, roomStore = new RoomStore()) {
  io.on("connection", (socket) => {
    debugHub.log("socket-connect", { socketId: socket.id });

    socket.on("debug-pipeline-report", ({ roomId, role, snapshot }) => {
      debugHub.recordClientReport(roomId, role, snapshot);
    });

    socket.on("client-activity-log", async ({ roomId, role, entries }) => {
      const resolvedRoom = roomId || socket.data.roomId;
      const resolvedRole = role || socket.data.role;
      try {
        const saved = await sessionLogStore.append({
          roomId: resolvedRoom,
          role: resolvedRole,
          entries,
        });
        for (const entry of saved) {
          debugHub.logActivity(resolvedRoom, resolvedRole, entry);
        }
      } catch (err) {
        console.error("[activity-log] save failed:", err.message);
      }
    });

    socket.on("join-room", ({ roomId, role }) => {
      debugHub.log("join-room", { roomId, role, socketId: socket.id });
      socket.join(roomId);
      socket.data.roomId = roomId;
      socket.data.role = role;

      const status = roomStore.join(roomId, role, socket.id);
      if (!status) return;

      socket.to(roomId).emit("peer-joined", { role, socketId: socket.id });
      io.to(roomId).emit("room-status", status);
    });

    socket.on("webrtc-offer", ({ roomId, offer }) => {
      debugHub.log("webrtc-offer", { roomId, role: socket.data.role });
      socket.to(roomId).emit("webrtc-offer", { offer, from: socket.data.role });
    });

    socket.on("webrtc-answer", ({ roomId, answer }) => {
      debugHub.log("webrtc-answer", { roomId, role: socket.data.role });
      socket.to(roomId).emit("webrtc-answer", { answer, from: socket.data.role });
    });

    socket.on("webrtc-ice", ({ roomId, candidate }) => {
      debugHub.log("webrtc-ice", { roomId, role: socket.data.role, detail: "candidate" });
      socket.to(roomId).emit("webrtc-ice", { candidate, from: socket.data.role });
    });

    socket.on("disconnect", () => {
      const { roomId, role } = socket.data;
      debugHub.log("disconnect", { roomId, role, socketId: socket.id });
      if (!roomId || !role) return;

      const { deleted, status } = roomStore.leave(roomId, role);
      if (deleted) return;

      io.to(roomId).emit("room-status", status);
      socket.to(roomId).emit("peer-left", { role });
    });
  });

  return roomStore;
}
