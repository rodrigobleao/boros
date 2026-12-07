import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CardStatus, SessionInfo } from "@boros/shared";
import { describe, expect, it } from "vitest";
import type { Heart } from "../heart";
import { createApp } from "./app";
import { type ProjectSignals, projectStatus } from "./projectStatus";

const running = { kind: "fang", state: "running" } as const;
const waiting = { kind: "fang", state: "waiting_user" } as const;
const status = (signals: Partial<ProjectSignals>) => projectStatus({ cards: [], sessions: [], ...signals });

describe("projectStatus", () => {
  it("puts a fang waiting for an answer above a blocked card and a running fang", () => {
    expect(status({ cards: ["blocked", "needs_decision"], sessions: [waiting, running] })).toBe("needs_you");
  });

  it("needs the user when a card awaits approval", () => {
    expect(status({ cards: ["awaiting_approval"] })).toBe("needs_you");
  });

  it("puts a blocked card above a running fang", () => {
    expect(status({ cards: ["in_progress", "blocked"], sessions: [running] })).toBe("blocked");
  });

  it("is blocked when a blocked card is the only signal", () => {
    expect(status({ cards: ["blocked"] })).toBe("blocked");
  });

  it("is running with a running fang session", () => {
    expect(status({ sessions: [running] })).toBe("running");
  });

  it("is idle without any of these", () => {
    expect(status({ cards: ["ready", "done"], sessions: [waiting] })).toBe("idle");
  });

  it("does not count other running sessions as running", () => {
    expect(status({ sessions: [{ kind: "head", state: "running" }] })).toBe("idle");
  });
});

describe("GET /api/state", () => {
  it("lists each project with its own status", async () => {
    const cards: Record<string, CardStatus[]> = { asks: ["blocked", "needs_decision"], stuck: ["blocked"] };
    const sessions: Record<string, Pick<SessionInfo, "kind" | "state">[]> = { busy: [running] };
    const heart = {
      brainVersion: () => "1",
      projects: { list: () => ["asks", "stuck", "busy", "quiet"].map((slug) => ({ slug, name: slug })) },
      cardStatuses: (slug: string) => cards[slug] ?? [],
      sessions: { list: (slug: string) => sessions[slug] ?? [] },
      usage: { all: () => [] },
      economy: { runtime: () => "claude" },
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

    const body: unknown = await (await app.request("/api/state")).json();

    expect(body).toMatchObject({
      projects: [
        { slug: "asks", status: "needs_you" },
        { slug: "stuck", status: "blocked" },
        { slug: "busy", status: "running" },
        { slug: "quiet", status: "idle" },
      ],
    });
  });
});
