import type { CardDetails } from "@boros/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Agents, ANSWER, CARD, CHANGE, CHANGED_FILE, PROJECT } from "./agents";
import { git } from "./fake-github";
import { eventually, step } from "./steps";
import { type Boros, createWorld, startBoros, type World } from "./world";

let running: Boros | null = null;
afterEach(() => {
  running?.stop();
  running = null;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function start(world: World, agents: Agents): Boros {
  running = startBoros(world, agents);
  return running;
}

/** The path up to a Ready card: hatch the project, answer its head's questions, let it write the card. */
async function plan(world: World, boros: Boros, agents: Agents): Promise<void> {
  const action = await step("ask the global head for a new project", async () => {
    const head = await boros.head(null);
    await boros.say(head.id, "I want a new app");
    return eventually("create_project to wait for confirmation", async () =>
      (await boros.pendingActions()).at(0),
    );
  });

  await step("create the project with create_project", async () => {
    await boros.approve(action.id);
    const bare = world.repos.path(`e2e/${PROJECT}`);
    expect(git(bare, "show", "main:AGENTS.md")).toBe("# Demo");
  });

  const head = await step("receive a boros-questions round from the project's head", async () => {
    const session = await boros.head(PROJECT);
    await boros.say(session.id, "Add a greeting");
    await eventually("the questions", async () =>
      (await boros.messages(session.id)).find((m) => m.questions?.[0]?.questions[0]?.id === "language"),
    );
    return session;
  });

  await step("answer the questions", async () => {
    await boros.say(head.id, ANSWER);
    await eventually("the head to receive the answers", async () =>
      agents.headInputs.find((input) => input.includes(ANSWER)),
    );
  });

  await step("create the card with create_cards", async () => {
    const card = await eventually(`${CARD} to exist`, async () =>
      world.backend.cards.get(`${PROJECT}/${CARD}`),
    );
    expect(card.status).toBe("ready");
    expect((await boros.card(PROJECT, CARD)).card.status).toBe("ready");
  });
}

async function eat(boros: Boros): Promise<void> {
  await step("send eat", async () => {
    expect(await boros.command(PROJECT, "eat")).toContain(CARD);
  });
}

/** Waits for the card to reach a status; a blocked card fails at once, with why. */
function cardBecomes(world: World, boros: Boros, status: "done" | "in_progress"): Promise<CardDetails> {
  return eventually(`${CARD} to be ${status}`, async () => {
    const details = await boros.card(PROJECT, CARD);
    if (details.card.status === "blocked") {
      const why = world.backend.comments.at(-1)?.body ?? details.error ?? "no reason given";
      throw new Error(`${CARD} is blocked: ${why}`);
    }
    return details.card.status === status ? details : undefined;
  });
}

/** Done as the user sees it, and the change is on the default branch of the project's repository. */
async function finishes(world: World, boros: Boros): Promise<void> {
  const details = await step("take the card to done", () => cardBecomes(world, boros, "done"));

  await step("review the change", async () => {
    expect(details.review).toEqual(expect.any(String));
  });

  await step("pass the checks and merge the pull request", async () => {
    expect(world.backend.checked).toBeGreaterThan(0);
    expect(world.backend.prs.filter((p) => p.merged)).toHaveLength(1);
  });

  await step("find the change on the default branch", async () => {
    const bare = world.repos.path(`e2e/${PROJECT}`);
    expect(git(bare, "show", `main:${CHANGED_FILE}`)).toBe(CHANGE);
  });
}

describe("the main path, from a new project to a merged card", () => {
  it("creates a project, interviews, plans a card and eats it", async () => {
    const world = createWorld();
    const agents = new Agents();
    const boros = start(world, agents);

    await plan(world, boros, agents);
    await eat(boros);
    await finishes(world, boros);
  });

  it("resumes a card after the heart restarts while its fang runs", async () => {
    const world = createWorld();
    const first = new Agents({ holdFang: true });
    const before = start(world, first);
    await plan(world, before, first);
    await eat(before);
    await step("have a fang running before the restart", async () => {
      await cardBecomes(world, before, "in_progress");
      await eventually("the fang's first turn", async () => (first.held > 0 ? true : undefined));
    });

    const after = await step("restart the heart and the server", async () => {
      before.stop();
      return start(world, new Agents());
    });

    await finishes(world, after);
  });

  it("pauses a card the runtime refuses for quota and continues it after the retry", async () => {
    const world = createWorld();
    const agents = new Agents({ refusals: 1 });
    const boros = start(world, agents);
    await plan(world, boros, agents);
    await eat(boros);

    await step("pause the card for quota", async () => {
      const fang = await eventually("the card's fang", async () => {
        return (await boros.card(PROJECT, CARD)).fang ?? undefined;
      });
      await eventually("the pause to be told in the fang's chat", async () =>
        (await boros.messages(fang)).find((m) => m.text.startsWith("Paused: the runtime's session quota")),
      );
      expect((await boros.card(PROJECT, CARD)).card.status).toBe("in_progress");
    });

    await finishes(world, boros);
    await step("never block the paused card", async () => {
      expect(agents.refused).toBe(1);
      expect(world.backend.history.map((h) => h.status)).not.toContain("blocked");
    });
  });
});
