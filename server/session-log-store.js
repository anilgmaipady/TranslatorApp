import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOG_DIR = path.join(__dirname, "../logs");
const MAX_MEMORY = 1000;

export class SessionLogStore {
  constructor() {
    this.memory = [];
    this.dirReady = null;
  }

  ensureDir() {
    if (!this.dirReady) {
      this.dirReady = fs.mkdir(LOG_DIR, { recursive: true });
    }
    return this.dirReady;
  }

  sanitizeRoomId(roomId) {
    return String(roomId || "unknown")
      .replace(/[^a-zA-Z0-9_-]/g, "_")
      .slice(0, 64);
  }

  normalizeEntry({ roomId, role, entry }) {
    return {
      at: entry.at || new Date().toISOString(),
      roomId: roomId || entry.roomId || "unknown",
      role: role || entry.role || "unknown",
      source: entry.source || "app",
      level: entry.level || "info",
      message: String(entry.message ?? ""),
    };
  }

  async append({ roomId, role, entries }) {
    if (!entries?.length) return [];

    await this.ensureDir();
    const safeRoom = this.sanitizeRoomId(roomId);
    const day = new Date().toISOString().slice(0, 10);
    const filePath = path.join(LOG_DIR, `${safeRoom}-${day}.jsonl`);
    const stamped = entries.map((entry) => this.normalizeEntry({ roomId, role, entry }));

    const lines = stamped.map((entry) => `${JSON.stringify(entry)}\n`).join("");
    await fs.appendFile(filePath, lines, "utf8");

    for (const entry of stamped) {
      this.memory.unshift(entry);
    }
    if (this.memory.length > MAX_MEMORY) {
      this.memory.length = MAX_MEMORY;
    }

    return stamped;
  }

  query({ roomId, role, limit = 100 } = {}) {
    let results = this.memory;
    if (roomId) results = results.filter((entry) => entry.roomId === roomId);
    if (role) results = results.filter((entry) => entry.role === role);
    return results.slice(0, Math.min(Number(limit) || 100, 500));
  }

  async listFiles() {
    await this.ensureDir();
    const names = await fs.readdir(LOG_DIR);
    return names.filter((name) => name.endsWith(".jsonl")).sort().reverse();
  }

  async readFile(filename, limit = 200) {
    const safeName = path.basename(filename);
    if (!safeName.endsWith(".jsonl")) {
      throw new Error("Invalid log file name");
    }
    const filePath = path.join(LOG_DIR, safeName);
    const content = await fs.readFile(filePath, "utf8");
    const lines = content.split("\n").filter(Boolean);
    const slice = lines.slice(-Math.min(Number(limit) || 200, 1000));
    return slice.map((line) => JSON.parse(line));
  }

  getLogDir() {
    return LOG_DIR;
  }
}

export const sessionLogStore = new SessionLogStore();
