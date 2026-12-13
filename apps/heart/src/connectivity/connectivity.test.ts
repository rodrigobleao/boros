import { describe, expect, it } from "vitest";
import { z } from "zod";
import { RateBudgetError } from "../github/client";
import {
  Connectivity,
  durationText,
  GitHubUnavailableError,
  isBudgetRefusal,
  isNetworkError,
  probeInternet,
  RefusedWriteError,
} from "./connectivity";

const offlineError = () =>
  Object.assign(new Error("getaddrinfo ENOTFOUND api.github.com"), { code: "ENOTFOUND" });

function harness(opts: { up?: boolean; apply?: (w: string) => Promise<void> } = {}) {
  const kv = new Map<string, string>();
  const state = { up: opts.up ?? false, now: new Date("2026-12-08T10:00:00Z") };
  const sent: Array<{ title: string; body: string }> = [];
  const make = () =>
    new Connectivity<string>({
      kv: { get: (k) => kv.get(k) ?? null, set: (k, v) => kv.set(k, v) },
      now: () => state.now,
      probe: async () => state.up,
      probeEveryMs: 60_000,
      notify: (title, body) => sent.push({ title, body }),
      write: z.string(),
      apply: opts.apply,
    });
  return { c: make(), make, state, sent, kv };
}

describe("isNetworkError", () => {
  it("recognises a lost connection by its code, its cause or its text", () => {
    expect(isNetworkError(offlineError())).toBe(true);
    expect(isNetworkError(new Error("fetch failed", { cause: offlineError() }))).toBe(true);
    expect(isNetworkError("API Error: Connection error.")).toBe(true);
    expect(
      isNetworkError("fatal: unable to access 'https://github.com/x/y/': Could not resolve host: github.com"),
    ).toBe(true);
  });

  it("does not take other errors for a lost connection", () => {
    expect(isNetworkError(new Error("ENOSPC: no space left on device"))).toBe(false);
    expect(isNetworkError(new Error("Validation Failed: a pull request already exists"))).toBe(false);
  });
});

