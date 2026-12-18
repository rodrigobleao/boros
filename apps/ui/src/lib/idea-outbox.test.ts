import { describe, expect, it } from "vitest";
import {
  captureProject,
  HEAD_UNAVAILABLE,
  heartUnreachable,
  IDEA_SYNC_TAG,
  IdeaOutbox,
  rememberedProjects,
  saveIdeaAction,
  syncIdeasWhenReachable,
  withFailedSends,
} from "./idea-outbox";

function setup(stored?: string) {
  let saved = stored ?? null;
  const calls: { path: string; body: unknown }[] = [];
  const state = { fail: null as unknown, gate: null as Promise<void> | null };
  let n = 0;
  const outbox = new IdeaOutbox({
    request: async (_m, path, body) => {
      calls.push({ path, body });
      if (state.gate) await state.gate;
      if (state.fail) throw state.fail;
      return {};
    },
    storage: {
      get: () => saved,
      set: (v) => {
        saved = v;
      },
    },
    newId: () => `idea-${String(++n).padStart(4, "0")}`,
    now: () => n,
  });
  return { outbox, calls, state, stored: () => saved };
}

describe("the idea outbox", () => {
  it("keeps an idea on the device while the heart cannot be reached", async () => {
    const t = setup();
    t.state.fail = new TypeError("offline");
    t.outbox.save("app", "dark mode");
    await t.outbox.flush();
    expect(t.outbox.of("app").map((i) => i.text)).toEqual(["dark mode"]);
    expect(t.stored()).toContain("dark mode");
  });

  it("sends a kept idea once however many triggers fire at the same time", async () => {
    const t = setup();
    t.state.fail = new TypeError("offline");
    t.outbox.save("app", "dark mode");
    await t.outbox.flush();
    t.calls.length = 0;
    t.state.fail = null;
    let open = () => {};
    t.state.gate = new Promise<void>((r) => {
      open = r;
    });
    const all = [t.outbox.flush(), t.outbox.flush(), t.outbox.flush()];
    open();
    await Promise.all(all);
    await t.outbox.flush();
    expect(t.calls).toHaveLength(1);
    expect(t.outbox.of("app")).toEqual([]);
  });

  it("sends the same id again after a failed attempt", async () => {
    const t = setup();
    t.state.fail = new TypeError("offline");
    t.outbox.save("app", "x");
    await t.outbox.flush();
    t.state.fail = null;
    await t.outbox.flush();
    const ids = t.calls.map((c) => (c.body as { id: string }).id);
    expect(new Set(ids).size).toBe(1);
  });

  it("keeps an idea the heart refuses for good with the reason, and never sends it again", async () => {
    const t = setup();
    t.state.fail = Object.assign(new Error("unknown project"), { status: 404 });
    t.outbox.save("app", "x");
    await t.outbox.flush();
    t.state.fail = null;
    await t.outbox.flush();
    expect(t.calls).toHaveLength(1);
    expect(t.outbox.of("app")).toMatchObject([{ text: "x", refused: "unknown project" }]);
    expect(t.outbox.waiting()).toBe(false);
    expect(t.stored()).toContain("unknown project");
  });

  it("forgets a refused idea when the user discards it", async () => {
    const t = setup();
    t.state.fail = Object.assign(new Error("bad"), { status: 400 });
    t.outbox.save("app", "x");
    await t.outbox.flush();
    const [kept] = t.outbox.of("app");
    expect(t.outbox.discard(kept?.id ?? "")).toBe(true);
    expect(t.stored()).toBe("[]");
  });

  it("keeps an idea the heart could not store (a 500) and sends it again", async () => {
    const t = setup();
    t.state.fail = Object.assign(new Error("storing an idea failed"), { status: 500 });
    t.outbox.save("app", "x");
    await t.outbox.flush();
    expect(t.outbox.of("app")).toMatchObject([{ text: "x" }]);
    expect(t.outbox.of("app")[0]?.refused).toBeUndefined();
    expect(t.outbox.waiting()).toBe(true);
    t.state.fail = null;
    await t.outbox.flush();
    expect(t.calls).toHaveLength(2);
    expect(t.outbox.snapshot()).toEqual([]);
  });

  it("sends an idea once and goes on to the next when the device cannot forget the sent one", async () => {
    let disk: string | null = null;
    let locked = false;
    const posted: string[] = [];
    let n = 0;
    const outbox = new IdeaOutbox({
      request: async (_m, _p, body) => {
        posted.push((body as { text: string }).text);
        return {};
      },
      storage: {
        get: () => disk,
        set: (v) => {
          if (locked) throw new Error("quota");
          disk = v;
        },
      },
      newId: () => `idea-${String(++n).padStart(4, "0")}`,
      now: () => n,
    });
    disk = JSON.stringify([
      { id: "idea-0008", project: "app", text: "first", savedAt: 1 },
      { id: "idea-0009", project: "app", text: "second", savedAt: 2 },
    ]);
    locked = true;
    await outbox.flush();
    await outbox.flush();
    expect(posted).toEqual(["first", "second"]);
    expect(outbox.waiting()).toBe(false);
  });

  it("shows what another window saved once it is told the device changed", () => {
    let disk: string | null = null;
    const storage = {
      get: () => disk,
      set: (v: string) => {
        disk = v;
      },
    };
    const offline = async () => {
      throw new TypeError("offline");
    };
    const first = new IdeaOutbox({ request: offline, storage, newId: () => "a-0000001", now: () => 1 });
    const second = new IdeaOutbox({ request: offline, storage, newId: () => "b-0000001", now: () => 2 });
    let told = 0;
    first.subscribe(() => told++);
    second.save("app", "from the second window");
    first.reload();
    expect(first.of("app").map((i) => i.text)).toEqual(["from the second window"]);
    expect(told).toBe(1);
  });

  it("restores the ideas kept by an earlier visit", () => {
    const t = setup(JSON.stringify([{ id: "idea-0009", project: "app", text: "old", savedAt: 1 }]));
    expect(t.outbox.of("app")[0]?.text).toBe("old");
  });

  it("refuses blank or oversized text, so the caller keeps the draft", () => {
    const t = setup();
    expect(t.outbox.save("app", "  ")).toBe(false);
    expect(t.outbox.save("app", "x".repeat(20_001))).toBe(false);
    expect(t.calls).toEqual([]);
    expect(t.outbox.snapshot()).toEqual([]);
  });

  it("keeps the ideas of two windows that saved while offline", () => {
    let disk: string | null = null;
    const make = (prefix: string) =>
      new IdeaOutbox({
        request: async () => {
          throw new TypeError("offline");
        },
        storage: {
          get: () => disk,
          set: (v) => {
            disk = v;
          },
        },
        newId: () => `${prefix}-0000001`,
        now: () => (prefix === "a" ? 1 : 2),
      });
    const first = make("a");
    const second = make("b");
    first.save("app", "from the first window");
    second.save("app", "from the second window");
    expect(JSON.parse(disk ?? "[]")).toHaveLength(2);
  });

  it("sends an idea saved while another is on its way in the same flush", async () => {
    const t = setup();
    let open = () => {};
    t.state.gate = new Promise<void>((r) => {
      open = r;
    });
    t.outbox.save("app", "first");
    t.outbox.save("app", "second");
    open();
    await t.outbox.flush();
    expect(t.calls.map((c) => (c.body as { text: string }).text)).toEqual(["first", "second"]);
    expect(t.outbox.snapshot()).toEqual([]);
  });

  it("reports an idea it could not keep when the storage refuses the write", () => {
    const outbox = new IdeaOutbox({
      request: async () => ({}),
      storage: {
        get: () => null,
        set: () => {
          throw new Error("quota");
        },
      },
      newId: () => "idea-0001",
      now: () => 1,
    });
    expect(outbox.save("app", "x")).toBe(false);
    expect(outbox.snapshot()).toEqual([]);
  });
});

