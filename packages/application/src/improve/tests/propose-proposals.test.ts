import { MAX_OWN_REQUEST_CHARS, type StreamCommand, TARGET_OWN_REQUEST_CHARS } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { handleCommand } from "../../log/handle-command.ts";
import { openedAs } from "../../log/history.ts";
import { runUntilIdle } from "../../service/run.ts";
import { openOwn } from "../../testing/own.ts";
import { TEXT_WITH_KEY, TEXT_WITH_MARK } from "../../testing/printed-keys.ts";
import { COUNTED, id, measured, opened, PARKED, proposal, REFUSED } from "../../testing/proposing.ts";
import { fromOwner, historyOf, oneStep, plan, statusOf } from "../../testing/requests.ts";
import { spoil } from "../../testing/unreadable.ts";
import { zodSays } from "../../testing/zod-says.ts";
import { ProposalsAnswerSchema } from "../proposal.ts";
import { propose } from "../propose.ts";

const END_OF_INTENT = " It is done when a test holds it.";

describe("a proposal that tries to say up to which tier its change enters the trunk by itself", () => {
  it("opens a stream that names none, and is held to what boros may let in of its own work", async () => {
    const eager = { ...proposal("eager", [PARKED]), autonomy: "T3" };
    const { app, project } = await measured({ perDay: 6, open: 4 }, [eager]);
    app.world.onChange = () => ({ paths: [".env.production"], lines: 1 });

    expect(await propose(app, project)).toEqual(opened("improve-eager"));
    const history = await historyOf(app, id("improve-eager"));
    expect(history[0]?.body).toStrictEqual({
      type: "StreamOpened",
      intent: "Make the tests pass.",
      evidence: [PARKED],
    });
    expect(openedAs(history)).toStrictEqual({ own: true, autonomy: undefined });

    await runUntilIdle(app);
    expect(await statusOf(app, id("improve-eager"))).toMatchObject({
      status: "parked",
      reason: "needs_authorization",
    });
  });

  it("is held to that also if the log of its stream said a tier: who opened the stream decides, not what it names", async () => {
    const { app } = await measured();
    app.world.onChange = () => ({ paths: [".env.production"], lines: 1 });
    const meta = { ...fromOwner("own-eager"), actor: { kind: "system" } as const };
    const said: StreamCommand = {
      type: "OpenStream",
      intent: "Make the tests pass.",
      evidence: [PARKED],
      autonomy: "T3",
    };
    await app.store.transaction((tx) => handleCommand(app, tx, meta, id("improve-eager"), said));
    const history = await historyOf(app, id("improve-eager"));
    expect(openedAs(history)).toStrictEqual({ own: true, autonomy: "T3" });

    await runUntilIdle(app);
    expect(await statusOf(app, id("improve-eager"))).toMatchObject({
      status: "parked",
      reason: "needs_authorization",
    });
  });
});

describe("a proposal whose intent holds a key", () => {
  it("opens a stream with a mark in place of the line that holds it", async () => {
    const leaky = proposal("leaky", [PARKED], TEXT_WITH_KEY);
    const { app, project } = await measured({ perDay: 6, open: 4 }, [leaky]);
    expect(await propose(app, project)).toEqual(opened("improve-leaky"));
    const [first] = await historyOf(app, id("improve-leaky"));
    expect(first?.body).toMatchObject({ type: "StreamOpened", intent: TEXT_WITH_MARK });
  });
});

