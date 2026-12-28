import { describe, expect, it } from "vitest";
import { stopStrays } from "../../agent/work.ts";
import { CandidateRefused } from "../../gates/candidate.ts";
import type { GateEvidence } from "../../gates/gate-runner.ts";
import { type ProjectConfig, ProjectConfigSchema } from "../../project/project.ts";
import { type TestApplication, testApplication } from "../../testing/fakes.ts";
import {
  BOTH_WAYS_TO_HOLD_GATES,
  NOTHING_LEFT,
  REHEARSED,
  REHEARSED_IN_CONTAINER,
} from "../../testing/rehearsals.ts";
import { until } from "../../testing/requests.ts";
import { rehearseTrunk } from "../rehearsal.ts";

function gateThatRefuses(app: TestApplication, refusing: string, printed = "1 failed"): string[] {
  const ran: string[] = [];
  app.world.onGate = ({ name }) => {
    ran.push(name);
    return name === refusing ? { kind: "refused", printed } : { kind: "passed" };
  };
  return ran;
}

function evidenceOf(gate: string, firstLines = "1 failed"): GateEvidence {
  return { kind: "failed", gate, ending: { kind: "exited", exitCode: 1 }, firstLines };
}

describe("a rehearsal in which a command does not pass", () => {
  it.each(BOTH_WAYS_TO_HOLD_GATES)(
    "ends there, and names the gate with its evidence, $held",
    async ({ project }) => {
      const app = testApplication({ project });
      const ran = gateThatRefuses(app, "lint");
      expect(await rehearseTrunk(app, project)).toEqual({
        kind: "command_did_not_pass",
        part: "gates",
        evidence: evidenceOf("lint"),
        cleaning: NOTHING_LEFT,
      });
      expect(ran).toEqual(["install", "lint"]);
    },
  );

  it.each(BOTH_WAYS_TO_HOLD_GATES)(
    "says that it is of the setup, and runs no gate, $held",
    async ({ project }) => {
      const app = testApplication({ project });
      const ran = gateThatRefuses(app, "install", "no such package");
      expect(await rehearseTrunk(app, project)).toEqual({
        kind: "command_did_not_pass",
        part: "setup",
        evidence: evidenceOf("install", "no such package"),
        cleaning: NOTHING_LEFT,
      });
      expect(ran).toEqual(["install"]);
    },
  );

  describe.each(BOTH_WAYS_TO_HOLD_GATES)("when the setup and the gates share a name, $held", (way) => {
    const setup = [
      { name: "install", command: ["pnpm", "install"] },
      { name: "tests", command: ["pnpm", "prepare-tests"] },
    ];
    const project = ProjectConfigSchema.parse({ ...way.project, setup });

    it.each([
      { refusing: "prepare-tests", part: "setup" },
      { refusing: "test", part: "gates" },
    ])("says that pnpm $refusing is of the $part, with evidence and without", async ({ refusing, part }) => {
      const app = testApplication({ project });
      app.world.onGate = ({ command }) =>
        command[1] === refusing ? { kind: "refused", printed: "1 failed" } : { kind: "passed" };
      expect(await rehearseTrunk(app, project)).toEqual({
        kind: "command_did_not_pass",
        part,
        evidence: evidenceOf("tests"),
        cleaning: NOTHING_LEFT,
      });

      app.world.evidenceOfFailedGate = async () => undefined;
      expect(await rehearseTrunk(app, project)).toMatchObject({ kind: "command_left_no_evidence", part });
    });
  });

  it("tells one that could not run apart, with what the sandbox refused", async () => {
    const app = testApplication({ project: REHEARSED });
    gateThatRefuses(app, "tests");
    const evidence: GateEvidence = {
      kind: "could_not_run",
      gate: "tests",
      ending: { kind: "exited", exitCode: 71 },
      firstLines: "sandbox-exec: execvp() failed",
      refusals: ["Operation not permitted"],
    };
    app.world.evidenceOfFailedGate = async (request) =>
      request === app.world.rounds[0] ? evidence : undefined;
    expect(await rehearseTrunk(app, REHEARSED)).toEqual({
      kind: "command_did_not_pass",
      part: "gates",
      evidence,
      cleaning: NOTHING_LEFT,
    });
  });

  it("tells a command of the setup that a signal ended as its evidence does, and as the round does without it", async () => {
    const app = testApplication({ project: REHEARSED });
    app.world.onGate = () => ({ kind: "ended_by_signal", exitCode: 137, printed: "out of memory" });
    expect(await rehearseTrunk(app, REHEARSED)).toEqual({
      kind: "command_did_not_pass",
      part: "setup",
      evidence: {
        kind: "failed",
        gate: "install",
        ending: { kind: "signalled", exitCode: 137 },
        firstLines: "out of memory",
      },
      cleaning: NOTHING_LEFT,
    });

    app.world.evidenceOfFailedGate = async () => undefined;
    expect(await rehearseTrunk(app, REHEARSED)).toEqual({
      kind: "command_left_no_evidence",
      part: "setup",
      outcome: {
        kind: "could_not_run",
        gate: "install",
        detail: "ended by a signal, with exit code 137\nout of memory",
      },
      why: "The gates kept no evidence of it.",
      cleaning: NOTHING_LEFT,
    });
  });

  it("still names the command, with what it printed last, when there is no evidence or it cannot be read", async () => {
    const app = testApplication({ project: REHEARSED });
    gateThatRefuses(app, "tests", "2 failed");
    const outcome = { kind: "failed", gate: "tests", detail: "2 failed" };
    const named = { kind: "command_left_no_evidence", part: "gates", outcome };

    app.world.evidenceOfFailedGate = async () => undefined;
    expect(await rehearseTrunk(app, REHEARSED)).toEqual({
      ...named,
      why: "The gates kept no evidence of it.",
      cleaning: NOTHING_LEFT,
    });
    app.world.evidenceOfFailedGate = () => Promise.reject(new Error("The result cannot be read."));
    expect(await rehearseTrunk(app, REHEARSED)).toEqual({
      ...named,
      why: "The result cannot be read.",
      cleaning: NOTHING_LEFT,
    });
  });
});