describe("saving from a form", () => {
  const form = (saved: boolean) => {
    const out = { saved: [] as string[], failed: [] as string[], calls: [] as [string, string][] };
    saveIdeaAction({
      outbox: {
        save: (project, text) => {
          out.calls.push([project, text]);
          return saved;
        },
      },
      project: "web",
      text: "dark mode",
      onSaved: (n) => out.saved.push(n),
      onFailed: (n) => out.failed.push(n),
    });
    return out;
  };

  it("clears the draft and announces Idea saved only once the idea is kept", () => {
    expect(form(true)).toMatchObject({ saved: ["Idea saved"], failed: [], calls: [["web", "dark mode"]] });
  });

  it("keeps the draft and says so when the idea could not be kept", () => {
    expect(form(false)).toMatchObject({ saved: [], failed: ["The idea could not be kept on this device."] });
  });
});

describe("the capture project", () => {
  it("starts with the last project opened and lets the user change it", () => {
    const slugs = ["app", "web"];
    expect(captureProject({ chosen: null, remembered: "web", slugs })).toBe("web");
    expect(captureProject({ chosen: "app", remembered: "web", slugs })).toBe("app");
    expect(captureProject({ chosen: null, remembered: "gone", slugs })).toBe("app");
  });

  it("reads the projects kept from the last visit", () => {
    const items = new Map([
      ["boros.ideaProjects", '["app","web"]'],
      ["boros.project", "web"],
    ]);
    expect(rememberedProjects({ getItem: (k) => items.get(k) ?? null })).toEqual({
      slugs: ["app", "web"],
      last: "web",
    });
  });
});

