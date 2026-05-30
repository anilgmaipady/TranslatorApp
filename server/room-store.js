export class RoomStore {
  constructor() {
    this.rooms = new Map();
  }

  join(roomId, role, socketId) {
    if (!roomId || !role) return null;

    if (!this.rooms.has(roomId)) {
      this.rooms.set(roomId, { caller: null, callee: null });
    }

    const room = this.rooms.get(roomId);
    room[role] = socketId;
    return this.getStatus(roomId);
  }

  leave(roomId, role) {
    const room = this.rooms.get(roomId);
    if (!room || !role) return { deleted: false, status: null };

    room[role] = null;
    const empty = !room.caller && !room.callee;
    if (empty) {
      this.rooms.delete(roomId);
      return { deleted: true, status: null };
    }

    return { deleted: false, status: this.getStatus(roomId) };
  }

  getStatus(roomId) {
    const room = this.rooms.get(roomId);
    if (!room) {
      return { callerConnected: false, calleeConnected: false };
    }
    return {
      callerConnected: Boolean(room.caller),
      calleeConnected: Boolean(room.callee),
    };
  }

  isBothConnected(roomId) {
    const status = this.getStatus(roomId);
    return status.callerConnected && status.calleeConnected;
  }
}