describe("Connectivity", () => {
  it("goes offline only when the probe confirms it, and notifies once", async () => {
    const t = harness();
    expect(await t.c.failed(offlineError())).toBe("offline");
    expect(await t.c.failed(offlineError())).toBe("offline");
    expect(t.c.isOffline()).toBe(true);
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]?.title).toMatch(/^boros is offline since \d\d:\d\d$/);
    t.c.stop();
  });

  it("treats a network error while the probe answers as a blip", async () => {
    const t = harness({ up: true });
    expect(await t.c.failed(offlineError())).toBe("online");
    expect(t.c.isOffline()).toBe(false);
    expect(t.sent).toEqual([]);
  });

  it("ignores errors that are no network error", async () => {
    const t = harness();
    expect(await t.c.failed(new Error("boom"))).toBe("other");
    expect(t.c.isOffline()).toBe(false);
  });

  it("comes back online with one notification saying how long the outage lasted, and wakes waiters", async () => {
    const t = harness();
    await t.c.failed(offlineError());
    let woke = false;
    void t.c.waitOnline().then(() => {
      woke = true;
    });
    t.state.now = new Date("2026-12-08T11:12:00Z");
    expect(await t.c.check()).toBe(false);
    t.state.up = true;
    expect(await t.c.check()).toBe(true);
    await Promise.resolve();
    expect(woke).toBe(true);
    expect(t.sent.map((s) => s.title)).toEqual([
      expect.stringMatching(/offline since/),
      "boros is back online",
    ]);
    expect(t.sent[1]?.body).toContain("Offline for 1 h 12 min");
  });

  it("applies the queued writes in order when the connection returns", async () => {
    const applied: string[] = [];
    const t = harness({
      apply: async (w) => {
        applied.push(w);
      },
    });
    await t.c.failed(offlineError());
    t.c.enqueue("first");
    t.c.enqueue("second");
    t.c.enqueue("third");
    expect(t.c.holdsWrites()).toBe(true);
    t.state.up = true;
    await t.c.check();
    expect(applied).toEqual(["first", "second", "third"]);
    expect(t.c.queued()).toEqual([]);
    expect(t.c.holdsWrites()).toBe(false);
    expect(t.sent[1]?.body).toContain("3 queued GitHub write(s) applied in order");
  });

  it("stays offline, in the same outage, when a queued write meets the network down again", async () => {
    let calls = 0;
    const t = harness({
      apply: async () => {
        calls++;
        if (calls === 2) throw offlineError();
      },
    });
    await t.c.failed(offlineError());
    const since = t.c.offlineSince();
    t.c.enqueue("a");
    t.c.enqueue("b");
    t.state.up = true;
    await t.c.check();
    expect(t.c.isOffline()).toBe(true);
    expect(t.c.offlineSince()).toEqual(since);
    expect(t.c.queued()).toEqual(["b"]);
    expect(t.sent).toHaveLength(1);
    t.c.stop();
  });

  it("finishes the queued writes after a restart that stopped it while it applied them", async () => {
    const applied: string[] = [];
    let hang = true;
    const t = harness({
      apply: async (w) => {
        if (w === "b" && hang) return new Promise<void>(() => {});
        applied.push(w);
      },
    });
    await t.c.failed(offlineError());
    t.c.enqueue("a");
    t.c.enqueue("b");
    t.c.enqueue("c");
    t.state.up = true;
    void t.c.check();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(applied).toEqual(["a"]);
    t.c.stop();
    hang = false;
    const again = t.make();
    expect(again.isOffline()).toBe(true);
    expect(await again.check()).toBe(true);
    expect(applied).toEqual(["a", "b", "c"]);
    expect(again.holdsWrites()).toBe(false);
  });

  it("applies writes left queued while online when it starts", async () => {
    const applied: string[] = [];
    const t = harness({
      up: true,
      apply: async (w) => {
        applied.push(w);
      },
    });
    t.c.enqueue("left");
    const again = t.make();
    again.start();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(applied).toEqual(["left"]);
    expect(again.holdsWrites()).toBe(false);
    again.stop();
  });

  it("keeps its state, held cards and queued writes across a restart", async () => {
    const t = harness();
    await t.c.failed(offlineError());
    t.c.hold("app", "APP-1");
    t.c.enqueue("w");
    t.c.stop();
    const again = t.make();
    expect(again.isOffline()).toBe(true);
    expect(again.held()).toEqual([{ project: "app", card: "APP-1" }]);
    expect(again.queued()).toEqual(["w"]);
    expect(again.statusLine()).toMatch(
      /^Offline since \d\d:\d\d, working without GitHub: 0 card\(s\) queued for merge, 1 held/,
    );
    again.release("app", "APP-1");
    expect(again.held()).toEqual([]);
  });
});

describe("working without GitHub (boros#695)", () => {
  it("lets new cards start for offlineStartHours after the outage began, then stops them", async () => {
    const t = harness();
    expect(t.c.startsAllowed(4)).toBe(true);
    await t.c.failed(offlineError());
    expect(t.c.startsAllowed(4)).toBe(true);
    t.state.now = new Date(t.state.now.getTime() + 3.9 * 3_600_000);
    expect(t.c.startsAllowed(4)).toBe(true);
    t.state.now = new Date(t.state.now.getTime() + 0.2 * 3_600_000);
    expect(t.c.startsAllowed(4)).toBe(false);
  });

  it("reconciles the queued writes with GitHub before applying them on return", async () => {
    const applied: string[] = [];
    const t = harness({
      apply: async (w) => {
        applied.push(w);
      },
    });
    t.c.resyncWith(async (entries) => ({
      entries: entries.filter((e) => e.write !== "drop-me"),
      report: ["APP-1 was closed on GitHub: 1 queued write(s) dropped"],
    }));
    await t.c.failed(offlineError());
    t.c.enqueue("keep");
    t.c.enqueue("drop-me");
    t.state.up = true;
    expect(await t.c.check()).toBe(true);
    expect(applied).toEqual(["keep"]);
    expect(t.sent.at(-1)?.body).toContain("Resync: APP-1 was closed on GitHub");
  });

  it("applies the queued writes as they are when the resync fails", async () => {
    const applied: string[] = [];
    const t = harness({
      apply: async (w) => {
        applied.push(w);
      },
    });
    t.c.resyncWith(async () => {
      throw new Error("GitHub gave up");
    });
    await t.c.failed(offlineError());
    t.c.enqueue("w");
    t.state.up = true;
    await t.c.check();
    expect(applied).toEqual(["w"]);
  });

  it("never sends a queued write twice when the heart stopped after applying it", async () => {
    const applied: string[] = [];
    const t = harness({
      apply: async (w) => {
        applied.push(w);
      },
    });
    await t.c.failed(offlineError());
    t.c.enqueue("once");
    const [entry] = t.c.entries();
    t.state.up = true;
    await t.c.check();
    expect(applied).toEqual(["once"]);
    // The heart stopped before the write left the queue: the same entry is found again on the next start.
    t.kv.set("connectivity.outbox", JSON.stringify([entry]));
    const again = t.make();
    again.start();
    await new Promise((resolve) => setTimeout(resolve, 0));
    again.stop();
    expect(applied).toEqual(["once"]);
    expect(again.queued()).toEqual([]);
  });

  it("counts the local merge queue in the status line", async () => {
    const t = harness();
    t.c.followMergeQueue(() => 3);
    await t.c.failed(offlineError());
    expect(t.c.statusLine()).toMatch(/working without GitHub: 3 card\(s\) queued for merge/);
  });
});

