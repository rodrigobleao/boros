import { describe, expect, it } from "vitest";
import { captureProject, IdeaOutbox, rememberedProjects, saveIdeaAction } from "./idea-outbox";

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

  it("drops an idea the heart refuses for good", async () => {
    const t = setup();
    t.state.fail = Object.assign(new Error("bad"), { status: 400 });
    t.outbox.save("app", "x");
    await t.outbox.flush();
    expect(t.outbox.of("app")).toEqual([]);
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
