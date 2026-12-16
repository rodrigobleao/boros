import { describe, expect, it } from "vitest";
import { type AppServerConnection, readCodexLimits } from "./codex-limits";

function server(answer: (sent: Array<Record<string, unknown>>) => string[]): {
  connect: () => AppServerConnection;
  sent: Array<Record<string, unknown>>;
  closed: () => boolean;
} {
  const sent: Array<Record<string, unknown>> = [];
  let closed = false;
  return {
    sent,
    closed: () => closed,
    connect: () => ({
      send: (m) => sent.push(m as Record<string, unknown>),
      close: () => {
        closed = true;
      },
      lines: (async function* () {
        for (const l of answer(sent)) yield l;
      })(),
    }),
  };
}

describe("readCodexLimits", () => {
  it("maps primary and secondary to the session and weekly windows", async () => {
    const s = server((sent) => {
      expect(sent.map((m) => m.method)).toEqual(["initialize"]);
      return [
        JSON.stringify({ id: 1, result: {} }),
        JSON.stringify({
          id: 2,
          result: {
            rateLimits: {
              primary: { usedPercent: 40, windowDurationMins: 300, resetsAt: 1_800_000_000 },
              secondary: { usedPercent: 10, windowDurationMins: 10080, resetsAt: 1_800_500_000 },
            },
          },
        }),
      ];
    });
    const r = await readCodexLimits(s.connect, 1000);
    expect(r.session).toEqual({
      usedPct: 40,
      windowMinutes: 300,
      resetsAt: new Date(1_800_000_000_000).toISOString(),
    });
    expect(r.weekly?.usedPct).toBe(10);
    expect(s.sent.map((m) => m.method)).toEqual(["initialize", "initialized", "account/rateLimits/read"]);
    expect(s.closed()).toBe(true);
  });

  it("rejects an unknown shape", async () => {
    const s = server(() => [
      JSON.stringify({ id: 1, result: {} }),
      JSON.stringify({ id: 2, result: { other: 1 } }),
    ]);
    await expect(readCodexLimits(s.connect, 1000)).rejects.toThrow(/unknown rate-limit shape/);
    expect(s.closed()).toBe(true);
  });

  it("rejects when the server ends without answering", async () => {
    const s = server(() => ["not json"]);
    await expect(readCodexLimits(s.connect, 1000)).rejects.toThrow(/ended without answering/);
  });

  it("times out when the server stays silent", async () => {
    const connect = (): AppServerConnection => ({
      send: () => {},
      close: () => {},
      lines: (async function* () {
        await new Promise(() => {});
        yield "";
      })(),
    });
    await expect(readCodexLimits(connect, 20)).rejects.toThrow(/did not answer/);
  });
});
