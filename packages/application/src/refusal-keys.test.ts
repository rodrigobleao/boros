import {
  EffectIdSchema,
  EffectSchema,
  type GateOutcome,
  MAX_CHECKED_LINE_CHARS,
  MAX_GATE_DETAIL_CHARS,
  MAX_SUMMARY_CHARS,
} from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { CandidateRefused } from "./candidate.ts";
import { carryOutChecks, carryOutGates } from "./carry-out-gates.ts";
import type { PendingEffect } from "./ports.ts";
import { ProjectConfigSchema } from "./project.ts";
import { runUntilIdle } from "./run.ts";
import { FakeChecks } from "./testing/checks.ts";
import { handClock } from "./testing/clocks.ts";
import { TEST_PROJECT, testApplication } from "./testing/fakes.ts";
import { runPastPauses } from "./testing/pauses.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "./testing/requests.ts";
import { RecordedTroubles } from "./testing/troubles.ts";

const gatesOf: PendingEffect = {
  id: EffectIdSchema.parse("gates-of-the-step"),
  stream,
  origin: { organization: TEST_PROJECT.organization, project: TEST_PROJECT.id },
  effect: EffectSchema.parse({ kind: "RunGates", ask: 4, purpose: "step" }),
};

const checksOf: PendingEffect = {
  ...gatesOf,
  id: EffectIdSchema.parse("checks-of-the-step"),
  effect: EffectSchema.parse({ kind: "AwaitChecks", ask: 5, purpose: "step" }),
};

const projectWithChecks = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  remote: { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] },
  checks: { repository: "acme/shop" },
});

const projectWithSetup = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  setup: [{ name: "install", command: ["install-what-it-needs"] }],
});

const PART_OF_THE_KEY = "Q7w";
const keyOfGitHub = ["gh", "p_", PART_OF_THE_KEY.repeat(12)].join("");
const keyIdOfAws = ["AK", "IA", "QMZ2".repeat(4)].join("");
const CUT_MARK = "[the start of the output is not shown]\n";

async function detailReportedOf(printed: string): Promise<string> {
  const app = testApplication({});
  app.world.onGates = () => ({ kind: "failed", gate: "tests", detail: printed });
  await app.workspaces.prepare(TEST_PROJECT, stream);
  const answer = await carryOutGates(app, TEST_PROJECT, gatesOf);
  if (answer.type !== "ReportGates" || answer.outcome.kind !== "failed") throw new Error("No gate refused.");
  return answer.outcome.detail;
}

