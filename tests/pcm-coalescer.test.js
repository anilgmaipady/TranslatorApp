import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { PcmCoalescer } from "../public/shared/pcm-coalescer.js";

describe("PcmCoalescer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("merges pushed chunks on flush", () => {
    const flushed = [];
    const coalescer = new PcmCoalescer((buf) => flushed.push(buf), {
      maxWaitMs: 50,
      maxBytes: 99999,
    });

    coalescer.push(new Int16Array([1, 2]).buffer);
    coalescer.push(new Int16Array([3, 4]).buffer);
    coalescer.flush();

    expect(flushed).toHaveLength(1);
    expect(new Int16Array(flushed[0])).toEqual(new Int16Array([1, 2, 3, 4]));
  });

  it("auto-flushes after maxWaitMs", () => {
    const flushed = [];
    const coalescer = new PcmCoalescer((buf) => flushed.push(buf), { maxWaitMs: 20 });

    coalescer.push(new Int16Array([9]).buffer);
    expect(flushed).toHaveLength(0);

    vi.advanceTimersByTime(20);
    expect(flushed).toHaveLength(1);
  });

  it("flushes immediately when maxBytes reached", () => {
    const flushed = [];
    const coalescer = new PcmCoalescer((buf) => flushed.push(buf), { maxBytes: 4 });

    coalescer.push(new Int16Array([1, 2]).buffer);
    expect(flushed).toHaveLength(1);
  });

  it("reset clears pending data without flushing", () => {
    const flushed = [];
    const coalescer = new PcmCoalescer((buf) => flushed.push(buf));
    coalescer.push(new Int16Array([1]).buffer);
    coalescer.reset();
    coalescer.flush();
    expect(flushed).toHaveLength(0);
  });

  it("ignores empty buffers", () => {
    const flushed = [];
    const coalescer = new PcmCoalescer((buf) => flushed.push(buf));
    coalescer.push(new ArrayBuffer(0));
    coalescer.flush();
    expect(flushed).toHaveLength(0);
  });
});