describe("sending when the heart is reachable", () => {
  function wired() {
    const t = setup();
    const windowHandlers = new Map<string, () => void>();
    const workerHandlers = new Map<string, (e: unknown) => void>();
    const start = () =>
      syncIdeasWhenReachable(
        t.outbox,
        { addEventListener: (type: string, h: unknown) => windowHandlers.set(type, h as () => void) },
        {
          addEventListener: (type: string, h: unknown) => workerHandlers.set(type, h as (e: unknown) => void),
        },
      );
    return { ...t, windowHandlers, workerHandlers, start };
  }
  const settled = () => new Promise((r) => setTimeout(r, 0));

  it("creates an idea exactly once when the app start, the online event and Background Sync all fire", async () => {
    const t = wired();
    t.state.fail = new TypeError("offline");
    t.outbox.save("app", "dark mode");
    await t.outbox.flush();
    t.calls.length = 0;
    t.state.fail = null;
    let open = () => {};
    t.state.gate = new Promise<void>((r) => {
      open = r;
    });
    const replies: unknown[] = [];
    t.start();
    t.windowHandlers.get("online")?.();
    t.workerHandlers.get("message")?.({
      data: { type: IDEA_SYNC_TAG },
      ports: [{ postMessage: (m: unknown) => replies.push(m) }],
    });
    open();
    await settled();
    expect(t.calls).toHaveLength(1);
    expect(replies).toEqual([{ sent: true }]);
    expect(t.outbox.snapshot()).toEqual([]);
  });

  it("tells the worker's Background Sync that ideas are still waiting when the heart did not take them", async () => {
    const t = wired();
    t.state.fail = new TypeError("offline");
    t.outbox.save("app", "dark mode");
    t.start();
    const replies: unknown[] = [];
    t.workerHandlers.get("message")?.({
      data: { type: IDEA_SYNC_TAG },
      ports: [{ postMessage: (m: unknown) => replies.push(m) }],
    });
    await settled();
    expect(replies).toEqual([{ sent: false }]);
  });
});

describe("a message the head did not take", () => {
  it("returns to the composer, above what was typed since", () => {
    const failed = [{ text: "build a thing" }];
    expect(withFailedSends("", failed)).toBe("build a thing");
    expect(withFailedSends("and more", failed)).toBe("build a thing\n\nand more");
  });

  it("offers to save what was typed as an idea", () => {
    expect(HEAD_UNAVAILABLE).toContain("Save what you typed as an idea");
  });
});

describe("an unreachable heart", () => {
  it("is a request without an answer or a gateway's 502 to 504, not the heart's own refusal", () => {
    expect(heartUnreachable(new TypeError("Failed to fetch"))).toBe(true);
    expect(heartUnreachable(Object.assign(new Error("Bad Gateway"), { status: 502 }))).toBe(true);
    expect(heartUnreachable(Object.assign(new Error("Service Unavailable"), { status: 503 }))).toBe(true);
    expect(heartUnreachable(Object.assign(new Error("no"), { status: 401 }))).toBe(false);
    expect(heartUnreachable(Object.assign(new Error("boom"), { status: 500 }))).toBe(false);
    expect(heartUnreachable(null)).toBe(false);
  });
});