describe("a GitHub server error (FIX-171)", () => {
  const serverError = () => new GitHubUnavailableError(new Error("Server Error"));

  it("is one outage with one notification, however many writes meet it, although the probe answers", async () => {
    const t = harness({ up: true });
    expect(await t.c.failed(serverError())).toBe("offline");
    expect(await t.c.failed(serverError())).toBe("offline");
    expect(t.c.githubDown()).toBe(true);
    expect(t.sent.map((s) => s.title)).toEqual([expect.stringMatching(/^GitHub is failing since/)]);
    expect(t.c.statusLine()).toMatch(/^GitHub server errors since/);
    t.c.stop();
  });

  it("ends only once the queued writes succeed, and announces nothing in between", async () => {
    let failing = 2;
    const applied: string[] = [];
    const t = harness({
      up: true,
      apply: async (w) => {
        if (failing-- > 0) throw serverError();
        applied.push(w);
      },
    });
    await t.c.failed(serverError());
    t.c.enqueue("status");
    expect(await t.c.check()).toBe(false);
    expect(await t.c.check()).toBe(false);
    expect(t.sent).toHaveLength(1);
    expect(await t.c.check()).toBe(true);
    expect(applied).toEqual(["status"]);
    expect(t.c.githubDown()).toBe(false);
    expect(t.sent.map((s) => s.title)[1]).toBe("GitHub answers again");
  });

  it("is still known after a restart", async () => {
    const t = harness({ up: true });
    await t.c.failed(serverError());
    t.c.stop();
    expect(t.make().githubDown()).toBe(true);
  });
});

describe("durationText", () => {
  it("says minutes and hours", () => {
    expect(durationText(4 * 60_000)).toBe("4 min");
    expect(durationText(72 * 60_000)).toBe("1 h 12 min");
    expect(durationText(10_000)).toBe("less than a minute");
  });
});

describe("probeInternet", () => {
  const clock = () => {
    let t = 0;
    return { now: () => t, advance: (ms: number) => (t += ms) };
  };

  it("is online when the network answers", async () => {
    const c = clock();
    expect(await probeInternet("u", 5_000, { now: c.now, fetch: async () => ({}) })).toBe(true);
  });

  it("is offline when the probe fails on time", async () => {
    const c = clock();
    const fetch = async () => {
      c.advance(5_000);
      throw new Error("timeout");
    };
    expect(await probeInternet("u", 5_000, { now: c.now, fetch })).toBe(false);
  });

  it("tries again when a failure ends long after the timeout, because the heart itself stalled", async () => {
    const c = clock();
    let calls = 0;
    const fetch = async () => {
      calls++;
      if (calls === 1) {
        c.advance(60_000);
        throw new Error("timeout");
      }
      return {};
    };
    expect(await probeInternet("u", 5_000, { now: c.now, fetch })).toBe(true);
    expect(calls).toBe(2);
  });

  it("never calls boros offline for a stall of its own that outlasts every try", async () => {
    const c = clock();
    const fetch = async () => {
      c.advance(60_000);
      throw new Error("timeout");
    };
    expect(await probeInternet("u", 5_000, { now: c.now, fetch })).toBe(true);
  });
});

