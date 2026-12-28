import { CommitIdSchema, PolicySchema, type StreamEvent } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { briefOf } from "../../briefs/brief.ts";
import { failureTold } from "../../briefs/earlier-tries-told.ts";
import { readJudgeOfRefusedChange } from "../../gates/refused-whole.ts";
import { outlineOf } from "../../improve/outline.ts";
import { recordTextOf } from "../../merge/change-text.ts";
import { ProjectConfigSchema } from "../../project/project.ts";
import { rehearseTrunk } from "../../queue/rehearsal.ts";
import { runUntilIdle } from "../../service/run.ts";
import { callsIn } from "../../testing/deaths.ts";
import { DONE } from "../../testing/endings.ts";
import {
  benchWithEntryGate,
  PROJECT_WITH_ENTRY_GATE,
  READ_BY_A_REVIEWER,
} from "../../testing/entry-gates.ts";
import { testApplication } from "../../testing/fakes.ts";
import { followedBy, plainLog } from "../../testing/record-logs.ts";
import { NOTHING_LEFT, namesOfGatesIn } from "../../testing/rehearsals.ts";
import { historyOf, oneStep, open, plan, stream } from "../../testing/requests.ts";
import { analystBriefOf } from "../analyst-brief.ts";
import { writeLadderEndBrief } from "../ladder-end-brief.ts";

const commit = CommitIdSchema.parse("89abcdef0123456789abcdef0123456789abcdef");
const refused = { kind: "change_refused", gate: "sandbox", detail: "no sandbox held it" } as const;
const TOLD_AT_ENTRY =
  "Then the last gates before the trunk, which run on the machine of boros with no sandbox and are not among the checks of this step, judged the whole change, and the check sandbox refused it. The end of what the check printed:\nno sandbox held it";

describe("a project with an unheld gate", () => {
  it("lists the held ones alone to whoever plans, writes, reads or diagnoses the work", async () => {
    const policy = PolicySchema.parse({
      ...READ_BY_A_REVIEWER,
      maxAttemptsPerStep: 1,
      routes: {
        ...READ_BY_A_REVIEWER.routes,
        diagnose: { runtime: "fake", model: "diagnoser" },
        rescue: { runtime: "fake", model: "strongest" },
      },
      replan: { times: 1 },
    });
    const { world } = await (async () => {
      const { app } = benchWithEntryGate([], { policy });
      app.world.onReplan = () => ({
        steps: [{ title: "Add the model", instructions: "Write it in cents." }],
        assumptions: [],
      });
      app.world.onRun = ({ instructions }) =>
        instructions === "Write it in cents." ? DONE : { kind: "failed", why: "It does not build." };
      await open(app, stream);
      await runUntilIdle(app);
      return app;
    })();

    const told = new Map(
      world.requests.map(({ purpose, brief, instructions }) => [purpose, brief?.opening ?? instructions]),
    );
    expect([...told.keys()].sort()).toEqual(["diagnose", "implement", "plan", "replan", "review"]);
    for (const text of told.values()) expect(text).not.toMatch(/sandbox/);
    for (const purpose of ["implement", "plan", "replan"] as const)
      expect(told.get(purpose)).toContain("run-the-tests");
    expect(told.get("review")).toContain("tests");
  });

  it("is shown with the names of all its gates, the unheld one too", () => {
    expect(outlineOf(PROJECT_WITH_ENTRY_GATE).gates).toEqual(["sandbox", "tests"]);
  });

  it("has a change to a file that its unheld gate runs read as a change to what judges the work", async () => {
    const project = ProjectConfigSchema.parse({
      ...PROJECT_WITH_ENTRY_GATE,
      gates: [{ name: "sandbox", command: ["node", "scripts/unheld.mjs"], unheld: true }],
    });
    const { app } = benchWithEntryGate([], { project });
    app.world.onChange = () => ({ paths: ["scripts/unheld.mjs"], lines: 6 });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const assessed = (await historyOf(app, stream)).find(({ body }) => body.type === "ChangeAssessed");
    expect(assessed?.body).toMatchObject({ because: "scripts/unheld.mjs decides how a change is judged." });
  });

  it("is rehearsed without it", async () => {
    const app = testApplication({ project: PROJECT_WITH_ENTRY_GATE });
    expect(await rehearseTrunk(app, PROJECT_WITH_ENTRY_GATE)).toEqual({
      kind: "passed",
      cleaning: NOTHING_LEFT,
    });
    expect(app.world.rounds.map(namesOfGatesIn)).toEqual([["install", "tests"]]);
  });

  it("has nothing to rehearse when that gate is its only command", async () => {
    const [unheld] = PROJECT_WITH_ENTRY_GATE.gates;
    const project = ProjectConfigSchema.parse({ ...PROJECT_WITH_ENTRY_GATE, gates: [unheld], setup: [] });
    const calls = await callsIn(testApplication({ project }), async (counted) => {
      expect(await rehearseTrunk(counted, project)).toEqual({ kind: "nothing_to_rehearse" });
    });
    expect(calls).toBe(0);
  });
});