describe("a rehearsal that could not begin its round", () => {
  const spoiled: [string, ProjectConfig, (app: TestApplication, thrown: Error) => void][] = [
    [
      "workspace",
      REHEARSED,
      ({ world }, thrown) => {
        world.prepare = () => Promise.reject(thrown);
      },
    ],
    [
      "candidate",
      REHEARSED,
      ({ world }, thrown) => {
        world.candidate = () => Promise.reject(new CandidateRefused(thrown.message));
      },
    ],
    [
      "container",
      REHEARSED_IN_CONTAINER,
      ({ world }, thrown) => {
        world.export = () => Promise.reject(thrown);
      },
    ],
    [
      "container",
      REHEARSED_IN_CONTAINER,
      ({ world }, thrown) => {
        world.onGates = ({ inContainer }) => {
          if (inContainer) throw thrown;
          return { kind: "passed" };
        };
      },
    ],
    [
      "round",
      REHEARSED,
      ({ world }, thrown) => {
        world.onGates = () => {
          throw thrown;
        };
      },
    ],
  ];

  it.each(spoiled)("answers that the %s was not made ready, and why", async (missing, project, spoil) => {
    const app = testApplication({ project });
    spoil(app, new Error("The image shop-checks:3 is not on this machine."));
    expect(await rehearseTrunk(app, project)).toEqual({
      kind: "not_made_ready",
      missing,
      why: "The image shop-checks:3 is not on this machine.",
      cleaning: NOTHING_LEFT,
    });
  });
});

describe("a rehearsal whose round is ended by a boros that starts", () => {
  it("says that it was cut short and blames no gate, and may be asked again", async () => {
    const app = testApplication({ project: REHEARSED });
    const walkRound = app.world.onGates;
    app.world.onGates = () => new Promise(() => {});
    const rehearsing = rehearseTrunk(app, REHEARSED);
    await until(() => app.world.rounds.length === 1);

    expect(await stopStrays(app)).toBe(1);
    expect(await rehearsing).toEqual({
      kind: "cut_short",
      why: `The round ${app.world.rounds[0]?.ref.id} ended without saying how.`,
      cleaning: NOTHING_LEFT,
    });

    app.world.onGates = walkRound;
    expect(await rehearseTrunk(app, REHEARSED)).toMatchObject({ kind: "passed" });
  });
});
