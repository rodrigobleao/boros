import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CardStatus } from "@boros/shared";
import { describe, expect, it } from "vitest";
import type { Heart } from "../heart";
import { createApp } from "../server/app";
import { type IdleInput, idleReason } from "./idle-reason";

const base = (over: Partial<IdleInput> = {}): IdleInput => ({
  cards: ["ready"] as CardStatus[],
  running: false,
  offline: false,
  updating: false,
  eat: { state: "eating", reason: null, hungry: true },
  window: { label: "5h", usedPct: 100, resetsAt: "2026-12-12T18:00:00Z" },
  ...over,
});

describe("idleReason", () => {
  it("names the quota window and its reset when the eat is paused for usage", () => {
    const r = idleReason(base({ eat: { state: "paused", reason: "usage", hungry: false } }));
    expect(r?.kind).toBe("quota");
    expect(r?.detail).toContain("5h");
    expect(r?.detail).toContain("2026-12-12T18:00:00Z");
  });

  it("says the update is draining", () => {
    expect(idleReason(base({ updating: true }))?.kind).toBe("update");
  });

  it("says boros is offline", () => {
    expect(idleReason(base({ offline: true }))?.kind).toBe("offline");
  });

  it("says the eat is stopped", () => {
    expect(idleReason(base({ eat: { state: "idle", reason: null, hungry: false } }))?.kind).toBe(
      "eat_stopped",
    );
  });

  it("has no reason while a card is in progress", () => {
    expect(idleReason(base({ cards: ["ready", "in_progress"], offline: true }))).toBeNull();
  });

  it("has no reason without a Ready card", () => {
    expect(idleReason(base({ cards: ["done", "blocked"], offline: true }))).toBeNull();
  });
});

describe("GET /api/state idleReasons", () => {
  it("exposes the heart's idle reason per project, not computed by the UI", async () => {
    const cards: Record<string, CardStatus[]> = {
      stopped: ["ready"],
      busy: ["ready", "in_progress"],
      empty: ["done"],
    };
    const heart = {
      brainVersion: () => "1",
      projects: { list: () => ["stopped", "busy", "empty"].map((slug) => ({ slug, name: slug })) },
      cardStatuses: (slug: string) => cards[slug] ?? [],
      sessions: { list: () => [] },
      usage: { all: () => [], forecasts: () => [] },
      economy: {
        runtime: () => "claude",
        snapshot: () => ({ session: { minutes: 300, usedPct: 40, resetsAt: null } }),
        eatState: () => ({ state: "idle", reason: null }),
        hungry: () => false,
      },
      connectivity: { isOffline: () => false },
      updater: { holding: () => false },
      notifier: { unread: () => 0 },
      runner: { pendingApprovals: () => [] },
      listPendingActions: () => [],
      interviews: { waitingCount: () => 0 },
      leases: () => [],
    };
    const { app } = createApp({
      heart: heart as unknown as Heart,
      settings: { get: () => ({}) } as never,
      passkeys: {} as never,
      uiDist: join(tmpdir(), "no-ui"),
      settingsRepo: tmpdir(),
      authDisabled: true,
    });
    const body = (await (await app.request("/api/state")).json()) as {
      idleReasons: Record<string, { kind: string } | null>;
    };
    expect(body.idleReasons.stopped?.kind).toBe("eat_stopped");
    expect(body.idleReasons.busy).toBeNull();
    expect(body.idleReasons.empty).toBeNull();
  });
});
