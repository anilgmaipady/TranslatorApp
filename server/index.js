import "dotenv/config";
import express from "express";
import { createServer } from "http";
import { Server } from "socket.io";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;

const SPEECH_KEY = process.env.SPEECH_KEY;
const SPEECH_REGION = process.env.SPEECH_REGION || "eastus";
const SPEECH_RESOURCE_NAME = process.env.SPEECH_RESOURCE_NAME;
const USE_PERSONAL_VOICE = process.env.USE_PERSONAL_VOICE === "true";

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer, { cors: { origin: "*" } });

app.use(express.json());
app.use(express.static(path.join(__dirname, "../public")));

app.get("/", (_req, res) => {
  res.redirect("/caller/");
});

app.get("/api/health", (_req, res) => {
  res.json({
    ok: Boolean(SPEECH_KEY && SPEECH_RESOURCE_NAME),
    region: SPEECH_REGION,
    usePersonalVoice: USE_PERSONAL_VOICE,
  });
});

app.get("/api/config", (_req, res) => {
  if (!SPEECH_KEY || !SPEECH_RESOURCE_NAME) {
    return res.status(500).json({
      error: "Missing SPEECH_KEY or SPEECH_RESOURCE_NAME in server .env",
    });
  }

  res.json({
    region: SPEECH_REGION,
    resourceName: SPEECH_RESOURCE_NAME,
    usePersonalVoice: USE_PERSONAL_VOICE,
    v2Endpoint: `wss://${SPEECH_RESOURCE_NAME}.cognitiveservices.azure.com/stt/speech/universal/v2`,
  });
});

app.get("/api/token", async (_req, res) => {
  if (!SPEECH_KEY) {
    return res.status(500).json({ error: "SPEECH_KEY is not configured" });
  }

  try {
    const response = await fetch(
      `https://${SPEECH_REGION}.api.cognitive.microsoft.com/sts/v1.0/issueToken`,
      {
        method: "POST",
        headers: {
          "Ocp-Apim-Subscription-Key": SPEECH_KEY,
          "Content-Type": "application/x-www-form-urlencoded",
        },
      }
    );

    if (!response.ok) {
      const body = await response.text();
      return res.status(response.status).json({ error: body });
    }

    const token = await response.text();
    res.json({ token, region: SPEECH_REGION, expiresIn: 600 });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const rooms = new Map();

io.on("connection", (socket) => {
  socket.on("join-room", ({ roomId, role }) => {
    if (!roomId || !role) return;

    socket.join(roomId);
    socket.data.roomId = roomId;
    socket.data.role = role;

    if (!rooms.has(roomId)) {
      rooms.set(roomId, { caller: null, callee: null });
    }

    const room = rooms.get(roomId);
    room[role] = socket.id;

    socket.to(roomId).emit("peer-joined", { role, socketId: socket.id });
    io.to(roomId).emit("room-status", {
      callerConnected: Boolean(room.caller),
      calleeConnected: Boolean(room.callee),
    });
  });

  socket.on("webrtc-offer", ({ roomId, offer }) => {
    socket.to(roomId).emit("webrtc-offer", { offer, from: socket.data.role });
  });

  socket.on("webrtc-answer", ({ roomId, answer }) => {
    socket.to(roomId).emit("webrtc-answer", { answer, from: socket.data.role });
  });

  socket.on("webrtc-ice", ({ roomId, candidate }) => {
    socket.to(roomId).emit("webrtc-ice", { candidate, from: socket.data.role });
  });

  socket.on("disconnect", () => {
    const { roomId, role } = socket.data;
    if (!roomId || !role) return;

    const room = rooms.get(roomId);
    if (room) {
      room[role] = null;
      if (!room.caller && !room.callee) {
        rooms.delete(roomId);
      } else {
        io.to(roomId).emit("room-status", {
          callerConnected: Boolean(room.caller),
          calleeConnected: Boolean(room.callee),
        });
        socket.to(roomId).emit("peer-left", { role });
      }
    }
  });
});

httpServer.listen(PORT, () => {
  console.log(`Azure Live Interpreter demo running at http://localhost:${PORT}`);
  console.log(`  Caller app: http://localhost:${PORT}/caller/`);
  console.log(`  Callee app: http://localhost:${PORT}/callee/`);

  if (!SPEECH_KEY || !SPEECH_RESOURCE_NAME) {
    console.warn("\nWarning: Copy .env.example to .env and set SPEECH_KEY + SPEECH_RESOURCE_NAME\n");
  }
});
