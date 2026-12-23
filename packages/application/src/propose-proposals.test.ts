import { IntentSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { propose } from "./propose.ts";
import { FACTS, id, measured, opened, PARKED, proposal, REFUSED, REPEATED } from "./testing/proposing.ts";
import { historyOf, oneStep, plan } from "./testing/requests.ts";

describe("a proposal that does not become a stream", () => {
  const dropped = async (proposals: unknown[]) => {
    const { app, project } = await measured({ perDay: 6, open: 4 }, proposals);
    return { app, ...(await propose(app, project)) };
  };

  it("quotes no fact of what was measured: none at all, one that is not there, or too little to tell which", async () => {
    const found = await dropped([
      proposal("opinion", []),
      proposal("made-up", ["the gate lint refused work 9 times"]),
      proposal("vague", ["tests refus"]),
      proposal("enough", ["tests refuse"]),
    ]);
    expect(found.opened).toEqual([id("improve-enough")]);
    expect(found.problems).toEqual([
      "The proposal improve-opinion was dropped: it quotes no fact of what boros measured.",
      "The proposal improve-made-up was dropped: it quotes no fact of what boros measured.",
      "The proposal improve-vague was dropped: it quotes no fact of what boros measured.",
    ]);
  });

  it("has a name that names nothing", async () => {
    const found = await dropped([proposal("?!", [PARKED])]);
    expect(found).toMatchObject({
      opened: [],
      problems: ['The proposal "?!" was dropped: its name names nothing.'],
    });
  });

  it("rests only on facts that a stream of boros's own already rests on, under any name", async () => {
    const { app, project } = await measured({ perDay: 6, open: 4 }, [proposal("first", [PARKED, REFUSED])]);
    await propose(app, project);
    app.world.onPropose = () => ({
      proposals: [proposal("again", [REFUSED, PARKED]), proposal("more", [REFUSED, REPEATED])],
    });

    expect(await propose(app, project)).toEqual({
      opened: [id("improve-more")],
      problems: [
        "The proposal improve-again was dropped: boros already asked for work that rests on the same facts.",
      ],
    });
  });

  it("has the name of a stream that is there, whoever opened it, or of another proposal of the same answer", async () => {
    const { app, project } = await measured({ perDay: 6, open: 4 }, [
      proposal("taken", [PARKED]),
      proposal("twice", [REFUSED]),
      proposal("Twice", [REPEATED]),
    ]);
    await plan(app, id("improve-taken"), oneStep);

    expect(await propose(app, project)).toEqual({
      opened: [id("improve-twice")],
      problems: [
        "The proposal improve-taken was not opened: a stream has that name already.",
        "The proposal improve-twice was not opened: a stream has that name already.",
      ],
    });
    expect((await historyOf(app, id("improve-taken"))).map((event) => event.body.type)).toEqual([
      "StreamPlanned",
    ]);
    expect(await historyOf(app, id("improve-twice"))).toHaveLength(1);
  });

  it.each([
    ["is no list of proposals", { verdict: "approve" }],
    ["holds a request that asks nothing", { proposals: [proposal("blank", [PARKED], " ")] }],
  ])("comes in an answer that %s: nothing of it is opened", async (_why, answer) => {
    const { app, project } = await measured();
    app.world.onPropose = () => answer;

    expect(await propose(app, project)).toEqual({
      opened: [],
      problems: ["The proposer ended without the proposals that were asked."],
    });
  });
});

describe("a proposal that becomes a stream", () => {
  it("is named in lower case with single dashes, in forty characters at most after what starts it", async () => {
    const { app, project } = await measured({ perDay: 6, open: 4 }, [
      proposal("  Gate_Notes: v2 ", [PARKED]),
      proposal("a".repeat(41), [REFUSED]),
    ]);
    expect(await propose(app, project)).toEqual(opened("improve-gate-notes-v2", `improve-${"a".repeat(40)}`));
  });

  it("rests on every fact that one of its quotes is found in, however the quote is spaced, and on five at most", async () => {
    const { app, project } = await measured({}, [
      proposal("all", [
        "0 changes read",
        " numbers:\n 1  streams ",
        "0 steps committed",
        "was repeated",
        "work 2 times",
        "attempts_exhausted. The",
      ]),
    ]);
    await propose(app, project);

    const [first] = await historyOf(app, id("improve-all"));
    expect(first?.body).toMatchObject({ evidence: FACTS.slice(0, 5) });
  });

  it("asks as much as an intent holds, and is cut there with a mark", async () => {
    const { app, project } = await measured({}, [proposal("long", [PARKED], "x".repeat(3_000))]);
    await propose(app, project);

    const [first] = await historyOf(app, id("improve-long"));
    const intent = first?.body.type === "StreamOpened" ? first.body.intent : "";
    expect(intent).toHaveLength(IntentSchema.maxLength ?? 0);
    expect(intent.endsWith("xxx [cut]")).toBe(true);
  });
});
