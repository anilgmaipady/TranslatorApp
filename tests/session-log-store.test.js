import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import { SessionLogStore } from "../server/session-log-store.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOG_DIR = path.join(__dirname, "../logs");

describe("SessionLogStore", () => {
  let store;

  beforeEach(() => {
    store = new SessionLogStore();
  });

  afterEach(async () => {
    await fs.rm(LOG_DIR, { recursive: true, force: true });
  });

  it("appends entries to memory and jsonl file", async () => {
    const roomId = `test-room-${Date.now()}`;
    const saved = await store.append({
      roomId,
      role: "caller",
      entries: [{ source: "app", level: "info", message: "Joined room" }],
    });

    expect(saved).toHaveLength(1);
    expect(saved[0].message).toBe("Joined room");
    expect(saved[0].roomId).toBe(roomId);

    const files = await store.listFiles();
    const fileForRoom = files.find((name) => name.startsWith(`${roomId}-`));
    expect(fileForRoom).toBeTruthy();

    const fromDisk = await store.readFile(fileForRoom);
    expect(fromDisk[0].message).toBe("Joined room");
  });

  it("queries by room and role", async () => {
    await store.append({
      roomId: "room-a",
      role: "caller",
      entries: [{ message: "caller log" }],
    });
    await store.append({
      roomId: "room-b",
      role: "callee",
      entries: [{ message: "callee log" }],
    });

    expect(store.query({ roomId: "room-a" })).toHaveLength(1);
    expect(store.query({ role: "callee" })[0].message).toBe("callee log");
  });
});