describe("what the pull request says of the last gates before the trunk", () => {
  const earlier = CommitIdSchema.parse("0123456789abcdef0123456789abcdef01234567");
  const held: StreamEvent = {
    type: "GatesPassed",
    purpose: "change",
    commit: earlier,
    gates: ["tests"],
    remote: true,
  };
  const last = { type: "GatesPassed" as const, purpose: "entry" as const, commit, gates: ["sandbox"] };
  const HELD_TOLD =
    "- The gates of the project that passed at the commit 0123456789abcdef0123456789abcdef01234567: `tests`.\n- The checks at its remote: passed.\n";
  const LAST_TOLD =
    "- The last gates before the trunk, which no sandbox held, that passed at the commit 89abcdef0123456789abcdef0123456789abcdef: `sandbox`.\n";

  async function judgedBy(...rounds: StreamEvent[]): Promise<string> {
    return recordTextOf(PROJECT_WITH_ENTRY_GATE, stream, followedBy(await plainLog(), ...rounds)).body;
  }

  it("comes after the gates that passed before, their commit and the remote", async () => {
    expect(await judgedBy(held, last)).toContain(`What judged it:\n\n${HELD_TOLD}${LAST_TOLD}- Risk tier`);
  });

  it("names no commit when the log names none", async () => {
    const { commit: _commit, ...unnamed } = last;
    expect(await judgedBy(held, unnamed)).toContain(
      `${HELD_TOLD}- The last gates before the trunk, which no sandbox held, that passed: \`sandbox\`.\n- Risk tier`,
    );
  });

  it.each<[string, StreamEvent[]]>([
    ["the round had none", [held, { ...last, gates: [] }]],
    ["the log does not name them", [held, { type: "GatesPassed", purpose: "entry", commit }]],
    ["they passed another commit, before a round that came later", [last, held]],
    ["no round passed", []],
  ])("is nothing when %s", async (_when, rounds) => {
    const body = await judgedBy(...rounds);
    expect(body).not.toContain("last gates before the trunk");
    expect(body).toContain("- The gates of the project that passed");
  });
});

describe("a whole change that the last gates before the trunk refused", () => {
  const work = {
    plan: [{ title: "Add the model", instructions: "Write it." }],
    isStepStarted: true,
    isWorkInFolder: false,
    repairedFor: refused,
    judgeOfChange: "entry_gates",
    refusal: undefined,
    rounds: [],
  } as const;
  const asked = { intent: "Sell books", step: 0, work } as const;
  const atLadderEnd = {
    ...asked,
    moved: { steps: [], findings: [], checks: [], refusals: [] },
    goOn: "may_be_answered",
  } as const;

  it("is told so to a run that starts from it, and to one that starts anew", () => {
    const step = {
      intent: "Sell books",
      step: 0,
      steps: 1,
      title: "Add the model",
      instructions: "Write it.",
      gates: [],
      guidance: "Leave your changes uncommitted.\n",
      judgeOfChange: "entry_gates",
    } as const;
    for (const clean of [false, true]) {
      const continues = { interrupted: false, feedback: refused, clean };
      expect(briefOf({ ...step, continues }).opening).toContain(TOLD_AT_ENTRY);
    }
  });

  it("is told so to an analyst, whichever question it is asked", () => {
    const spent = {
      spentMicroUsd: 1,
      forecast: { costMicroUsd: 1, basis: "like_streams", streams: 1 },
    } as const;
    expect(analystBriefOf({ ...asked, ...spent })).toContain(TOLD_AT_ENTRY);
    expect(writeLadderEndBrief({ ...atLadderEnd, feedback: refused })).toContain(TOLD_AT_ENTRY);
    expect(writeLadderEndBrief({ ...atLadderEnd, feedback: { kind: "conflict" } })).toContain(TOLD_AT_ENTRY);
  });

  it("is told as refused by the remote when nothing says who judged it", () => {
    expect(failureTold(refused)).toContain("Then the checks at the project's remote judged the whole change");
    expect(failureTold(refused, "entry_gates")).toContain(TOLD_AT_ENTRY);
  });
});

describe("who refused a whole change last", () => {
  const byPurpose = (purpose: "step" | "change" | "entry"): StreamEvent => ({
    type: "GatesFailed",
    purpose,
    gate: "sandbox",
    detail: "no",
  });

  it.each([
    ["the remote, when nothing did", [], "checks_at_remote"],
    ["the last gates", [byPurpose("change"), byPurpose("entry")], "entry_gates"],
    ["the remote, after the last gates", [byPurpose("entry"), byPurpose("change")], "checks_at_remote"],
    [
      "the last gates, whatever refused a repair since",
      [byPurpose("entry"), byPurpose("step")],
      "entry_gates",
    ],
  ] as const)("is %s", async (_who, refusals, judge) => {
    expect(readJudgeOfRefusedChange(followedBy(await plainLog(), ...refusals))).toBe(judge);
  });
});