describe("GitHub's read budget (FIX-181)", () => {
  it("recognises a read refused for the budget, itself or as a cause", () => {
    const refused = new RateBudgetError("core", Date.now());
    expect(isBudgetRefusal(refused)).toBe(true);
    expect(isBudgetRefusal(new Error("listing the board failed", { cause: refused }))).toBe(true);
    expect(isBudgetRefusal(new Error("Validation Failed"))).toBe(false);
  });

  it("does not call a read refused for the budget a GitHub outage", async () => {
    const t = harness({ up: true, apply: async () => {} });
    const refused = new Error("listing failed", { cause: new RateBudgetError("core", Date.now()) });
    expect(await t.c.failed(refused)).toBe("other");
    expect(t.c.githubDown()).toBe(false);
    t.c.stop();
  });

  it("holds until the reset of a budget down to the reserve, notifying once, and lets go at the reset", async () => {
    const t = harness({ up: true });
    const resetAt = t.state.now.getTime() + 600_000;
    let remaining = 40;
    await t.c.followBudget(async () => ({
      budget: () => ({ core: { remaining, resetAt }, graphql: { remaining: 4000, resetAt } }),
    }));

    expect(t.c.readReserve(100)?.getTime()).toBe(resetAt);
    expect(t.c.readReserve(100)?.getTime()).toBe(resetAt);
    expect(t.sent.map((s) => s.title)).toEqual([
      expect.stringMatching(/^GitHub read budget low until \d\d:\d\d$/),
    ]);
    expect(t.c.readReserve(30)).toBeNull();

    t.state.now = new Date(resetAt);
    expect(t.c.readReserve(100)).toBeNull();
    remaining = 4000;
    t.state.now = new Date(resetAt - 1);
    expect(t.c.readReserve(100)).toBeNull();
    expect(t.sent).toHaveLength(1);
  });

  it("holds nothing until the client is built, and tries a failed build again", async () => {
    const t = harness({ up: true });
    await t.c.followBudget(async () => {
      throw new Error("gh auth token failed");
    });
    expect(t.c.followsBudget()).toBe(false);
    expect(t.c.readReserve(100)).toBeNull();
    await t.c.followBudget(async () => ({ budget: () => ({}) }));
    expect(t.c.followsBudget()).toBe(true);
  });
});

describe("a board write GitHub refuses (FIX-224)", () => {
  const refusal = (status: number, message: string) => Object.assign(new Error(message), { status });

  it("keeps a write refused for a rate limit and applies it, in order, once the limit passes", async () => {
    const applied: string[] = [];
    let limited = true;
    const t = harness({
      up: true,
      apply: async (w) => {
        if (w === "a" && limited) throw refusal(403, "You have exceeded a secondary rate limit");
        applied.push(w);
      },
    });
    t.c.enqueue("a");
    t.c.enqueue("b");
    await t.c.drain();
    expect(applied).toEqual([]);
    expect(t.c.queued()).toEqual(["a", "b"]);
    expect(t.c.githubDown()).toBe(true);
    limited = false;
    await t.c.check();
    expect(applied).toEqual(["a", "b"]);
    expect(t.c.queued()).toEqual([]);
    t.c.stop();
  });

  it("keeps the write across a restart", async () => {
    const t = harness({
      up: true,
      apply: async () => {
        throw refusal(429, "Too Many Requests");
      },
    });
    t.c.enqueue("a");
    await t.c.drain();
    expect(t.make().queued()).toEqual(["a"]);
    t.c.stop();
  });

  it("reports a permanent refusal once, with the write's kind, card and content, and goes on", async () => {
    const applied: string[] = [];
    const t = harness({
      up: true,
      apply: async (w) => {
        if (w === "bad")
          throw new RefusedWriteError(
            "comment of app/APP-1 (comment: hi)",
            refusal(422, "Validation Failed"),
          );
        applied.push(w);
      },
    });
    t.c.enqueue("bad");
    t.c.enqueue("good");
    await t.c.drain();
    expect(applied).toEqual(["good"]);
    expect(t.c.queued()).toEqual([]);
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]?.body).toContain("comment of app/APP-1 (comment: hi)");
    expect(t.sent[0]?.body).toContain("Validation Failed");
  });
});
