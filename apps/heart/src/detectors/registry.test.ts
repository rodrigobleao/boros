import type { Detector, DetectorInput, Signal } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { DetectorRegistry } from "./registry";

const at = (minute: number): DetectorInput => ({
  now: new Date(Date.parse("2026-12-10T10:00:00Z") + minute * 60_000),
  events: [],
});

/** A detector that sees what `firing` says, with a quiet check the test controls. */
function fake(name = "fake") {
  const state = { firing: true, quiet: false, severity: "warning" as Signal["severity"], throws: false };
  const detector: Detector = {
    name,
    detect: () => {
      if (state.throws) throw new Error("broken");
      return state.firing
        ? [
            {
              detector: name,
              key: "app",
              project: "app",
              card: null,
              severity: state.severity,
              summary: "something",
              evidence: { events: [1], facts: { n: 1 } },
              quiet: () => state.quiet,
            },
          ]
        : [];
    },
  };
  return { state, detector };
}

function registry() {
  const problems: string[] = [];
  return { problems, r: new DetectorRegistry((_e, where) => problems.push(where)) };
}

describe("detector registry", () => {
  it("raises the same condition seen on two ticks as one signal", () => {
    const { r } = registry();
    const f = fake();
    r.register(f.detector);
    expect(r.run(at(0)).raised).toHaveLength(1);
    expect(r.run(at(1)).raised).toEqual([]);
    expect(r.open()).toHaveLength(1);
    expect(r.open()[0]).toMatchObject({
      key: "app",
      severity: "warning",
      evidence: { events: [1] },
      openedAt: at(0).now.toISOString(),
      seenAt: at(1).now.toISOString(),
    });
  });

  it("keeps a signal no longer detected open until its quiet check holds", () => {
    const { r } = registry();
    const f = fake();
    r.register(f.detector);
    r.run(at(0));
    f.state.firing = false;
    expect(r.run(at(1)).cleared).toEqual([]);
    expect(r.open()).toHaveLength(1);
    f.state.quiet = true;
    expect(r.run(at(2)).cleared.map((s) => s.key)).toEqual(["app"]);
    expect(r.open()).toEqual([]);
  });

  it("raises the condition again once it was cleared and comes back", () => {
    const { r } = registry();
    const f = fake();
    r.register(f.detector);
    r.run(at(0));
    f.state.firing = false;
    f.state.quiet = true;
    r.run(at(1));
    f.state.firing = true;
    expect(r.run(at(2)).raised).toHaveLength(1);
  });

  it("follows the latest severity of an open signal without raising it again", () => {
    const { r } = registry();
    const f = fake();
    r.register(f.detector);
    r.run(at(0));
    f.state.severity = "critical";
    expect(r.run(at(1)).raised).toEqual([]);
    expect(r.open()[0]?.severity).toBe("critical");
  });

  it("reports a detector that throws, keeps its open signals and runs the others", () => {
    const { r, problems } = registry();
    const broken = fake("broken");
    const other = fake("other");
    r.register(broken.detector).register(other.detector);
    r.run(at(0));
    broken.state.throws = true;
    broken.state.quiet = true;
    const pass = r.run(at(1));
    expect(problems).toEqual(["the broken detector"]);
    expect(pass.cleared).toEqual([]);
    expect(r.open().map((s) => s.detector)).toEqual(["broken", "other"]);
  });

  it("keeps signals of two detectors with the same key apart", () => {
    const { r } = registry();
    r.register(fake("a").detector).register(fake("b").detector);
    expect(r.run(at(0)).raised.map((s) => s.detector)).toEqual(["a", "b"]);
  });

  it("refuses two detectors with one name", () => {
    const { r } = registry();
    r.register(fake().detector);
    expect(() => r.register(fake().detector)).toThrow(/already registered/);
  });
});

describe("a detector added after the registry is built (boros#1424)", () => {
  it("registers once and runs with the others", () => {
    const { r } = registry();
    const f = fake("late");
    expect(r.registerOnce(f.detector)).toBe(true);
    expect(r.registerOnce(fake("late").detector)).toBe(false);
    expect(r.names()).toEqual(["late"]);
    expect(r.run(at(0)).raised).toHaveLength(1);
  });
});
