import {
  type Answer,
  type CommitId,
  EffectIdSchema,
  EffectSchema,
  type GateOutcome,
  MS_PER_MINUTE,
} from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { carryOutChecks, carryOutGates } from "./carry-out-gates.ts";
import { type ProjectConfig, ProjectConfigSchema } from "./project.ts";
import type { CommitStanding } from "./remote-checks.ts";
import { runUntilIdle } from "./run.ts";
import { FakeChecks } from "./testing/checks.ts";
import { handClock } from "./testing/clocks.ts";
import { TEST_POLICY, TEST_PROJECT, type TestApplication, testApplication } from "./testing/fakes.ts";
import { runPastPauses } from "./testing/pauses.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "./testing/requests.ts";

const project = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  remote: { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] },
  checks: { repository: "acme/shop", certain: ["mutation"] },
});

class ChecksAskedToStand extends FakeChecks {
  readonly askedToStand: CommitId[] = [];
  onStanding: ((commit: CommitId) => CommitStanding) | undefined = undefined;

  override async standing(asking: ProjectConfig, commit: CommitId): Promise<CommitStanding> {
    this.askedToStand.push(commit);
    return this.onStanding ? this.onStanding(commit) : super.standing(asking, commit);
  }
}

function shopWithChecks() {
  const checks = new ChecksAskedToStand();
  const clock = handClock();
  return { app: testApplication({ project, checks, clock }), checks, clock };
}

async function shopWithBookWritten() {
  const { app, checks } = shopWithChecks();
  const { path } = await app.workspaces.prepare(project, stream);
  app.world.memory.write(path, "src/books.ts", "export const books = [];\n");
  return { app, checks };
}

async function carryOutRound(app: TestApplication, round: string): Promise<Answer> {
  const pending = {
    id: EffectIdSchema.parse(round),
    stream,
    origin: { organization: project.organization, project: project.id },
    effect: EffectSchema.parse({ kind: "RunGates", ask: 4, purpose: "step" }),
  };
  const here = await carryOutGates(app, project, pending);
  return here.type === "ReportLocalGatesPassed" ? carryOutChecks(app, project, pending) : here;
}

const PASSED: Answer = { type: "ReportGates", outcome: { kind: "passed" } };

describe("work whose commit stands passed at the remote", () => {
  it("is not offered and not judged there, and enters the trunk once the gates of this machine passed", async () => {
    const { app, checks } = shopWithChecks();
    const passGates = app.world.onGates;
    const alreadyPassed: CommitId[] = [];
    app.world.onGates = (request) => {
      const taken = app.world.candidates.taken.at(-1);
      if (!taken) throw new Error("The gates ran before a candidate was taken.");
      const commit = app.world.memory.onTrunk(taken.commit);
      alreadyPassed.push(commit);
      checks.ran(commit, [{ kind: "ended-well", name: "verify" }]);
      return passGates(request);
    };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(app.world.rounds).toHaveLength(1);
    expect(alreadyPassed).toHaveLength(1);
    expect(checks.askedToStand).toEqual(alreadyPassed);
    expect(app.world.candidates.offered).toEqual([]);
    expect(checks.judged).toEqual([]);
  });

  it("is offered once and judged once in two rounds on the same files and the same trunk, whose gates run twice", async () => {
    const { app, checks } = await shopWithBookWritten();

    expect(await carryOutRound(app, "first-round")).toEqual(PASSED);
    expect(await carryOutRound(app, "second-round")).toEqual(PASSED);

    expect(app.world.rounds).toHaveLength(2);
    expect(new Set(app.world.candidates.taken.map((taken) => taken.commit)).size).toBe(2);
    expect(checks.judged).toHaveLength(1);
    expect(app.world.candidates.offered).toEqual(checks.judged);
    expect(checks.askedToStand).toEqual([...checks.judged, ...checks.judged]);
  });

  it("is offered and judged again after the trunk moved, though the trunk changed none of its files", async () => {
    const { app, checks } = await shopWithBookWritten();

    expect(await carryOutRound(app, "first-round")).toEqual(PASSED);
    app.world.memory.repository.land("notes.txt", "from elsewhere\n");
    expect(await carryOutRound(app, "second-round")).toEqual(PASSED);

    expect(new Set(checks.judged).size).toBe(2);
    expect(checks.judged).toHaveLength(2);
    expect(app.world.candidates.offered).toEqual(checks.judged);
  });
});

const REFUSED = { kind: "failed", gate: "mutation", detail: "3 unnoticed" } as const;

describe("work whose commit does not stand passed at the remote", () => {
  const answers: { standing: CommitStanding; judgement: GateOutcome; reported: GateOutcome }[] = [
    {
      standing: { kind: "refused", check: "mutation", runs: 1 },
      judgement: REFUSED,
      reported: { ...REFUSED, certain: true },
    },
    { standing: { kind: "unfinished" }, judgement: REFUSED, reported: { ...REFUSED, certain: true } },
    { standing: { kind: "unfinished" }, judgement: { kind: "passed" }, reported: { kind: "passed" } },
    { standing: { kind: "none" }, judgement: REFUSED, reported: { ...REFUSED, certain: true } },
    { standing: { kind: "none" }, judgement: { kind: "passed" }, reported: { kind: "passed" } },
  ];

  it.each(answers)(
    "is offered once and judged once when it stands at $standing.kind, and is $judgement.kind as its checks then say",
    async ({ standing, judgement, reported }) => {
      const { app, checks } = await shopWithBookWritten();
      checks.onStanding = () => standing;
      checks.onChecks = () => judgement;

      expect(await carryOutRound(app, "first-round")).toEqual({ type: "ReportGates", outcome: reported });
      expect(checks.judged).toHaveLength(1);
      expect(checks.askedToStand).toEqual(checks.judged);
      expect(app.world.candidates.offered).toEqual(checks.judged);
    },
  );
});

describe("how the commit of a stream stands at the remote", () => {
  it("is not asked when a gate of this machine refuses the work", async () => {
    const { app, checks } = await shopWithBookWritten();
    app.world.onGates = () => ({ kind: "failed", gate: "tests", detail: "1 failed" });

    expect(await carryOutRound(app, "first-round")).toMatchObject({ outcome: { gate: "tests" } });
    expect(checks.askedToStand).toEqual([]);
    expect(app.world.candidates.offered).toEqual([]);
  });

  it("stops the stream when the forge cannot say it, lets nothing pass, and is asked again once the forge is back", async () => {
    const { app, checks, clock } = shopWithChecks();
    const away = "GitHub answered 503 to the question of how the commit stands.";
    checks.onStanding = () => {
      throw new Error(away);
    };
    await plan(app, stream, oneStep);
    await runPastPauses(app, clock);

    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "effect_failed" });
    const history = await historyOf(app, stream);
    expect(history.at(-1)?.body).toMatchObject({ type: "StreamParked", detail: away });
    const kinds = history.map((event) => event.body.type);
    expect(kinds).not.toContain("GatesPassed");
    expect(kinds).not.toContain("GatesFailed");
    expect(app.world.candidates.offered).toEqual([]);
    expect(checks.judged).toEqual([]);

    checks.onStanding = undefined;
    clock.advance(TEST_POLICY.revisit.afterMinutes * MS_PER_MINUTE);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(checks.judged).toHaveLength(1);
  });
});
