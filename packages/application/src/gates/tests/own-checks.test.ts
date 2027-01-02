import {
  addedLinesOfPatch,
  EffectIdSchema,
  EffectSchema,
  MAX_CHECKED_LINE_CHARS,
  MAX_GATE_DETAIL_CHARS,
} from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { PendingEffect } from "../../ports.ts";
import { ProjectConfigSchema } from "../../project/project.ts";
import { FakeChecks } from "../../testing/checks.ts";
import { TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { stream } from "../../testing/requests.ts";
import { timesOfFakeGates } from "../../testing/times-of-gates.ts";
import { carryOutChecks, carryOutGates } from "../carry-out-gates.ts";

const gatesOf: PendingEffect = {
  id: EffectIdSchema.parse("gates-of-the-step"),
  stream,
  origin: { organization: TEST_PROJECT.organization, project: TEST_PROJECT.id },
  effect: EffectSchema.parse({ kind: "RunGates", ask: 4, purpose: "step" }),
};

const OF_A_STEP = { purpose: "step", ask: 5 } as const;

const checksOf: PendingEffect = {
  ...gatesOf,
  id: EffectIdSchema.parse("checks-of-the-step"),
  effect: EffectSchema.parse({ kind: "AwaitChecks", ask: 5, purpose: "step" }),
};

const keyedProject = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  container: { image: "shop-checks:3" },
  remote: { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] },
  checks: { repository: "acme/shop", everyStep: true },
});

const keyOfGitHub = ["gh", "p_", "Q7w".repeat(12)].join("");

async function gatesOfWorkHolding(path: string, content: string) {
  const checks = new FakeChecks();
  const app = testApplication({ project: keyedProject, checks });
  const workspace = await app.workspaces.prepare(keyedProject, stream);
  app.world.memory.write(workspace.path, path, content);
  const answer = await carryOutGates(app, keyedProject, gatesOf, OF_A_STEP);
  return { app, checks, answer };
}

describe("the gates of a step whose candidate adds a key", () => {
  it("refuse it at once and for certain as keys, naming the file, the line and the kind, and never the key", async () => {
    const content = `export const name = "shop";\nexport const token = "${keyOfGitHub}";\n`;
    const { app, checks, answer } = await gatesOfWorkHolding("src/settings.ts", content);

    expect(answer).toEqual({
      type: "ReportGates",
      outcome: {
        kind: "failed",
        gate: "keys",
        certain: true,
        detail: [
          "These lines that the change adds hold what looks like a key, or are too long to be checked for one:",
          "src/settings.ts, line 2: GitHub token",
          "Take each key out of the work: a key never goes into a repository. Read it from the environment when the program runs, and say in your report that a key was in your work, so that whoever owns it can replace it. A value that is made up and only looks like a key says so: it holds a word such as example, fake or placeholder.",
        ].join("\n"),
      },
    });
    const detail =
      answer.type === "ReportGates" && answer.outcome.kind === "failed" ? answer.outcome.detail : "";
    expect(detail).not.toContain(keyOfGitHub);
    expect(detail).not.toContain("Q7wQ7w");
    expect(detail).not.toContain("export const token");
    expect(app.world.rounds).toEqual([]);
    expect(app.world.candidates.exported).toEqual([]);
    expect(app.world.candidates.offered).toEqual([]);
    expect(app.world.memory.offered(stream)).toBeUndefined();
    expect(checks.judged).toEqual([]);
  });

  it("names the file that holds it also when the name of the file is a key", async () => {
    const path = `keys/${keyOfGitHub}.txt`;
    const { answer } = await gatesOfWorkHolding(path, `${keyOfGitHub}\n`);
    expect(answer).toMatchObject({
      outcome: { gate: "keys", detail: expect.stringContaining("line 1: GitHub token") },
    });
    expect(answer).not.toMatchObject({ outcome: { detail: expect.stringContaining("[a key: ") } });
  });

  it("refuse it with the first line and the end of what they say when too many lines hold one", async () => {
    const { answer } = await gatesOfWorkHolding("src/keys.ts", `${keyOfGitHub}\n`.repeat(200));
    const detail =
      answer.type === "ReportGates" && answer.outcome.kind === "failed" ? answer.outcome.detail : "";
    expect(detail.length).toBeLessThanOrEqual(MAX_GATE_DETAIL_CHARS);
    expect(detail).toMatch(/^These lines that the change adds hold what looks like a key/);
    expect(detail).toMatch(/such as example, fake or placeholder\.$/);
  });

  it("go on to the gates of the project as before when the value says it is made up, and then to the checks at its remote", async () => {
    const madeUp = ["gh", "p_", "example", "Q".repeat(29)].join("");
    const { app, checks, answer } = await gatesOfWorkHolding(
      "src/settings.ts",
      `export const token = "${madeUp}";\n`,
    );

    expect(answer).toEqual({ type: "ReportLocalGatesPassed", times: timesOfFakeGates("tests") });
    expect(app.world.rounds).toHaveLength(1);
    const there = await carryOutChecks(app, keyedProject, checksOf, OF_A_STEP);
    expect(there).toEqual({
      type: "ReportGates",
      outcome: {
        kind: "passed",
        commit: "0000000000000000000000000000000000000001",
        trunkUnder: "0000000000000000000000000000000000000000",
        gates: ["tests"],
        remote: true,
      },
    });
    expect(app.world.candidates.offered).toHaveLength(1);
    expect(checks.judged).toEqual(app.world.candidates.offered);
  });

  it("refuse a line too long to check for a key, naming it, and run no gate", async () => {
    const long = "x".repeat(MAX_CHECKED_LINE_CHARS + 1);
    const { app, answer } = await gatesOfWorkHolding("data/table.json", `[\n${long}\n]\n`);

    expect(answer).toEqual({
      type: "ReportGates",
      outcome: {
        kind: "failed",
        gate: "keys",
        certain: true,
        detail: [
          "These lines that the change adds hold what looks like a key, or are too long to be checked for one:",
          "data/table.json, line 2: line too long to check",
          "A line that long is not read for keys, so it is not let through: break it into shorter lines, or leave that file out of the work.",
        ].join("\n"),
      },
    });
    expect(app.world.rounds).toEqual([]);
    expect(app.world.candidates.exported).toEqual([]);
  });

  it("refuse it in a file whose name could not be read, saying so in place of the path", async () => {
    const app = testApplication({});
    await app.workspaces.prepare(TEST_PROJECT, stream);
    const patch = `+++ "b/not utf-8 \\377.txt"\t\n@@ -0,0 +1 @@\n+${keyOfGitHub}\n`;
    app.world.added = async () => addedLinesOfPatch(patch);
    const told = "\na file whose name git could not write, line 1: GitHub token\n";

    expect(await carryOutGates(app, TEST_PROJECT, gatesOf, OF_A_STEP)).toMatchObject({
      outcome: { kind: "failed", gate: "keys", detail: expect.stringContaining(told) },
    });
  });

  it("refuse it for any project, also one that names no remote and no container", async () => {
    const app = testApplication({});
    const workspace = await app.workspaces.prepare(TEST_PROJECT, stream);
    app.world.memory.write(workspace.path, "notes.txt", `the key is ${keyOfGitHub}\n`);

    expect(await carryOutGates(app, TEST_PROJECT, gatesOf, OF_A_STEP)).toMatchObject({
      outcome: { kind: "failed", gate: "keys", certain: true },
    });
    expect(app.world.rounds).toEqual([]);
  });
});
