import type { Digest, DigestItem } from "@boros/shared";
import { describe, expect, it, vi } from "vitest";
import {
  acknowledgeAll,
  actOnItem,
  auditCount,
  digestPageSections,
  digestPath,
  digestSections,
  markDigestOpened,
  mergedLine,
  ratesLine,
  showDigestOnHome,
} from "./digest";

const item = (id: number, extra: Partial<DigestItem> = {}): DigestItem => ({
  id,
  project: "app",
  kind: "decision",
  ref: `D-${id}`,
  card: "APP-1",
  title: "Which database?",
  detail: "sqlite",
  at: "2026-12-05T10:00:00.000Z",
  verbs: ["accept", "swap"],
  swapOptions: ["postgres"],
  ...extra,
});

const digest = (items: DigestItem[], unopened = false): Digest => ({
  project: "app",
  items,
  idle: [],
  quota: [],
  stats: [],
  unopened,
});

function fakes({ confirmed = true, answer = null as string | null } = {}) {
  return {
    confirm: vi.fn((_q: string) => confirmed),
    prompt: vi.fn((_q: string) => answer),
    request: vi.fn(async (_m: string, _p: string, _b?: unknown) => ({})),
  };
}

describe("digest view", () => {
  it("opens the digest through a path that counts the visit", () => {
    expect(digestPath("my app", true)).toBe("/api/projects/my%20app/digest?open=1");
    expect(digestPath("app")).toBe("/api/projects/app/digest");
  });

  it("groups items in the digest's order and collapses merged cards into one line", () => {
    const d = digest([
      item(1, { kind: "failure", ref: "APP-3", verbs: [] }),
      item(2),
      item(3, { kind: "merged", ref: "APP-4", verbs: [] }),
      item(4, { kind: "action", ref: "U-1", verbs: ["undo"] }),
      item(5, { kind: "merged", ref: "APP-5", verbs: [] }),
    ]);
    expect(digestSections(d).map((s) => [s.heading, s.items.map((i) => i.id)])).toEqual([
      ["Decisions to audit", [2]],
      ["Actions to undo", [4]],
      ["Failures", [1]],
    ]);
    expect(mergedLine(d)).toBe("Merged (2): APP-4, APP-5");
    expect(mergedLine(digest([]))).toBeNull();
  });

  it("shows the newest day's open and veto rates", () => {
    expect(
      ratesLine([
        { day: "2026-12-05", sent: 2, opened: 1, openRate: 0.5, audited: 4, swapped: 1, vetoRate: 0.25 },
      ]),
    ).toBe("2026-12-05: opened 50% · vetoed 25% of 4 audited");
    expect(ratesLine([])).toBeNull();
  });
});

describe("acting on digest items", () => {
  it("accepts and acknowledges with one request each", async () => {
    const f = fakes();
    expect(await actOnItem("app", item(2), "accept", f)).toBe(true);
    expect(await actOnItem("app", item(2), "acknowledge", f)).toBe(true);
    expect(f.request.mock.calls.map((c) => c[1])).toEqual([
      "/api/projects/app/digest/items/2/accept",
      "/api/projects/app/digest/items/2/acknowledge",
    ]);
  });

  it("swaps to the only other option after a confirmation, or to the named one", async () => {
    const f = fakes();
    await actOnItem("app", item(2), "swap", f);
    expect(f.request).toHaveBeenCalledWith("POST", "/api/projects/app/digest/items/2/swap", {});
    const named = fakes({ answer: " mysql " });
    await actOnItem("app", item(2, { swapOptions: ["postgres", "mysql"] }), "swap", named);
    expect(named.request).toHaveBeenCalledWith("POST", "/api/projects/app/digest/items/2/swap", {
      option: "mysql",
    });
  });

  it("asks before undoing, and does nothing when the user cancels", async () => {
    const f = fakes({ confirmed: false });
    expect(await actOnItem("app", item(4, { kind: "action", ref: "U-1" }), "undo", f)).toBe(false);
    expect(f.request).not.toHaveBeenCalled();
  });

  it("acknowledges every open item in one batch", async () => {
    const f = fakes();
    await acknowledgeAll("app", f);
    expect(f.request).toHaveBeenCalledWith("POST", "/api/projects/app/digest/ack", { items: "all" });
  });
});

describe("the digest modal on the home", () => {
  it("opens for the current project's unopened digest", () => {
    expect(showDigestOnHome("app", digest([item(1)], true))).toBe(true);
  });

  it("stays closed once opened, when empty, or for another project", () => {
    expect(showDigestOnHome("app", digest([item(1)]))).toBe(false);
    expect(showDigestOnHome("app", digest([], true))).toBe(false);
    expect(showDigestOnHome("web", digest([item(1)], true))).toBe(false);
  });

  it("does not reopen after it was shown, even before the heart answers, and keeps its items", async () => {
    let cached: Digest | undefined = digest([item(1)], true);
    let answer: (d: Digest) => void = () => {};
    const request = vi.fn((_m: string, _p: string) => new Promise<Digest>((r) => (answer = r)));
    const done = markDigestOpened("app", {
      request,
      update: (change) => {
        cached = change(cached);
      },
    });
    expect(cached && showDigestOnHome("app", cached)).toBe(false);
    expect(cached?.items).toHaveLength(1);
    expect(request).toHaveBeenCalledWith("GET", "/api/projects/app/digest?open=1");
    answer(digest([item(1), item(2)]));
    await done;
    expect(auditCount(cached)).toBe(2);
  });
});

describe("the digest page", () => {
  const record = (id: string, door: "one-way" | "two-way", confidence: "low" | "high") => ({
    id,
    door,
    confidence,
  });

  it("pins important decisions, then failures and parked cards, and collapses the routine", () => {
    const d = digest([
      item(1),
      item(2),
      item(3),
      item(4, { kind: "action" }),
      item(5, { kind: "failure" }),
      item(6, { kind: "parked" }),
      item(7, { kind: "merged" }),
    ]);
    const page = digestPageSections(d, [
      record("D-1", "one-way", "high"),
      record("D-2", "two-way", "low"),
      record("D-3", "two-way", "high"),
    ]);
    expect(page.pinned.map((i) => i.id)).toEqual([1, 2]);
    expect(page.exceptions.map((s) => s.heading)).toEqual(["Failures", "Parked"]);
    expect(page.routine.map((s) => [s.heading, s.items.map((i) => i.id)])).toEqual([
      ["Decisions to audit", [3]],
      ["Actions to undo", [4]],
    ]);
    expect(page.routineCount).toBe(3);
  });

  it("pins a decision whose record is not loaded", () => {
    expect(digestPageSections(digest([item(1)]), []).pinned).toHaveLength(1);
  });
});
