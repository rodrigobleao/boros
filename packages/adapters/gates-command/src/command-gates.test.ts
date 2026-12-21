import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type GateRequest, type GateSpec, GateSpecSchema } from "@boros/application";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, describe, expect, it } from "vitest";
import { CommandGates } from "./command-gates.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-gates-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const evidence = join(folder, "evidence");
const workspace = { stream: StreamIdSchema.parse("stream-1"), path: folder };
const gates = new CommandGates(evidence, { slowestPollMs: 50 });

let rounds = 0;
/** A round of gates under a name of its own, as each effect of a stream has. */
const round = (specs: GateSpec[], id = `round-${++rounds}`): GateRequest => ({
  ref: { stream: workspace.stream, id: EffectIdSchema.parse(id) },
  workspace,
  gates: specs,
  environment: { STORE_DIR: "/caches/store" },
});

const gate = (name: string, script: string, timeoutMs = 20_000): GateSpec =>
  GateSpecSchema.parse({ name, command: ["node", "-e", script], timeoutMs });

/** A script that does nothing and exits with zero. */
const NOTHING = "0";

const countingIn = (file: string) => `require("node:fs").appendFileSync(${JSON.stringify(file)}, "x")`;

describe("gates that are commands", () => {
  it("pass when every command exits with zero", async () => {
    const outcome = await gates.run(round([gate("lint", NOTHING), gate("tests", NOTHING)]));
    expect(outcome).toEqual({ kind: "passed" });
  });

  it("fail at the first command that does not, name it, and skip the rest", async () => {
    const marker = join(folder, "ran-after.txt");
    const outcome = await gates.run(
      round([gate("lint", NOTHING), gate("tests", "process.exit(3)"), gate("later", countingIn(marker))]),
    );
    expect(outcome).toMatchObject({ kind: "failed", gate: "tests" });
    expect(() => readFileSync(marker)).toThrow();
  });

  it("say what the failing command printed last, and how it ended", async () => {
    const noisy = 'console.log("x".repeat(9000)); console.error("expected 2, got 3"); process.exit(1)';
    const outcome = await gates.run(round([gate("tests", noisy)]));
    expect(outcome).toMatchObject({
      kind: "failed",
      detail: expect.stringMatching(/expected 2, got 3\nexit code 1$/),
    });
    expect(outcome.kind === "failed" && outcome.detail.length).toBeLessThanOrEqual(2_000);
  });

  it("run in the workspace", async () => {
    writeFileSync(join(folder, "present.txt"), "here");
    const script = 'require("node:fs").readFileSync("present.txt")';
    expect(await gates.run(round([gate("reads", script)]))).toEqual({ kind: "passed" });
  });

  it("fail a command that runs past its time limit", async () => {
    const outcome = await gates.run(round([gate("slow", "setTimeout(() => {}, 60000)", 1_000)]));
    expect(outcome).toMatchObject({ kind: "failed", gate: "slow", detail: "\nstopped after 1000 ms" });
  });

  it("fail a command that does not exist, and say so", async () => {
    const missing = GateSpecSchema.parse({ name: "tool", command: ["no-such-program-here"] });
    const outcome = await gates.run(round([missing]));
    expect(outcome).toMatchObject({ kind: "failed", detail: expect.stringContaining("could not start") });
  });

  it("keep what each command printed as evidence, one folder per round and per gate", async () => {
    const request = round([gate("unit tests", 'console.log("2 tests failed"); process.exit(1)')]);
    await gates.run(request);
    const log = readFileSync(join(gates.folderOf(request.ref), "1-unit-tests", "output.log"), "utf8");
    expect(log).toContain("2 tests failed");
  });

  it("do not pass the environment of boros on to the command", async () => {
    process.env["BOROS_TEST_SECRET"] = "do-not-leak";
    const script = "process.exit(process.env.BOROS_TEST_SECRET ? 1 : 0)";
    expect(await gates.run(round([gate("env", script)]))).toEqual({ kind: "passed" });
    delete process.env["BOROS_TEST_SECRET"];
  });
});

describe("the variables of a project", () => {
  it("reach every command, on top of the few that boros passes on", async () => {
    const script = 'process.exit(process.env.STORE_DIR === "/caches/store" && process.env.PATH ? 0 : 1)';
    expect(await gates.run(round([gate("env", script)]))).toEqual({ kind: "passed" });
  });
});

describe("a round of gates that is asked for again", () => {
  it("does not run again the gates that already ended, and gives the same answer", async () => {
    const counter = join(folder, "counter.txt");
    const specs = [
      gate("first", countingIn(counter)),
      gate("second", `${countingIn(counter)}; process.exit(1)`),
    ];
    const first = await gates.run(round(specs, "repeated"));
    const second = await gates.run(round(specs, "repeated"));

    expect(second).toEqual(first);
    expect(readFileSync(counter, "utf8")).toBe("xx");
  });

  it("runs under another name as a new round", async () => {
    const counter = join(folder, "rounds.txt");
    await gates.run(round([gate("count", countingIn(counter))]));
    await gates.run(round([gate("count", countingIn(counter))]));
    expect(readFileSync(counter, "utf8")).toBe("xx");
  });
});