describe("a key in what a gate printed", () => {
  it("is reported as the name of its kind when the output is short, and the rest as it was", async () => {
    expect(await detailReportedOf(`expected 200, got 401\nsent ${keyOfGitHub} to the shop\n`)).toBe(
      "expected 200, got 401\nsent [a key: GitHub token] to the shop\n",
    );
  });

  it("is reported as the name of its kind in the end that is kept of a long output", async () => {
    const long = `${"y\n".repeat(MAX_GATE_DETAIL_CHARS)}sent ${keyOfGitHub}\nexpected 200, got 401`;
    const reported = await detailReportedOf(`The gate refused.\n${long}`);

    expect(reported.startsWith("The gate refused.\n[what came between is not shown]\n")).toBe(true);
    expect(reported.endsWith("y\nsent [a key: GitHub token]\nexpected 200, got 401")).toBe(true);
    expect(reported).not.toContain(PART_OF_THE_KEY);
    expect(reported).toHaveLength(MAX_GATE_DETAIL_CHARS);
  });

  it("leaves no part of itself where the output is cut in the middle of it", async () => {
    const charsKept = MAX_GATE_DETAIL_CHARS - CUT_MARK.length;
    for (let charsOfKeyKept = 1; charsOfKeyKept < keyOfGitHub.length; charsOfKeyKept += 1) {
      const after = ` ${"y".repeat(charsKept - charsOfKeyKept - 1)}`;
      const reported = await detailReportedOf(`${"x".repeat(100)} ${keyOfGitHub}${after}`);

      expect(reported).toHaveLength(MAX_GATE_DETAIL_CHARS);
      expect(reported.startsWith(CUT_MARK)).toBe(true);
      expect(reported.endsWith(after)).toBe(true);
      expect(reported.slice(CUT_MARK.length, -after.length)).toBe(
        `${"x".repeat(100)} [a key: GitHub token]`.slice(-charsOfKeyKept),
      );
    }
  });

  it("counts by the name of its kind, and not by its own length, when the output is measured", async () => {
    const fitsOnceReplaced = `${"x".repeat(MAX_GATE_DETAIL_CHARS - "[a key: GitHub token]".length - 1)} `;
    expect(await detailReportedOf(`${fitsOnceReplaced}${keyOfGitHub}`)).toBe(
      `${fitsOnceReplaced}[a key: GitHub token]`,
    );

    const fitsUntilReplaced = `${"x".repeat(MAX_GATE_DETAIL_CHARS - keyIdOfAws.length - 1)} `;
    const reported = await detailReportedOf(`${fitsUntilReplaced}${keyIdOfAws}`);
    expect(reported).toHaveLength(MAX_GATE_DETAIL_CHARS);
    expect(reported.startsWith(`${CUT_MARK}x`)).toBe(true);
    expect(reported.endsWith("x [a key: AWS access key id]")).toBe(true);
  });

  it("does not get past in a line too long to check, which is replaced whole, and the lines around it stay", async () => {
    const long = `${keyOfGitHub} `.padEnd(MAX_CHECKED_LINE_CHARS + 1, "x");
    expect(await detailReportedOf(`expected 200, got 401\n${long}\nthe end`)).toBe(
      "expected 200, got 401\n[a key: line too long to check]\nthe end",
    );
  });

  it("is in no event of the stream, and the next run is told its kind", async () => {
    const app = testApplication({});
    let asked = 0;
    app.world.onGates = (): GateOutcome =>
      asked++ < 2
        ? { kind: "failed", gate: "tests", detail: `Unauthorized: ${keyOfGitHub}` }
        : { kind: "passed" };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const history = await historyOf(app, stream);
    expect(history.map(({ body }) => body)).toContainEqual(
      expect.objectContaining({ type: "GatesFailed", detail: "Unauthorized: [a key: GitHub token]" }),
    );
    expect(JSON.stringify(history)).not.toContain(PART_OF_THE_KEY);
    const told = JSON.stringify(app.world.requests.map(({ brief }) => brief));
    expect(told).toContain("Unauthorized: [a key: GitHub token]");
    expect(told).not.toContain(PART_OF_THE_KEY);
  });
});

describe("a key in the detail of a refusal that no gate of the project made", () => {
  it("is reported as the name of its kind when a check at the remote printed it", async () => {
    const checks = new FakeChecks();
    checks.onChecks = () => ({ kind: "failed", gate: "verify", detail: `Unauthorized: ${keyOfGitHub}` });
    const app = testApplication({ project: projectWithChecks, checks });
    await app.workspaces.prepare(projectWithChecks, stream);
    expect(await carryOutGates(app, projectWithChecks, gatesOf)).toEqual({ type: "ReportLocalGatesPassed" });

    expect(await carryOutChecks(app, projectWithChecks, checksOf)).toEqual({
      type: "ReportGates",
      outcome: { kind: "failed", gate: "verify", detail: "Unauthorized: [a key: GitHub token]" },
    });
  });

  it("is reported as the name of its kind when a line that a replanting left marked holds it", async () => {
    const app = testApplication({});
    app.world.onMarksLeft = () => [{ path: "shop.env", line: 3, text: `<<<<<<< ${keyOfGitHub}` }];
    const answer = await carryOutGates(app, TEST_PROJECT, gatesOf);

    expect(answer).toMatchObject({
      outcome: {
        gate: "conflict-marks",
        detail: expect.stringContaining("\nshop.env, line 3: <<<<<<< [a key: GitHub token]\n"),
      },
    });
    expect(JSON.stringify(answer)).not.toContain(PART_OF_THE_KEY);
  });

  it("is reported as the name of its kind when the workspace refuses to give a candidate", async () => {
    const app = testApplication({});
    app.world.candidate = () =>
      Promise.reject(new CandidateRefused(`A run made a repository at ${keyOfGitHub}.`));
    await app.workspaces.prepare(TEST_PROJECT, stream);

    expect(await carryOutGates(app, TEST_PROJECT, gatesOf)).toMatchObject({
      outcome: { gate: "candidate", detail: "A run made a repository at [a key: GitHub token]." },
    });
  });

  it("is reported as the name of its kind when it is in the name of a file that boros's own check refuses", async () => {
    const app = testApplication({});
    const workspace = await app.workspaces.prepare(TEST_PROJECT, stream);
    app.world.memory.write(workspace.path, `keys/${keyOfGitHub}.txt`, `${keyOfGitHub}\n`);
    const answer = await carryOutGates(app, TEST_PROJECT, gatesOf);

    expect(answer).toMatchObject({
      outcome: {
        gate: "keys",
        detail: expect.stringContaining("\nkeys/[a key: GitHub token].txt, line 1: GitHub token\n"),
      },
    });
    expect(JSON.stringify(answer)).not.toContain(PART_OF_THE_KEY);
  });
});

