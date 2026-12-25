import { ProjectConfigSchema } from "@boros/application";
import { directoryOf, historyOf, measured, proposal, RecordedTroubles } from "@boros/application/testing";
import { StreamIdSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PROPOSING_EVERY_MS, Proposals } from "./proposals.ts";

const PARKED =
  "parked: broken, attempts_exhausted » 1 time. The last time: The gate tests failed. It reported: 1 failed";
const one = [proposal("one", [PARKED]), proposal("opinion", [])];
const DROPPED =
  "In the project shop: The proposal improve-opinion was dropped: it quotes no fact of what boros measured.";

/** An application that works on the shop, whose log tells of a parked stream, and on a blog that asks for nothing. */
async function staged(proposals: unknown[] = one) {
  const { app: shop, project, asked } = await measured({}, proposals);
  const blog = ProjectConfigSchema.parse({ ...project, id: "blog", improve: undefined });
  const troubles = new RecordedTroubles();
  const app = { ...shop, troubles, projects: directoryOf(project, blog) };
  return { app, troubles, asked, proposals: new Proposals(app) };
}

describe("a look of boros at the work of its projects", () => {
  it("asks for what a proposer found for each project that lets it, answers how many streams it opened, and tells what was dropped", async () => {
    const { app, troubles, proposals } = await staged();

    expect(await proposals.propose()).toBe(1);
    expect(await historyOf(app, StreamIdSchema.parse("improve-one"))).toHaveLength(1);
    expect(troubles.told).toEqual([
      { about: "what boros proposes for the project shop", wrong: [DROPPED] },
      { about: "what boros proposes for the project blog", wrong: [] },
    ]);
  });

  it.each([
    [
      "an error",
      new Error("The run was stopped and does not start."),
      "The run was stopped and does not start.",
    ],
    ["something that is no error", "stopped", "stopped"],
  ])(
    "tells a proposer that could not be asked, with %s, as what went wrong for its project, and goes on",
    async (_what, thrown, heard) => {
      const { app, troubles, proposals } = await staged();
      app.world.onPropose = () => {
        throw thrown;
      };

      expect(await proposals.propose()).toBe(0);
      expect(troubles.told).toEqual([
        {
          about: "what boros proposes for the project shop",
          wrong: [`In the project shop: No proposal was made. ${heard}`],
        },
        { about: "what boros proposes for the project blog", wrong: [] },
      ]);
    },
  );
});

describe("looks at a pace", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("are an hour apart when boros serves", () => {
    expect(PROPOSING_EVERY_MS).toBe(3_600_000);
  });

  it("start at once, tell that streams were opened only when some were, and come again when the pace has passed", async () => {
    const { asked, troubles, proposals } = await staged([proposal("one", [PARKED])]);
    let told = 0;
    const pace = proposals.every(1_000, () => {
      told += 1;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(told).toBe(1);
    expect(asked()).toHaveLength(1);
    expect(troubles.told.at(-1)).toEqual({ about: "the proposals of boros", wrong: [] });

    // The stream that the first look opened has work ahead, so the next looks ask no proposer.
    await vi.advanceTimersByTimeAsync(999);
    expect(troubles.told).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(troubles.told).toHaveLength(6);
    expect(told).toBe(1);
    expect(asked()).toHaveLength(1);

    void pace.stop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(troubles.told).toHaveLength(6);
  });
});
