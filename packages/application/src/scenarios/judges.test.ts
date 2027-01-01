import { PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "../project/project.ts";
import { runUntilIdle } from "../service/run.ts";
import { TEST_POLICY, TEST_PROJECT, testApplication } from "../testing/fakes.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "../testing/requests.ts";

const reviewer = { runtime: "other-family", model: "reader" };
const withReviewer = PolicySchema.parse({
  ...TEST_POLICY,
  routes: { ...TEST_POLICY.routes, review: reviewer },
});
const finding = {
  path: "src/price.test.ts",
  line: 30,
  problem: "The test of the discount was deleted.",
  evidence: "git diff main...HEAD shows the case `applies the discount before rounding` removed.",
};

/** Delivers a stream whose change is the one given, and answers what its reviewers were told. */
async function delivered(
  change: { paths: string[]; lines: number; tookFrom?: string[] },
  policy = withReviewer,
) {
  const app = testApplication({ policy });
  app.world.onChange = () => change;
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  const told = app.world.requests
    .filter((request) => request.purpose === "review")
    .map((request) => request.instructions);
  return { app, told };
}

describe("a change that touches what judges it", () => {
  it("is read by a reviewer who is told which tests it took lines from, though it is ordinary code", async () => {
    const paths = ["src/price.ts", "src/price.test.ts"];
    const { app, told } = await delivered({ paths, lines: 40, tookFrom: ["src/price.test.ts"] });

    expect(told).toHaveLength(1);
    expect(told[0]).toContain("This change touches what judges it.");
    expect(told[0]).toContain("It takes lines away from tests:\n- src/price.test.ts");
    expect(told[0]).toContain("A change may not pass by weakening what judges it.");
    expect(told[0]).not.toContain("It changes what decides how a change is checked");
    const assessed = (await historyOf(app, stream)).find((event) => event.body.type === "ChangeAssessed");
    expect(assessed?.body).toMatchObject({
      tier: "T2",
      because: "src/price.test.ts is a test, and the change takes lines away from it.",
      judges: { checks: [], tests: ["src/price.test.ts"] },
    });
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("has every one of 46 tests that it took lines from named to its reviewer, and no word of more", async () => {
    const weakened = Array.from({ length: 46 }, (_, index) => `src/part-${index}.test.ts`);
    const { app, told } = await delivered({ paths: weakened, lines: 92, tookFrom: weakened });

    const [request] = app.world.requests.filter(({ purpose }) => purpose === "review");
    expect(told).toHaveLength(1);
    expect(request?.brief.opening).toContain(
      `It takes lines away from tests:\n${weakened.map((path) => `- ${path}\n`).join("")}A change may not pass by weakening what judges it.`,
    );
    expect(request?.brief.opening).not.toContain("there may be more files");
  });

  it("goes to the trunk unread when it only adds to the tests", async () => {
    const { app, told } = await delivered({
      paths: ["src/price.ts", "src/price.test.ts"],
      lines: 40,
      tookFrom: [],
    });
    expect(told).toEqual([]);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("is read when it changes the guide for agents or the configuration of a check", async () => {
    const { told } = await delivered({ paths: ["AGENTS.md", "biome.json"], lines: 6 });
    expect(told[0]).toContain(
      "It changes what decides how a change is checked, or what tells an agent how to work:\n- AGENTS.md\n- biome.json",
    );
    expect(told[0]).not.toContain("It takes lines away from tests:");
  });

  it("is still pointed at when it comes back after the reviewer sent it away", async () => {
    const app = testApplication({ policy: withReviewer });
    app.world.onChange = () => ({ paths: ["src/price.test.ts"], lines: 9, tookFrom: ["src/price.test.ts"] });
    let readings = 0;
    app.world.onReview = () =>
      ++readings === 1 ? { verdict: "reject", findings: [finding] } : { verdict: "approve", findings: [] };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const told = app.world.requests.filter((request) => request.purpose === "review");
    expect(told).toHaveLength(2);
    expect(told[1]?.instructions).toContain("The earlier review found these problems:");
    expect(told[1]?.instructions).toContain("It takes lines away from tests:\n- src/price.test.ts");
  });

  it("ends parked, read, when the owner holds such changes to the highest tier", async () => {
    const strict = PolicySchema.parse({ ...withReviewer, risk: { judges: { tier: "T3" } } });
    const { app, told } = await delivered({ paths: ["vitest.config.ts"], lines: 2 }, strict);
    expect(told).toHaveLength(1);
    expect(await statusOf(app, stream)).toMatchObject({
      status: "parked",
      reason: "needs_authorization",
      detail:
        "The change is T3, above the T2 that this request lets into the trunk by itself. vitest.config.ts decides how a change is judged. Ask again with `autonomy` T3 to let it in, or let this one in with `boros authorize`.",
    });
  });
});

describe("a change to a file that a command of the project runs", () => {
  const project = ProjectConfigSchema.parse({
    ...TEST_PROJECT,
    setup: [{ name: "install", command: ["./scripts/install.sh"] }],
    gates: [{ name: "check", command: ["node", "scripts/check.mjs", "--strict"] }],
  });

  it("is read as a change to a check of the project, whatever the file is called", async () => {
    const app = testApplication({ policy: withReviewer, project });
    app.world.onChange = () => ({ paths: ["scripts/check.mjs", "scripts/install.sh", "src/a.ts"], lines: 6 });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const [told] = app.world.requests.filter((request) => request.purpose === "review");
    expect(told?.instructions).toContain("- scripts/check.mjs\n- scripts/install.sh");
    const assessed = (await historyOf(app, stream)).find((event) => event.body.type === "ChangeAssessed");
    expect(assessed?.body).toMatchObject({
      tier: "T2",
      because: "scripts/check.mjs decides how a change is judged.",
    });
  });

  it("is read as one too when the file is in no folder and is the first word after the program", async () => {
    const gates = [{ name: "check", command: ["node", "check.mjs"] }];
    const app = testApplication({
      policy: withReviewer,
      project: ProjectConfigSchema.parse({ ...TEST_PROJECT, gates }),
    });
    app.world.onChange = () => ({ paths: ["check.mjs", "src/a.ts"], lines: 6 });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    const assessed = (await historyOf(app, stream)).find((event) => event.body.type === "ChangeAssessed");
    expect(assessed?.body).toMatchObject({
      tier: "T2",
      because: "check.mjs decides how a change is judged.",
    });
  });

  it("is ordinary code when no command runs the file", async () => {
    const app = testApplication({ policy: withReviewer, project });
    app.world.onChange = () => ({ paths: ["scripts/other.mjs", "node"], lines: 6 });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect(app.world.requests.filter((request) => request.purpose === "review")).toEqual([]);
  });
});

describe("a change that touches none of its judges", () => {
  it("is read, when its tier asks for it, by a reviewer who is told nothing of the kind", async () => {
    const { told } = await delivered({ paths: ["db/migrations/0002.sql"], lines: 12, tookFrom: [] });
    expect(told).toHaveLength(1);
    expect(told[0]).not.toContain("judges it");
  });
});

describe("a change whose files do not all fit in a report", () => {
  it("is held like the riskiest, and what it took from is cut to the files that are named", async () => {
    const endless = `${"deep/".repeat(100)}price.test.ts`;
    const { app } = await delivered({
      paths: ["src/a.test.ts", endless],
      lines: 4,
      tookFrom: ["src/a.test.ts", endless],
    });
    const assessed = (await historyOf(app, stream)).find((event) => event.body.type === "ChangeAssessed");
    expect(assessed?.body).toMatchObject({ tier: "T3", files: 2 });
    expect(assessed?.body).not.toHaveProperty("judges");
  });
});

describe("a change with a file whose lines could not be counted", () => {
  it("is taken for a large one, and read by a reviewer though it is ordinary code of few lines", async () => {
    const app = testApplication({ policy: withReviewer });
    app.world.onChange = () => ({ paths: ["src/price.ts"], lines: 4, filesWithUncountedLines: 1 });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const assessed = (await historyOf(app, stream)).find((event) => event.body.type === "ChangeAssessed");
    expect(assessed?.body).toMatchObject({
      tier: "T2",
      because: "The lines of 1 of its files could not be counted, so the change is taken for a large one.",
      files: 1,
      lines: 4,
    });
    expect(app.world.requests.filter((request) => request.purpose === "review")).toHaveLength(1);
  });
});
