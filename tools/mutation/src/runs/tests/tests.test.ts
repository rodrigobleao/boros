import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { makeShop, writeIn } from "../../testing/shop.ts";
import { AT_ROOT, endAll, type Limits, runTests } from "../tests.ts";

/** Each of these starts a real test runner. */
vi.setConfig({ testTimeout: 60_000 });

const folder = mkdtempSync(join(tmpdir(), "boros-tests-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));
afterEach(() => {
  vi.unstubAllEnvs();
});

const root = join(folder, "shop");
makeShop(root);
const test = (body: string) => `import { expect, it } from "vitest";\n${body}\n`;
writeIn(
  root,
  "packages/shop/src/wrong.test.ts",
  test('it("says so", () => { expect("the sum").toBe("another sum"); });'),
);
writeIn(
  root,
  "packages/shop/src/unloadable.test.ts",
  test('throw new Error("this file cannot even be loaded");'),
);
writeIn(root, "packages/shop/src/endless.test.ts", test('it("never ends", () => { for (;;) {} });'));
const stubborn =
  'process.on("SIGTERM", () => {}); it("never ends, and does not listen", () => { for (;;) {} });';
writeIn(root, "packages/shop/src/stubborn.test.ts", test(stubborn));
const loud =
  'it("says something both ways, and fails", () => { console.log("on the plain way"); console.error("on the way for errors"); expect(1).toBe(2); });';
writeIn(root, "packages/shop/src/loud.test.ts", test(loud));

const PATIENT: Limits = { kind: "whole run", timeoutMs: 50_000, workers: 1 };
const HURRIED: Limits = { ...PATIENT, timeoutMs: 3_000 };

describe("a run of test files", () => {
  it("passed when every test passed, and says how long it took", async () => {
    const run = await runTests(root, ["packages/shop/src/edge.test.ts"], PATIENT);
    expect(run.ending).toBe("passed");
    expect(run.ms).toBeGreaterThan(0);
  });

  it("failed when the runner counted a test that failed, and keeps the end of what it printed", async () => {
    const run = await runTests(root, ["packages/shop/src/wrong.test.ts"], PATIENT);
    expect(run.ending).toBe("failed");
    expect(run.output).toContain("another sum");
  });

  it("keeps what the run printed, on the plain way and on the way for errors", async () => {
    const run = await runTests(root, ["packages/shop/src/loud.test.ts"], PATIENT);
    expect(run.ending).toBe("failed");
    expect(run.output).toContain("on the plain way");
    expect(run.output).toContain("on the way for errors");
  });

  it("is given the environment that the tool has", async () => {
    vi.stubEnv("GREETING_OF_THE_SHOP", "good morning");
    const greeted =
      'it("is greeted", () => { expect(process.env.GREETING_OF_THE_SHOP).toBe("good morning"); });';
    writeIn(root, "packages/shop/src/greeted.test.ts", test(greeted));
    expect((await runTests(root, ["packages/shop/src/greeted.test.ts"], PATIENT)).ending).toBe("passed");
  });

  it("keeps only the end of what a run printed, when that is long", async () => {
    const long = `it("prints a lot, and fails", () => { console.log("${"line of output ".repeat(40)}\\n".repeat(60)); expect("the end").toBe("near"); });`;
    writeIn(root, "packages/shop/src/long.test.ts", test(long));
    const run = await runTests(root, ["packages/shop/src/long.test.ts"], PATIENT);
    expect(run.output).toHaveLength(4_000);
    expect(run.output).toContain("near");
  });

  it("counts as under way only the runs that have not ended", async () => {
    expect(endAll()).toBe(0);
    // A run is counted from the moment it is started, so nothing is waited for before it is counted.
    const going = runTests(root, ["packages/shop/src/endless.test.ts"], { ...PATIENT, timeoutMs: 40_000 });
    expect(endAll()).toBe(1);
    expect((await going).ending).toBe("broke");
    expect(endAll()).toBe(0);
  });

  it("failed when one of several files failed, and when a file could not even be loaded", async () => {
    const files = ["packages/shop/src/edge.test.ts", "packages/shop/src/wrong.test.ts"];
    expect((await runTests(root, files, { ...PATIENT, workers: 2 })).ending).toBe("failed");
    expect((await runTests(root, ["packages/shop/src/unloadable.test.ts"], PATIENT)).ending).toBe("failed");
  });

  // No clock is read in the two tests below. Their test files never end by themselves, so a run
  // of one of them ends only when it is ended: one that was left going would outlive the time
  // limit of the test, and one that was ended for another reason would not say that it timed out.
  it("timed out when it was still going at its limit, and is ended whole", async () => {
    const run = await runTests(root, ["packages/shop/src/endless.test.ts"], HURRIED);
    expect(run.ending).toBe("timed out");
  });

  it("is ended at its limit also when it does not listen to being asked to stop", async () => {
    const run = await runTests(root, ["packages/shop/src/stubborn.test.ts"], HURRIED);
    expect(run.ending).toBe("timed out");
    expect(spawnSync("pgrep", ["-f", join(root, "node_modules", "vitest")]).status).not.toBe(0);
  });

  it("broke, and did not fail, when the runner ended badly and counted no test that failed", async () => {
    const none = await runTests(root, ["packages/shop/src/no-such-file.test.ts"], PATIENT);
    expect(none.ending).toBe("broke");

    const bare = join(folder, "no-runner-here");
    mkdirSync(bare);
    const missing = await runTests(bare, ["any.test.ts"], PATIENT);
    expect(missing.ending).toBe("broke");
    expect(missing.output).toContain("vitest");
  });

  it("broke when the program that runs the runner is not there, and says what the system said", async () => {
    const run = await runTests(
      root,
      ["packages/shop/src/edge.test.ts"],
      PATIENT,
      AT_ROOT,
      join(folder, "no-such-node"),
    );
    expect(run.ending).toBe("broke");
    expect(run.output).toContain("ENOENT");
    expect(run.output).toContain("no-such-node");
  });

  it("does not take the count of the run before for its own", async () => {
    expect((await runTests(root, ["packages/shop/src/wrong.test.ts"], PATIENT)).ending).toBe("failed");
    expect((await runTests(root, ["packages/shop/src/no-such-file.test.ts"], PATIENT)).ending).toBe("broke");
  });
});
