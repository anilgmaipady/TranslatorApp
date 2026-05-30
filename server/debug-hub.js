/**
 * Server-side signaling debug — logs room/WebRTC events and stores client pipeline reports.
 */

const MAX_EVENTS = 200;
const MAX_REPORTS_PER_ROOM = 20;

export class DebugHub {
  constructor() {
    this.events = [];
    this.roomReports = new Map();
  }

  log(type, detail = {}) {
    const entry = {
      at: new Date().toISOString(),
      type,
      ...detail,
    };
    this.events.unshift(entry);
    if (this.events.length > MAX_EVENTS) this.events.length = MAX_EVENTS;

    const parts = [`[signaling] ${type}`];
    if (detail.roomId) parts.push(`room=${detail.roomId}`);
    if (detail.role) parts.push(`role=${detail.role}`);
    if (detail.detail) parts.push(detail.detail);
    console.log(parts.join(" "));
  }

  recordClientReport(roomId, role, snapshot) {
    if (!roomId || !role || !snapshot) return;
    if (!this.roomReports.has(roomId)) {
      this.roomReports.set(roomId, { caller: [], callee: [] });
    }
    const room = this.roomReports.get(roomId);
    const bucket = room[role] || [];
    bucket.unshift({
      at: snapshot.at,
      counters: snapshot.counters,
      diagnosis: snapshot.diagnosis,
    });
    if (bucket.length > MAX_REPORTS_PER_ROOM) bucket.length = MAX_REPORTS_PER_ROOM;
    room[role] = bucket;

    console.log(
      `[pipeline:${role}@${roomId}] mic→az=${snapshot.counters?.micToAzureBytes || 0}B synth=${snapshot.counters?.azureSynthBytes || 0}B pcm→rtc=${snapshot.counters?.pcmToWebRtcBytes || 0}B rtp↑=${snapshot.counters?.rtpSentBytes || 0} rtp↓=${snapshot.counters?.rtpReceivedBytes || 0} | ${snapshot.diagnosis}`
    );
  }

  logActivity(roomId, role, entry) {
    const level = entry.level === "error" ? "error" : entry.level === "success" ? "success" : "info";
    console.log(
      `[activity:${role}@${roomId}] [${entry.source}] ${entry.message}`
    );
    this.events.unshift({
      at: entry.at,
      type: "client-activity",
      roomId,
      role,
      source: entry.source,
      level,
      message: entry.message,
    });
    if (this.events.length > MAX_EVENTS) this.events.length = MAX_EVENTS;
  }

  getSnapshot(roomStore) {
    const rooms = {};
    for (const [roomId, data] of this.roomReports.entries()) {
      rooms[roomId] = {
        caller: data.caller[0] || null,
        callee: data.callee[0] || null,
      };
    }

    const roomsLive = {};
    if (roomStore?.rooms) {
      for (const [id, room] of roomStore.rooms.entries()) {
        roomsLive[id] = { caller: Boolean(room.caller), callee: Boolean(room.callee) };
      }
    }

    return {
      at: new Date().toISOString(),
      recentSignaling: this.events.slice(0, 40),
      pipelineByRoom: rooms,
      roomsLive,
      activityLogApi: "/api/debug/logs",
    };
  }
}

export const debugHub = new DebugHub();
