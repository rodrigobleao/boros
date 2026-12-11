import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Project } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { Db } from "../db/database";
import { DbOutbox } from "../github/outbox";
import { type BootProbeDeps, outboxRoundTrip, probeBoot, requestRollback } from "./boot-probe";
import { ProblemBurst } from "./boot-probe-burst";
import { MAX_BOOT_ATTEMPTS } from "./deploy-guard";

const project = (slug: string): Project => ({
  slug,
  name: slug,
  repos: [{ name: "web", path: "/x", github: `acme/${slug}` }],
});

function deps(over: Partial<BootProbeDeps> = {}): BootProbeDeps & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    projects: () => [project("a"), project("b")],
    listCards: async (p) => {
      calls.push(`list ${p.slug}`);
      return [];
    },
    roundTrip: (p) => {
      calls.push(`round trip ${p.slug}`);
    },
    tick: async () => {
      calls.push("tick");
    },
    offline: async () => false,
    wait: async () => {},
    ...over,
  };
}

describe("probeBoot", () => {
  it("passes after each project's listing and round trip, then one full tick", async () => {
    const d = deps();
    expect(await probeBoot(d)).toEqual({ ok: true });
    expect(d.calls).toEqual(["list a", "round trip a", "list b", "round trip b", "tick"]);
  });

  it("fails after its tries, naming the step that failed", async () => {
    let tries = 0;
    const d = deps({
      roundTrip: (p) => {
        if (p.slug === "b") {
          tries += 1;
          throw new Error("read back something else");
        }
      },
    });
    expect(await probeBoot({ ...d, tries: 3 })).toEqual({
      ok: false,
      why: "b: writing and reading back: read back something else",
    });
    expect(tries).toBe(3);
  });

  it("fails when the tick throws", async () => {
    const d = deps({
      tick: async () => {
        throw new Error("tick broke");
      },
    });
    expect(await probeBoot(d)).toEqual({ ok: false, why: "the first full tick: tick broke" });
  });

  it("waits for the connection instead of counting an offline failure", async () => {
    let calls = 0;
    const d = deps({
      listCards: async () => {
        calls += 1;
        if (calls <= 5) throw new Error("fetch failed");
        return [];
      },
      offline: async () => true,
    });
    expect(await probeBoot({ ...d, tries: 2 })).toEqual({ ok: true });
    expect(calls).toBeGreaterThan(5);
  });

  it("gives no verdict once the heart stopped", async () => {
    expect(await probeBoot(deps({ stopped: () => true }))).toEqual({ ok: null });
  });
});

describe("outboxRoundTrip", () => {
  it("writes, reads back and leaves nothing a replay could send", () => {
    const db = new Db(":memory:");
    outboxRoundTrip(db, "acme/a", new Date("2026-12-11T10:00:00Z"));
    expect(new DbOutbox(db).leftBy("")).toEqual([]);
  });
});

describe("requestRollback", () => {
  it("uses up the update's boots so the deploy guard rolls it back, keeping why", () => {
    const home = tempDir("boot-probe-home");
    const file = join(home, "deploy.json");
    writeFileSync(file, JSON.stringify({ from: "a", to: "b", at: "x", attempts: 1, toTag: "v0.4.2" }));
    expect(requestRollback(home, "failed its boot probe")).toBe(true);
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({
      toTag: "v0.4.2",
      attempts: MAX_BOOT_ATTEMPTS,
      reason: "failed its boot probe",
    });
  });

  it("does nothing without an update to roll back", () => {
    const home = tempDir("boot-probe-home");
    expect(requestRollback(home, "why")).toBe(false);
    expect(existsSync(join(home, "deploy.json"))).toBe(false);
  });
});

describe("ProblemBurst", () => {
  const since = new Date("2026-12-11T10:00:00Z");
  const at = (s: number) => new Date(since.getTime() + s * 1000);

  it("fires once when the same problem reaches the burst size within the window", () => {
    const fired: Array<[string, number]> = [];
    const burst = new ProblemBurst({
      since,
      windowMs: 60_000,
      size: 3,
      onBurst: (t, n) => fired.push([t, n]),
    });
    burst.seen("x", at(1));
    burst.seen("y", at(2));
    burst.seen("x", at(3));
    expect(fired).toEqual([]);
    burst.seen("x", at(4));
    burst.seen("x", at(5));
    expect(fired).toEqual([["x", 3]]);
  });

  it("ignores problems outside the window", () => {
    const fired: string[] = [];
    const burst = new ProblemBurst({ since, windowMs: 10_000, size: 2, onBurst: (t) => fired.push(t) });
    burst.seen("x", at(-1));
    burst.seen("x", at(5));
    burst.seen("x", at(11));
    expect(fired).toEqual([]);
  });
});