describe("a proposal that does not become a stream", () => {
  const dropped = async (proposals: unknown[]) => {
    const { app, project } = await measured({ perDay: 6, open: 4 }, proposals);
    return { app, ...(await propose(app, project)) };
  };

  it("quotes no fact of what was measured: none at all, one that is not there, or too little to tell which", async () => {
    const found = await dropped([
      proposal("opinion", []),
      proposal("made-up", ["the gate lint refused work 9 times"]),
      proposal("vague", ["tests » ref"]),
      proposal("enough", ["tests » refu"]),
    ]);
    expect(found.opened).toEqual([id("improve-enough")]);
    expect(found.problems).toEqual([
      "The proposal improve-opinion was dropped: it quotes no fact of what boros measured.",
      "The proposal improve-made-up was dropped: it quotes no fact of what boros measured.",
      "The proposal improve-vague was dropped: it quotes no fact of what boros measured.",
    ]);
  });

  it("asks one character more than boros may ask of itself, and is told with its length while another opens", async () => {
    const tooLong = "x".repeat(MAX_OWN_REQUEST_CHARS + 1);
    const found = await dropped([proposal("long", [PARKED], tooLong), proposal("short", [REFUSED])]);
    expect(found.opened).toEqual([id("improve-short")]);
    expect(found.problems).toEqual([
      "The proposal improve-long was dropped: its request has 8001 characters, and the most is 8000.",
    ]);
    expect(await historyOf(found.app, id("improve-long"))).toEqual([]);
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
      proposals: [proposal("again", [REFUSED, PARKED]), proposal("more", [REFUSED, COUNTED])],
    });

    expect(await propose(app, project)).toEqual({
      opened: [id("improve-more")],
      problems: [
        "The proposal improve-again was dropped: boros already asked for work that rests on the same facts.",
      ],
    });
  });

  it("rests on a fact whose count grew since a stream of boros's own came to rest on it", async () => {
    const { app, project } = await measured({ perDay: 6, open: 4 }, [proposal("first", [REFUSED])]);
    expect(await propose(app, project)).toEqual(opened("improve-first"));
    app.world.onGates = ({ workspace }) =>
      workspace.stream === "fragile"
        ? { kind: "failed", gate: "tests", detail: "2 failed" }
        : { kind: "passed" };
    await plan(app, id("fragile"), oneStep);
    await runUntilIdle(app);
    const now: string[] = [];
    app.world.onPropose = ({ instructions }) => {
      const lines = instructions.split("\n").filter((line) => line.startsWith("- gate: tests » "));
      now.push(...lines.map((line) => line.slice("- ".length)));
      return { proposals: [proposal("again", now)] };
    };

    expect(await propose(app, project)).toEqual({
      opened: [],
      problems: [
        "The proposal improve-again was dropped: boros already asked for work that rests on the same facts.",
      ],
    });
    expect(now).toHaveLength(1);
    expect(now[0]).not.toBe(REFUSED);
  });

  it("has the name of a stream whose log cannot be read, which keeps the name and stops no other proposal", async () => {
    const { app, project } = await measured({ perDay: 6, open: 4 }, [
      proposal("taken", [PARKED]),
      proposal("free", [REFUSED]),
    ]);
    await plan(app, id("improve-taken"), oneStep);
    await spoil(app.store, id("improve-taken"));

    expect(await propose(app, project)).toEqual({
      opened: [id("improve-free")],
      problems: ["The proposal improve-taken was not opened: a stream has that name already."],
    });
  });

  it("has the name of a stream that is there, whoever opened it, or of another proposal of the same answer", async () => {
    const { app, project } = await measured({ perDay: 6, open: 4 }, [
      proposal("taken", [PARKED]),
      proposal("twice", [REFUSED]),
      proposal("Twice", [COUNTED]),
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
    [
      "is no list of proposals",
      { verdict: "approve" },
      `proposals (${zodSays(ProposalsAnswerSchema, { verdict: "approve" }, "proposals")})`,
    ],
    [
      "holds a request that asks nothing",
      { proposals: [proposal("blank", [PARKED], " ")] },
      `proposals.0.intent (${zodSays(ProposalsAnswerSchema, { proposals: [proposal("blank", [PARKED], " ")] }, "proposals.0.intent")})`,
    ],
  ])("comes in an answer that %s: nothing of it is opened", async (_why, answer, wrong) => {
    const { app, project } = await measured();
    app.world.onPropose = () => answer;

    expect(await propose(app, project)).toEqual({
      opened: [],
      problems: [`The proposer ended without the proposals that were asked. What was wrong: ${wrong}.`],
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
    const { app, project } = await measured({ perDay: 6, open: 4 }, [
      proposal("all", [
        "0 changes read",
        " numbers:\n streams  »\t2 ",
        "0 steps committed",
        "own: improve-old",
        "work 2 times",
        "attempts_exhausted » 1 time",
      ]),
    ]);
    await openOwn(app, id("improve-old"), ["an old fact"]);
    await propose(app, project);

    const [first] = await historyOf(app, id("improve-all"));
    expect(first?.body).toMatchObject({
      evidence: [
        PARKED,
        REFUSED,
        "own: improve-old » boros asked for it by itself, and it is queued",
        "numbers: streams » 2 streams, 0 in the trunk, 1 under way",
        COUNTED,
      ],
    });
  });

  it("rests on a fact of a gate that a stream of boros's own rests on only in a sentence kept before the keys", async () => {
    const { app, project } = await measured({ perDay: 6, open: 4 }, [proposal("keyed", [REFUSED])]);
    await openOwn(app, id("improve-old"), ["the gate tests refused work 2 times in 1 stream"]);

    expect(await propose(app, project)).toEqual(opened("improve-keyed"));
  });

  it.each([
    ["as much as boros may ask of itself", MAX_OWN_REQUEST_CHARS],
    ["more than a request aims at", TARGET_OWN_REQUEST_CHARS + 1],
  ])("asks %s, and opens whole", async (_what, chars) => {
    const intent = `${"x".repeat(chars - END_OF_INTENT.length)}${END_OF_INTENT}`;
    const { app, project } = await measured({}, [proposal("long", [PARKED], intent)]);
    expect(await propose(app, project)).toEqual(opened("improve-long"));

    const [first] = await historyOf(app, id("improve-long"));
    expect(first?.body).toMatchObject({ type: "StreamOpened", intent });
  });

  it("is measured after its keys are replaced, and opens when only the key made it too long", async () => {
    const filler = "x".repeat(MAX_OWN_REQUEST_CHARS - TEXT_WITH_MARK.length);
    const { app, project } = await measured({}, [proposal("keyed", [PARKED], `${TEXT_WITH_KEY}${filler}`)]);
    expect(await propose(app, project)).toEqual(opened("improve-keyed"));

    const [first] = await historyOf(app, id("improve-keyed"));
    expect(first?.body).toMatchObject({ intent: `${TEXT_WITH_MARK}${filler}` });
  });
});
