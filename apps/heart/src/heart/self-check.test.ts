import { afterEach, describe, expect, it } from "vitest";
import { approve, createCards, newCard, report, setup, stopHeart } from "../../test/heart-setup";
import { type CardsBackend, MemoryBackend } from "../core/backend";

afterEach(stopHeart);

const ACCEPTANCE = ["it adds", "it is documented"];
const TEST_FILE = 'it("adds two numbers", () => {});\n';
const COMPLETE = [
  { criterion: 1, file: "src/a.test.ts", test: "adds two numbers" },
  { criterion: 2, untested: "wording of a document" },
];

/** APP-1 runs; its fang reports `maps[n]` on its n-th turn (the last one from then on). */
function proofSetup(maps: unknown[], lint: boolean[] = []) {
  const heard: string[] = [];
  const briefs: string[] = [];
  const bodies: string[] = [];
  const checks: string[] = [];
  let turn = 0;
  const backend = new MemoryBackend();
  const open: CardsBackend["openPullRequest"] = backend.openPullRequest.bind(backend);
  const recording: CardsBackend = Object.assign(backend, {
    openPullRequest: async (...args: Parameters<CardsBackend["openPullRequest"]>) => {
      bodies.push(args[5]);
      return open(...args);
    },
  });
  const t = setup(
    {
      respond: (opts, text) => {
        if (opts.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({
            action: "create_cards",
            cards: [newCard("APP-1", { acceptance: ACCEPTANCE, writeScope: ["src/**", "package.json"] })],
          })}\n\`\`\``;
        if (opts.level === "investigator") {
          briefs.push(opts.instructions);
          return approve;
        }
        heard.push(text);
        const criteria = maps[Math.min(turn++, maps.length - 1)];
        return report("done", { lessons: [], criteria });
      },
      writes: {
        "package.json": JSON.stringify({ scripts: { lint: "lint" } }),
        "src/a.test.ts": TEST_FILE,
      },
    },
    undefined,
    {
      backend: recording,
      lockfileExec: async (_cmd, args) => {
        checks.push(args.join(" "));
        const ok = lint[checks.length - 1] ?? true;
        return { ok, out: ok ? "" : "src/a.test.ts: unused variable" };
      },
    },
  );
  const run = async () => {
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
  };
  const status = () => backend.cards.get("app/APP-1")?.status;
  const chewed = () => briefs.length;
  return { ...t, backend, run, status, chewed, heard, briefs, bodies, checks };
}

describe("a fang proves its work before the pull request", () => {
  it("is sent back once for a missing criterion and an absent test, then opens the pull request", async () => {
    const t = proofSetup([[{ criterion: 1, file: "src/a.test.ts", test: "subtracts" }], COMPLETE]);
    await t.run();
    expect(t.heard).toHaveLength(2);
    expect(t.heard[1]).toContain('names the test "subtracts" in src/a.test.ts, which is not in the tree');
    expect(t.heard[1]).toContain('Criterion 2 is not in the map: "it is documented"');
    expect(t.bodies).toHaveLength(1);
    expect(t.status()).toBe("done");
  });

  it("lists each criterion with its test in the pull request and the reviewer's brief", async () => {
    const t = proofSetup([COMPLETE]);
    await t.run();
    for (const text of [t.bodies[0], t.briefs[0]]) {
      expect(text).toContain("1. it adds\n   - test: `src/a.test.ts` > adds two numbers");
      expect(text).toContain("2. it is documented\n   - no test: wording of a document");
    }
  });

  it("is told of a failing check in its session, as a finding of the review that ran beside it", async () => {
    const t = proofSetup([COMPLETE], [false]);
    await t.run();
    expect(t.heard[1]).toContain("`lint` of the root package fails");
    expect(t.heard[1]).toContain("unused variable");
    expect(t.checks).toEqual(["run lint", "run lint"]);
    expect(t.bodies).toHaveLength(1);
    expect(t.status()).toBe("done");
  });

  it("is blocked, with no pull request and no review, when it never proves its work", async () => {
    const t = proofSetup([[]]);
    await t.run();
    expect(t.status()).toBe("blocked");
    expect(t.bodies).toEqual([]);
    expect(t.chewed()).toBe(0);
  });

  it("accepts a report without a map with a warning", async () => {
    const t = proofSetup([undefined]);
    await t.run();
    expect(t.heard).toHaveLength(1);
    expect(t.status()).toBe("done");
    expect(t.bodies[0]).not.toContain("Acceptance criteria and their tests");
    const fang = t.heart.sessions.list("app").find((s) => s.kind === "fang");
    const said = t.heart.sessions.messages(fang?.id ?? "").map((m) => m.text);
    expect(said.some((m) => m.includes("has no `criteria` map"))).toBe(true);
  });
});
