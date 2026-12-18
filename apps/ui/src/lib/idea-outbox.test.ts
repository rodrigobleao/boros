import { describe, expect, it } from "vitest";
import { IdeaOutbox } from "./idea-outbox";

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
    await t.outbox.save("app", "dark mode");
    expect(t.outbox.of("app").map((i) => i.text)).toEqual(["dark mode"]);
    expect(t.stored()).toContain("dark mode");
  });

  it("sends a kept idea once however many triggers fire at the same time", async () => {
    const t = setup();
    t.state.fail = new TypeError("offline");
    await t.outbox.save("app", "dark mode");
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
    await t.outbox.save("app", "x");
    t.state.fail = null;
    await t.outbox.flush();
    const ids = t.calls.map((c) => (c.body as { id: string }).id);
    expect(new Set(ids).size).toBe(1);
  });

  it("drops an idea the heart refuses for good", async () => {
    const t = setup();
    t.state.fail = Object.assign(new Error("bad"), { status: 400 });
    await t.outbox.save("app", "x");
    expect(t.outbox.of("app")).toEqual([]);
  });

  it("restores the ideas kept by an earlier visit", () => {
    const t = setup(JSON.stringify([{ id: "idea-0009", project: "app", text: "old", savedAt: 1 }]));
    expect(t.outbox.of("app")[0]?.text).toBe("old");
  });

  it("ignores blank text", async () => {
    const t = setup();
    await t.outbox.save("app", "  ");
    expect(t.calls).toEqual([]);
    expect(t.outbox.snapshot()).toEqual([]);
  });
});
