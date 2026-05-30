import { describe, it, expect } from "vitest";
import { RoomStore } from "../server/room-store.js";

describe("RoomStore", () => {
  it("tracks caller and callee independently", () => {
    const store = new RoomStore();
    expect(store.join("room-1", "caller", "s1")).toEqual({
      callerConnected: true,
      calleeConnected: false,
    });
    expect(store.join("room-1", "callee", "s2")).toEqual({
      callerConnected: true,
      calleeConnected: true,
    });
    expect(store.isBothConnected("room-1")).toBe(true);
  });

  it("deletes empty rooms on leave", () => {
    const store = new RoomStore();
    store.join("room-1", "caller", "s1");
    const result = store.leave("room-1", "caller");
    expect(result.deleted).toBe(true);
    expect(store.getStatus("room-1").callerConnected).toBe(false);
  });

  it("keeps room when one peer remains", () => {
    const store = new RoomStore();
    store.join("room-1", "caller", "s1");
    store.join("room-1", "callee", "s2");
    const result = store.leave("room-1", "caller");
    expect(result.deleted).toBe(false);
    expect(result.status).toEqual({
      callerConnected: false,
      calleeConnected: true,
    });
  });

  it("ignores invalid join", () => {
    const store = new RoomStore();
    expect(store.join("", "caller", "s1")).toBeNull();
  });
});
