import { describe, expect, it } from "vitest";
import { PsProcessTable, parseCpuTime, parsePs } from "./processes";

const PS = [
  "    1     0 Thu Dec 10 08:00:00 2026   1:02.50",
  "  100     1 Thu Dec 10 10:00:00 2026   0:03.00",
  "  200   100 Thu Dec 10 10:05:00 2026   0:10.00",
  "  201   200 Thu Dec 10 10:05:01 2026   0:20.25",
  "  150   100 Thu Dec 10 10:01:00 2026   0:00.00",
  "garbage line",
].join("\n");

function table(ps = () => PS) {
  const signalled: number[] = [];
  const t = new PsProcessTable({ ps, signal: (pid) => signalled.push(pid), cacheMs: 0 });
  return { t, signalled };
}

describe("PsProcessTable (HEART-122)", () => {
  it("reads CPU times as ps prints them on macOS and Linux", () => {
    expect(parseCpuTime("0:03.00")).toBe(3_000);
    expect(parseCpuTime("1:02:03")).toBe(3_723_000);
    expect(parseCpuTime("2-00:00:01")).toBe(172_801_000);
    expect(parseCpuTime("soon")).toBeNull();
  });

  it("leaves out lines that do not parse", () => {
    expect(parsePs(PS).map((r) => r.pid)).toEqual([1, 100, 200, 201, 150]);
  });

  it("counts a process's whole tree's CPU and keeps its start time", () => {
    const { t } = table();
    expect(t.read(200)).toEqual({
      pid: 200,
      startedAt: Date.parse("Thu Dec 10 10:05:00 2026"),
      cpuMs: 30_250,
    });
    expect(t.read(999)).toBeNull();
  });

  it("finds a process started after the cached snapshot", () => {
    let out = PS;
    const t = new PsProcessTable({ ps: () => out, now: () => 0 });
    t.read(100);
    out = `${PS}\n  300   100 Thu Dec 10 10:10:00 2026   0:01.00`;
    expect(t.read(300)?.pid).toBe(300);
  });

  it("lists a process's children oldest first", () => {
    const { t } = table();
    expect(t.children(100).map((p) => p.pid)).toEqual([150, 200]);
  });

  it("kills a process with its tree, children first", () => {
    const { t, signalled } = table();
    t.kill(200);
    expect(signalled).toEqual([201, 200]);
  });

  it("throws when ps cannot run, so no sample rests on a table it did not read", () => {
    const { t } = table(() => {
      throw new Error("ps: not permitted");
    });
    expect(() => t.read(1)).toThrow(/not permitted/);
  });
});
