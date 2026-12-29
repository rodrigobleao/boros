import { describe, expect, it } from "vitest";
import { isSameRefusal, readWhatRefusalIsAbout } from "../refusal.ts";

const byGate = (detail: string, gate = "tests", step = 1) =>
  readWhatRefusalIsAbout({ kind: "gate_failed", gate, detail }, step);

const byClash = (paths: string[], step = 1) =>
  readWhatRefusalIsAbout({ kind: "conflict", clashing: { count: paths.length, paths } }, step);

const byRun = (step = 1) => readWhatRefusalIsAbout({ kind: "run_failed", why: "src/a.ts:1 is wrong" }, step);

describe("what a refusal is about", () => {
  it.each(["gate_failed", "change_refused", "broken_after_rebase"] as const)(
    "is the gate and the lines that its detail names, each once and in one order, when it is %s",
    (kind) => {
      const detail = "src/b.ts:12:3 is wrong\nsrc/a.ts:7 is wrong\nsrc/b.ts:12:9 is wrong";
      expect(readWhatRefusalIsAbout({ kind, gate: "tests", detail }, 2)).toEqual({
        kind: "gate",
        gate: "tests",
        step: 2,
        lines: ["src/a.ts:7", "src/b.ts:12"],
      });
    },
  );

  it("is the files that a clash with the trunk names, each once and in one order", () => {
    expect(byClash(["src/b.ts", "src/a.ts", "src/b.ts"])).toEqual({
      kind: "clash",
      step: 1,
      lines: ["src/a.ts", "src/b.ts"],
    });
    expect(readWhatRefusalIsAbout({ kind: "conflict" }, 1)).toEqual({ kind: "clash", step: 1, lines: [] });
  });

  it("is the run and no line, whether it gave up or passed its limit, whatever it says", () => {
    const why = "src/a.ts:1 is wrong";
    const ofRun = { kind: "run", step: 1, lines: [] };
    expect(readWhatRefusalIsAbout({ kind: "run_failed", why }, 1)).toEqual(ofRun);
    expect(readWhatRefusalIsAbout({ kind: "past_limit", why, timeWentTo: "model" }, 1)).toEqual(ofRun);
  });

  it("holds no mark that a check prints right before a path, so a line is the same with one and without", () => {
    expect(byGate("at price (src/a.ts:7:3)\n./src/b.ts:12").lines).toEqual(["src/a.ts:7", "src/b.ts:12"]);
  });

  it.each([
    "Start at 14:23:05",
    "2026-12-27T14:23:05.123Z the check failed",
    "connect ECONNREFUSED 127.0.0.1:53211",
    "connect ECONNREFUSED ::1:53211",
    "GET http://localhost:53211/orders",
    "GET localhost:53211",
    "(:3",
  ])("holds no time and no address, which another round prints otherwise: %s", (printed) => {
    expect(byGate(printed).lines).toEqual([]);
  });

  it.each(["localhost.ts:3", "src/localhost:3", "2026-12-27T14.ts:3", "T1:3", "Makefile:3", "données/é:3"])(
    "holds a file whose name only looks like one: %s",
    (printed) => {
      expect(byGate(printed).lines).toEqual([printed]);
    },
  );
});

describe("two refusals", () => {
  const ofTwoLines = byGate("src/a.ts:1 src/b.ts:2");

  it.each([
    ["the same gate and lines, printed in another order", byGate("src/b.ts:2 src/a.ts:1"), true],
    ["the same gate and lines at another step", byGate("src/a.ts:1 src/b.ts:2", "tests", 0), true],
    ["the same gate and fewer lines", byGate("src/a.ts:1"), false],
    ["the same gate and more lines", byGate("src/a.ts:1 src/b.ts:2 src/c.ts:3"), false],
    ["the same gate and as many lines, of which one is another", byGate("src/a.ts:1 src/b.ts:3"), false],
    ["another gate and the same lines", byGate("src/a.ts:1 src/b.ts:2", "types"), false],
    ["the same gate and no line", byGate("2 failed"), false],
  ])("are compared by who refused and the lines: %s", (_what, other, isSame) => {
    expect(isSameRefusal(ofTwoLines, other)).toBe(isSame);
    expect(isSameRefusal(other, ofTwoLines)).toBe(isSame);
  });

  it("that name one line are the same at another step too", () => {
    expect(isSameRefusal(byGate("src/a.ts:1"), byGate("src/a.ts:1", "tests", 0))).toBe(true);
  });

  it.each([
    ["a gate", byGate("1 failed"), byGate("2 failed"), byGate("1 failed", "tests", 0)],
    ["a clash", byClash([]), byClash([]), byClash([], 0)],
    ["a run", byRun(), byRun(), byRun(0)],
  ])("that name no line are the same only at the same step: of %s", (_who, one, again, elsewhere) => {
    expect(isSameRefusal(one, again)).toBe(true);
    expect(isSameRefusal(one, elsewhere)).toBe(false);
  });

  it("that name no line are never the same when others refused", () => {
    expect(isSameRefusal(byGate("1 failed"), byRun())).toBe(false);
    expect(isSameRefusal(byRun(), byGate("1 failed"))).toBe(false);
    expect(isSameRefusal(byClash([]), byGate("1 failed"))).toBe(false);
    expect(isSameRefusal(byClash([]), byRun())).toBe(false);
  });
});
