import type { DigestItem, RunSummary } from "@boros/shared";
import { describe, expect, it, vi } from "vitest";
import {
  closeRun,
  isRunEnd,
  markRunSeen,
  pendingRun,
  runOfUrl,
  runSeenPath,
  runSummaryPath,
  runSummarySections,
  runTitle,
  tokenCount,
  tokensLine,
  withoutItem,
} from "./run-summary";

const item = (id: number, kind: DigestItem["kind"], ref: string): DigestItem => ({
  id,
  project: "app",
  kind,
  ref,
  card: "APP-2",
  title: ref,
  detail: "",
  at: "2026-12-08T11:00:00.000Z",
  verbs: kind === "decision" ? ["accept", "swap"] : [],
  swapOptions: [],
});

const empty: RunSummary = {
  id: 1,
  project: "app",
  kind: "eat",
  startedAt: "2026-12-08T10:00:00.000Z",
  endedAt: "2026-12-08T12:00:00.000Z",
  seen: false,
  merged: [],
  blocked: [],
  created: [],
  decisions: [],
  needsYou: [],
  tokens: { input: 1000, output: 500, cacheRead: 20_000, cacheWrite: 300, total: 21_800, costUsd: 1.5 },
  next: [],
  interviewed: [],
  failures: [],
  ready: [],
};

const eat: RunSummary = {
  ...empty,
  merged: [{ card: "APP-1", title: "Login" }],
  blocked: [
    {
      card: "APP-2",
      title: "Reset",
      cause: "tests fail",
      action: "boros created FIX-1 for it",
      item: item(8, "failure", "APP-2"),
    },
  ],
  created: [{ card: "FIX-1", title: "Fix tests", kind: "fix", status: "ready" }],
  decisions: [
    {
      id: "D-1",
      card: "APP-2",
      question: "Which db?",
      choice: "sqlite",
      confidence: "low",
      door: "two-way",
      item: item(7, "decision", "D-1"),
    },
  ],
  needsYou: [{ card: "APP-3", title: "Cache", status: "needs_decision", why: "Which cache?", item: null }],
  next: ["Ready: APP-5 waits for APP-2"],
};

const lick: RunSummary = {
  ...empty,
  id: 2,
  kind: "lick_all",
  interviewed: [
    { card: "APP-10", title: "A", outcome: "promoted", status: "ready" },
    { card: "APP-11", title: "B", outcome: "gave_up", status: "backlog" },
  ],
  failures: [{ card: "APP-11", title: "B", why: "promote_card failed", item: item(9, "failure", "APP-11") }],
  ready: [{ card: "APP-10", title: "A" }],
};

describe("run summary addresses", () => {
  it("builds the heart's paths", () => {
    expect(runSummaryPath("my app", 3)).toBe("/api/projects/my%20app/runs/3/summary");
    expect(runSeenPath("app", 3)).toBe("/api/projects/app/runs/3/seen");
  });

  it("reads the run a notification links to", () => {
    expect(runOfUrl("/p/app/runs/12")).toEqual({ project: "app", id: 12 });
    expect(runOfUrl("/p/app/board")).toBeNull();
    expect(runOfUrl("/p/app/runs/0")).toBeNull();
    expect(runOfUrl(null)).toBeNull();
  });

  it("knows the live messages of a run's end", () => {
    const n = (event: "eat.finished" | "lick.finished" | "eat.started") =>
      ({ type: "notification", event, level: "passive", title: "", body: "" }) as const;
    expect(isRunEnd(n("eat.finished"))).toBe(true);
    expect(isRunEnd(n("lick.finished"))).toBe(true);
    expect(isRunEnd(n("eat.started"))).toBe(false);
    expect(isRunEnd({ type: "actions.updated" })).toBe(false);
  });
});

describe("which summary opens by itself", () => {
  const unseen = [
    { id: 1, project: "app", kind: "eat" as const, endedAt: "a" },
    { id: 2, project: "web", kind: "lick_all" as const, endedAt: "b" },
  ];

  it("opens the oldest unseen summary", () => {
    expect(pendingRun(unseen, new Set(), "/p/app")).toEqual({ project: "app", id: 1 });
  });

  it("skips the ones closed on this visit", () => {
    const closed = closeRun(new Set(), { project: "app", id: 1 });
    expect(pendingRun(unseen, closed, "/")).toEqual({ project: "web", id: 2 });
    expect(pendingRun(unseen, closeRun(closed, { project: "web", id: 2 }), "/")).toBeNull();
  });

  it("opens nothing over the Inbox's modal or a summary's own page", () => {
    expect(pendingRun(unseen, new Set(), "/inbox/n-1")).toBeNull();
    expect(pendingRun(unseen, new Set(), "/p/app/runs/1")).toBeNull();
    expect(pendingRun(unseen, new Set(), "/inbox")).toEqual({ project: "app", id: 1 });
  });
});

describe("a summary's sections", () => {
  it("lists an eat's merged, blocked, created, decisions and cards waiting for the user", () => {
    const sections = runSummarySections(eat);
    expect(sections.map((s) => s.heading)).toEqual([
      "Merged",
      "Blocked",
      "Fix and follow-up cards created",
      "Decisions to audit",
      "Waiting for you",
    ]);
    expect(sections[1]?.rows[0]).toEqual({
      key: "APP-2",
      card: "APP-2",
      text: "APP-2 Reset",
      detail: "Cause: tests fail\nboros: boros created FIX-1 for it",
      item: eat.blocked[0]?.item,
    });
  });

  it("lists a lick all's outcomes, failures and Ready queue", () => {
    const sections = runSummarySections(lick);
    expect(sections.map((s) => s.heading)).toEqual(["Interviewed", "Failures", "Ready queue"]);
    expect(sections[0]?.rows.map((r) => r.detail)).toEqual(["promoted", "gave up"]);
  });

  it("titles the summary by its kind", () => {
    expect(runTitle(eat)).toBe("app: eat summary");
    expect(runTitle(lick)).toBe("app: lick all summary");
  });

  it("writes tokens short, with the cost when known", () => {
    expect(tokenCount(950)).toBe("950");
    expect(tokensLine(eat.tokens)).toBe("21.8k tokens (1.0k in, 500 out, 20.3k cache) · $1.50");
    expect(tokensLine({ ...eat.tokens, costUsd: null })).not.toContain("$");
  });
});

describe("acting on a summary", () => {
  it("leaves nothing to do on an entry once its digest item was acted on", () => {
    const after = withoutItem(eat, 7);
    expect(after.decisions[0]?.item).toBeNull();
    expect(after.blocked[0]?.item?.id).toBe(8);
  });

  it("marks a summary seen once, the loaded copy first", async () => {
    let loaded: RunSummary | undefined = eat;
    const request = vi.fn(async () => ({ ok: true }));
    const update = (change: (s: RunSummary | undefined) => RunSummary | undefined) => {
      loaded = change(loaded);
    };
    await markRunSeen(eat, { request, update });
    expect(request).toHaveBeenCalledWith("POST", "/api/projects/app/runs/1/seen");
    expect(loaded?.seen).toBe(true);
    await markRunSeen({ ...eat, seen: true }, { request, update });
    expect(request).toHaveBeenCalledTimes(1);
  });
});
