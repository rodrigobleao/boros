import { afterEach, describe, expect, it } from "vitest";
import { approve, createCards, newCard, report, setup, stopHeart } from "../../test/heart-setup";
import { type CardsBackend, MemoryBackend } from "../core/backend";

afterEach(stopHeart);

const TEST_FILE = 'it("adds two numbers", () => {});\n';
const MAP = [{ criterion: 1, file: "src/a.test.ts", test: "adds two numbers" }];

/** APP-1 runs with a quick check that stays open until `release()`; `events` orders what happens. */
function early(pass: boolean) {
  const events: string[] = [];
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const backend = new MemoryBackend();
  const open: CardsBackend["openPullRequest"] = backend.openPullRequest.bind(backend);
  const recording: CardsBackend = Object.assign(backend, {
    openPullRequest: async (...args: Parameters<CardsBackend["openPullRequest"]>) => {
      events.push("pr");
      return open(...args);
    },
  });
  let checks = 0;
  const t = setup(
    {
      respond: (opts) => {
        if (opts.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({
            action: "create_cards",
            cards: [newCard("APP-1", { acceptance: ["it adds"], writeScope: ["src/**", "package.json"] })],
          })}\n\`\`\``;
        if (opts.level === "investigator") {
          events.push("review");
          return approve;
        }
        return report("done", { lessons: [], criteria: MAP });
      },
      writes: { "package.json": JSON.stringify({ scripts: { lint: "lint" } }), "src/a.test.ts": TEST_FILE },
    },
    undefined,
    {
      backend: recording,
      lockfileExec: async () => {
        events.push("check-start");
        const n = ++checks;
        if (n === 1) await gate;
        events.push("check-end");
        const ok = pass || n > 1;
        return { ok, out: ok ? "" : "lint failed" };
      },
    },
  );
  return { ...t, events, release, backend };
}

describe("the pull request opens once the criteria map holds", () => {
  it("opens the pull request and starts the review while the quick checks still run", async () => {
    const t = early(true);
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    const deadline = Date.now() + 20_000;
    while (!t.events.includes("review") && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    expect(t.events.indexOf("pr")).toBeGreaterThanOrEqual(0);
    expect(t.events.indexOf("pr")).toBeLessThan(
      t.events.indexOf("check-end") === -1 ? 99 : t.events.indexOf("check-end"),
    );
    expect(t.events).toContain("review");
    expect(t.events).not.toContain("check-end");
    t.release();
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
  });

  it("sends a failing quick check back to the fang and merges once it passes", async () => {
    const t = early(false);
    t.release();
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(t.events.filter((e) => e === "check-start")).toHaveLength(2);
    expect(t.events.filter((e) => e === "review")).toHaveLength(2);
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
  });

  it("still waits for green CI before it merges", async () => {
    const t = early(true);
    t.release();
    let polled = 0;
    Object.assign(t.backend, {
      checks: async () => {
        polled++;
        return polled < 2 ? "pending" : "success";
      },
    });
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(polled).toBeGreaterThanOrEqual(2);
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
  });
});
