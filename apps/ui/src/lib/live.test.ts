import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Live } from "./live";

/** A WebSocket the test opens and closes by hand. */
class FakeSocket {
  static all: FakeSocket[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  send(): void {}
}

const socket = (n: number) => FakeSocket.all[n] as FakeSocket;

function setup() {
  const qc = new QueryClient();
  qc.setQueryData(["feast"], { update: { state: "draining" } });
  new Live(qc).connect();
  const stale = () => qc.getQueryState(["feast"])?.isInvalidated;
  return { stale };
}

describe("Live", () => {
  beforeEach(() => {
    FakeSocket.all = [];
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.stubGlobal("location", { protocol: "http:", host: "boros.test" });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("refetches the feast state when it reconnects after the heart restarts", () => {
    const { stale } = setup();
    socket(0).onopen?.();
    socket(0).onclose?.();
    vi.advanceTimersByTime(500);
    socket(1).onopen?.();
    expect(stale()).toBe(true);
  });

  it("refetches on the first connection that follows a failed one", () => {
    const { stale } = setup();
    socket(0).onclose?.();
    vi.advanceTimersByTime(500);
    socket(1).onopen?.();
    expect(stale()).toBe(true);
  });

  it("refetches nothing on its first connection", () => {
    const { stale } = setup();
    socket(0).onopen?.();
    expect(stale()).toBe(false);
  });
});