async function streamWhoseSetupPrinted(printed: string) {
  const clock = handClock();
  const app = testApplication({ clock, project: projectWithSetup });
  app.world.onGates = () => ({ kind: "failed", gate: "install", detail: printed });
  await plan(app, stream, oneStep);
  await runPastPauses(app, clock);
  return { status: await statusOf(app, stream), log: JSON.stringify(await historyOf(app, stream)) };
}

async function logOfTrunkReadAs(judgeTrunk: () => GateOutcome) {
  const checks = new FakeChecks();
  const app = testApplication({ project: projectWithChecks, checks });
  checks.onChecks = (commit) => (commit === app.world.trunk ? judgeTrunk() : { kind: "passed" });
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  return (await historyOf(app, stream)).map(({ body }) => body);
}

describe("a key in what was read of the trunk after a change entered it", () => {
  it("is kept as the name of its kind when a check that refused the trunk printed it", async () => {
    const detail = `Unauthorized: ${keyOfGitHub}`;
    const log = await logOfTrunkReadAs(() => ({ kind: "failed", gate: "verify", detail }));

    const kept = { gate: "verify", detail: "Unauthorized: [a key: GitHub token]" };
    expect(log).toContainEqual({ type: "TrunkAskedAgain", ...kept });
    expect(log).toContainEqual({ type: "TrunkFailed", ...kept });
    expect(JSON.stringify(log)).not.toContain(PART_OF_THE_KEY);
  });

  it("is kept as the name of its kind in why the trunk could not be read, also where that is cut", async () => {
    const before = `${"x".repeat(MAX_SUMMARY_CHARS - 10)} `;
    const said = [
      { why: `the forge refused ${keyOfGitHub}`, kept: "the forge refused [a key: GitHub token]" },
      { why: `${before}${keyOfGitHub}`, kept: `${before}[a key: G` },
    ];
    for (const { why, kept } of said) {
      const log = await logOfTrunkReadAs(() => {
        throw new Error(why);
      });

      expect(log).toContainEqual({ type: "TrunkUnread", why: kept });
      expect(JSON.stringify(log)).not.toContain(PART_OF_THE_KEY);
    }
  });
});

describe("a key in the reason of an effect that failed", () => {
  const opening = "The workspace could not be made ready: install failed. ";

  it("is kept as the name of its kind when a command of the setup printed it before a run", async () => {
    const { status, log } = await streamWhoseSetupPrinted(`read .env\nsent ${keyOfGitHub} to the registry`);

    expect(status).toMatchObject({
      status: "parked",
      reason: "effect_failed",
      detail: `${opening}read .env\nsent [a key: GitHub token] to the registry`,
    });
    expect(log).not.toContain(PART_OF_THE_KEY);
  });

  it("leaves no part of itself where the reason is cut in the middle of it", async () => {
    const before = `${"x".repeat(MAX_SUMMARY_CHARS - opening.length - 10)} `;
    const { status, log } = await streamWhoseSetupPrinted(`${before}${keyOfGitHub}`);

    expect(status).toMatchObject({ status: "parked", detail: `${opening}${before}[a key: G` });
    expect(log).not.toContain(PART_OF_THE_KEY);
  });

  it("is told as the name of its kind when the effect was a notice, which no stream is told of", async () => {
    const clock = handClock();
    const troubles = new RecordedTroubles();
    const app = testApplication({ clock, troubles });
    app.world.onNotice = () => {
      throw new Error(`the receiver refused ${keyOfGitHub}`);
    };
    await plan(app, stream, oneStep);
    await runPastPauses(app, clock);

    expect(JSON.stringify(troubles.told)).toContain("the receiver refused [a key: GitHub token]");
    expect(JSON.stringify(troubles.told)).not.toContain(PART_OF_THE_KEY);
  });
});
