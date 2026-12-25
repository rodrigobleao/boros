import {
  EffectIdSchema,
  EffectSchema,
  type GateOutcome,
  MAX_CHECKED_LINE_CHARS,
  MAX_GATE_DETAIL_CHARS,
} from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { carryOutChecks, carryOutGates } from "./carry-out-gates.ts";
import type { PendingEffect } from "./ports.ts";
import { ProjectConfigSchema } from "./project.ts";
import { runUntilIdle } from "./run.ts";
import { FakeChecks } from "./testing/checks.ts";
import { NO_REPLAN_POLICY, TEST_PROJECT, testApplication } from "./testing/fakes.ts";
import { historyOf, oneStep, plan, stream } from "./testing/requests.ts";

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

const checkedProject = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  remote: { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] },
  checks: { repository: "acme/shop" },
});

const keyOfGitHub = ["gh", "p_", "Q7w".repeat(12)].join("");
const keyIdOfAws = ["AK", "IA", "QMZ2RK7WVBNH", "QMZ2"].join("");
const MARK_OF_GITHUB_KEY = "[a key: GitHub token]";
const MARK_OF_AWS_KEY_ID = "[a key: AWS access key id]";
const CUT_MARK_TEXT = "[the start of the output is not shown]\n";

type Refusing = (output: string) => GateOutcome;

const byGate: Refusing = (output) => ({ kind: "failed", gate: "tests", detail: output });
const byCheckAtRemote: Refusing = (output) => ({ kind: "failed", gate: "verify", detail: output });

async function reportedByGate(output: string): Promise<string> {
  const app = testApplication({});
  app.world.onGates = () => byGate(output);
  await app.workspaces.prepare(TEST_PROJECT, stream);
  const answer = await carryOutGates(app, TEST_PROJECT, gatesOf);
  if (answer.type !== "ReportGates" || answer.outcome.kind !== "failed") throw new Error("No gate refused.");
  return answer.outcome.detail;
}

async function reportedByCheckAtRemote(output: string): Promise<string> {
  const checks = new FakeChecks();
  const app = testApplication({ project: checkedProject, checks });
  await app.workspaces.prepare(checkedProject, stream);
  expect(await carryOutGates(app, checkedProject, gatesOf)).toEqual({ type: "ReportLocalGatesPassed" });
  checks.onChecks = () => byCheckAtRemote(output);
  const answer = await carryOutChecks(app, checkedProject, checksOf);
  if (answer.type !== "ReportGates" || answer.outcome.kind !== "failed") throw new Error("No check refused.");
  return answer.outcome.detail;
}

const reporters = [
  ["a gate of the machine", reportedByGate],
  ["a check at the remote", reportedByCheckAtRemote],
] as const;

describe.each(reporters)("what %s printed, when it holds a key", (_, reportedOf) => {
  it("is reported with the name of the kind in place of a key, when it is short", async () => {
    const output = `FAIL src/settings.test.ts\nexpected ${keyOfGitHub} to be read from the environment`;

    expect(await reportedOf(output)).toBe(
      `FAIL src/settings.test.ts\nexpected ${MARK_OF_GITHUB_KEY} to be read from the environment`,
    );
  });

  it("is cut when the name of the kind makes it longer than a report holds", async () => {
    const output = `${"x".repeat(MAX_GATE_DETAIL_CHARS - keyIdOfAws.length - 1)} ${keyIdOfAws}`;
    expect(output).toHaveLength(MAX_GATE_DETAIL_CHARS);

    const reported = await reportedOf(output);
    expect(reported).toHaveLength(MAX_GATE_DETAIL_CHARS);
    expect(reported.startsWith(CUT_MARK_TEXT)).toBe(true);
    expect(reported.endsWith(` ${MARK_OF_AWS_KEY_ID}`)).toBe(true);
    expect(reported).not.toContain(keyIdOfAws);
  });

  it("keeps the name of the kind in its end, and not the key, when it is cut", async () => {
    const output = `${"x".repeat(MAX_GATE_DETAIL_CHARS)}\nexpected ${keyOfGitHub} to be empty`;

    const reported = await reportedOf(output);
    expect(reported).toHaveLength(MAX_GATE_DETAIL_CHARS);
    expect(reported.endsWith(`\nexpected ${MARK_OF_GITHUB_KEY} to be empty`)).toBe(true);
    expect(reported).not.toContain(keyOfGitHub);
  });

  it("holds no piece of a key that the cut falls inside", async () => {
    const keptAfterKeyChars = MAX_GATE_DETAIL_CHARS - CUT_MARK_TEXT.length - 20;
    const end = `\n${"y".repeat(keptAfterKeyChars - 1)}`;
    const output = `${"x".repeat(400)}\n${keyOfGitHub}${end}`;

    expect(await reportedOf(output)).toBe(`${CUT_MARK_TEXT}${MARK_OF_GITHUB_KEY.slice(1)}${end}`);
  });

  it("is reported as it was printed when it holds no key", async () => {
    expect(await reportedOf("expected 2, got 3")).toBe("expected 2, got 3");
  });

  it("says so in place of a line too long to check for a key, and keeps the lines around it", async () => {
    const output = `FAIL src/table.test.ts\n${"x".repeat(MAX_CHECKED_LINE_CHARS + 1)}\nexpected 2, got 3`;

    expect(await reportedOf(output)).toBe(
      "FAIL src/table.test.ts\n[line too long to check]\nexpected 2, got 3",
    );
  });
});

describe("the refusal that the log keeps of what a gate printed", () => {
  it("holds the name of the kind in place of a key", async () => {
    const app = testApplication({ policy: NO_REPLAN_POLICY });
    app.world.onGates = () => byGate(`token ${keyOfGitHub} was printed`);
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const kept = JSON.stringify(await historyOf(app, stream));
    expect(kept).toContain(`token ${MARK_OF_GITHUB_KEY} was printed`);
    expect(kept).not.toContain(keyOfGitHub);
  });

  it("holds the name of the kind in place of a key that a check at the remote printed", async () => {
    const checks = new FakeChecks();
    checks.onChecks = () => byCheckAtRemote(`token ${keyOfGitHub} was printed`);
    const app = testApplication({ policy: NO_REPLAN_POLICY, project: checkedProject, checks });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const kept = JSON.stringify(await historyOf(app, stream));
    expect(kept).toContain(`token ${MARK_OF_GITHUB_KEY} was printed`);
    expect(kept).not.toContain(keyOfGitHub);
  });
});
