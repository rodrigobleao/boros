import { Card } from "@boros/shared";
import { describe, expect, it } from "vitest";
import type { QueuedWrite } from "../reconcile/cached-backend";
import type { OutboxEntry } from "./connectivity";
import { type ResyncPorts, resyncCard, resyncWrites, savedPullRequestNumber } from "./resync";

const card = (extra: Record<string, unknown> = {}): Card =>
  Card.parse({
    id: "APP-1",
    project: "app",
    title: "Reset",
    repo: "web",
    type: "feat",
    risk: "low",
    version: "v1",
    skills: [],
    dependsOn: [],
    consumes: [],
    produces: [],
    writeScope: ["src/**"],
    tokenBudget: 1000,
    acceptance: ["it works"],
    createdAt: "2026-12-01T00:00:00Z",
    status: "in_progress",
    ...extra,
  });

describe("resyncCard", () => {
  it("stops a card closed on GitHub", () => {
    const r = resyncCard(card(), card(), card({ status: "done" }));
    expect(r).toMatchObject({ kind: "gone" });
  });

  it("stops a card deleted on GitHub", () => {
    expect(resyncCard(card(), card(), null)).toMatchObject({ kind: "gone" });
  });

  it("lets a status the user set on GitHub win", () => {
    const r = resyncCard(card(), card(), card({ status: "blocked" }));
    expect(r).toMatchObject({ kind: "status", status: "blocked" });
  });

  it("takes a field changed on one side only", () => {
    const base = card();
    const r = resyncCard(base, card({ title: "Ours" }), card({ risk: "high" }));
    expect(r.kind === "merged" && r.card.risk).toBe("high");
    expect(r.kind === "merged" && r.conflicts).toEqual([]);
  });

  it("keeps GitHub's value of a field both sides changed and reports it", () => {
    const base = card();
    const r = resyncCard(base, card({ writeScope: ["a/**"] }), card({ writeScope: ["b/**"] }));
    if (r.kind !== "merged") throw new Error("expected a merge");
    expect(r.card.writeScope).toEqual(["b/**"]);
    expect(r.conflicts).toEqual(["writeScope"]);
    expect(r.refang).toContain("- b/**");
  });

  it("sends a changed acceptance criterion back to the fang", () => {
    const r = resyncCard(card(), card(), card({ acceptance: ["it works", "and fast"] }));
    expect(r.kind === "merged" && r.refang).toContain("2. and fast");
  });

  it("reports a dependency added on GitHub", () => {
    const r = resyncCard(card(), card(), card({ dependsOn: ["#9"] }));
    expect(r.kind === "merged" && r.newDependencies).toEqual(["#9"]);
  });
});

function ports(theirs: Card[], extra: Partial<ResyncPorts> = {}) {
  const calls: string[] = [];
  const p: ResyncPorts = {
    touched: () => [],
    base: () => null,
    ours: () => card(),
    theirs: async () => theirs,
    pullRequestGone: async () => null,
    stop: (_p, c, why) => void calls.push(`stop ${c}: ${why}`),
    stopAtSafePoint: (_p, c) => void calls.push(`safe ${c}`),
    refang: (_p, c) => void calls.push(`refang ${c}`),
    waitFor: (_p, c, deps) => void calls.push(`wait ${c} ${deps.join(",")}`),
    ...extra,
  };
  return { p, calls };
}

const entry = (key: string, write: QueuedWrite): OutboxEntry<QueuedWrite> => ({ key, write });
const status = (key: string, s: "review" | "done" = "review") =>
  entry(key, { kind: "setStatus", project: "app", card: card(), status: s });

describe("resyncWrites", () => {
  it("drops the queued writes of a card closed on GitHub and stops it", async () => {
    const { p, calls } = ports([card({ status: "done" })]);
    const r = await resyncWrites([status("k1")], p);
    expect(r.entries).toEqual([]);
    expect(calls[0]).toMatch(/^stop APP-1/);
    expect(r.report[0]).toMatch(/closed on GitHub/);
  });

  it("drops the heart's status writes when the user set another status", async () => {
    const { p, calls } = ports([card({ status: "blocked" })]);
    const r = await resyncWrites(
      [status("k1"), entry("k2", { kind: "comment", project: "app", card: card(), body: "x" })],
      p,
    );
    expect(r.entries.map((e) => e.key)).toEqual(["k2"]);
    expect(calls).toEqual(["safe APP-1"]);
  });

  it("rewrites a queued edit onto GitHub's version and reports a two-sided conflict on scope", async () => {
    const ours = card({ writeScope: ["a/**"] });
    const { p, calls } = ports([card({ writeScope: ["b/**"] })], { ours: () => ours, base: () => card() });
    const r = await resyncWrites(
      [entry("k1", { kind: "updateCard", project: "app", card: ours, base: card() })],
      p,
    );
    expect(r.report[0]).toMatch(/changed on both sides \(writeScope\)/);
    expect(calls).toContain("refang APP-1");
    const kept = r.entries[0]?.write;
    expect(kept?.kind === "updateCard" && kept.card.writeScope).toEqual(["b/**"]);
  });

  it("makes a queued card wait for a dependency added on GitHub", async () => {
    const { p, calls } = ports([card({ dependsOn: ["#9"] })], {
      touched: () => [{ project: "app", card: "APP-1" }],
    });
    const r = await resyncWrites([], p);
    expect(calls).toEqual(["wait APP-1 #9"]);
    expect(r.report[0]).toMatch(/waits for #9/);
  });

  it("stops a card whose pull request was closed on GitHub", async () => {
    const { p, calls } = ports([card()], {
      pullRequestGone: async () => "its pull request #4 was closed on GitHub",
    });
    const r = await resyncWrites([status("k1")], p);
    expect(r.entries).toEqual([]);
    expect(calls[0]).toMatch(/pull request #4 was closed/);
  });

  it("keeps a card started offline running, with its status writes, when GitHub still holds the status before them", async () => {
    // The card was Ready on GitHub; offline, the heart started it and queued the move to In progress.
    const started = entry("k1", {
      kind: "setStatus",
      project: "app",
      card: card({ status: "ready" }),
      status: "in_progress",
    });
    const { p, calls } = ports([card({ status: "ready" })], { ours: () => card({ status: "in_progress" }) });
    const r = await resyncWrites([started], p);
    expect(calls).toEqual([]);
    expect(r.entries.map((e) => e.key)).toEqual(["k1"]);
    expect(r.report).toEqual([]);
  });
});

describe("savedPullRequestNumber", () => {
  it("reads the number from the saved pull request record", () => {
    expect(
      savedPullRequestNumber(JSON.stringify({ branch: "feat/x", number: 42, url: "https://x/42" })),
    ).toBe(42);
  });

  it("finds no number in a missing or unreadable record", () => {
    expect(savedPullRequestNumber(null)).toBeNull();
    expect(savedPullRequestNumber("42")).toBeNull();
    expect(savedPullRequestNumber("{oops")).toBeNull();
  });
});
