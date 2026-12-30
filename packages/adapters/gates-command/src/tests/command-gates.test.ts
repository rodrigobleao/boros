import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  ContainerSchema,
  type GateRequest,
  type GateSpec,
  GateSpecSchema,
  RoundCutShort,
} from "@boros/application";
import { type ExecSpec, type ExecWrapper, markStopped } from "@boros/jobs";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, describe, expect, it } from "vitest";
import { CommandGates } from "../command-gates.ts";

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
  repository: "/repositories/shop.git",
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
    const outcome = await gates.runRound(round([gate("lint", NOTHING), gate("tests", NOTHING)]));
    expect(outcome).toMatchObject({ kind: "passed" });
  });

  it("fail at the first command that does not, name it, and skip the rest", async () => {
    const marker = join(folder, "ran-after.txt");
    const outcome = await gates.runRound(
      round([gate("lint", NOTHING), gate("tests", "process.exit(3)"), gate("later", countingIn(marker))]),
    );
    expect(outcome).toMatchObject({ kind: "failed", gate: "tests" });
    expect(() => readFileSync(marker)).toThrow();
  });

  it("say what the failing command printed last, and how it ended", async () => {
    const noisy = 'console.log("x".repeat(9000)); console.error("expected 2, got 3"); process.exit(1)';
    const outcome = await gates.runRound(round([gate("tests", noisy)]));
    expect(outcome).toMatchObject({
      kind: "failed",
      detail: expect.stringMatching(/expected 2, got 3\nexit code 1$/),
    });
    expect(outcome.kind === "failed" && outcome.detail.length).toBeLessThanOrEqual(2_000);
  });

  it("run in the workspace", async () => {
    writeFileSync(join(folder, "present.txt"), "here");
    const script = 'require("node:fs").readFileSync("present.txt")';
    expect(await gates.runRound(round([gate("reads", script)]))).toMatchObject({ kind: "passed" });
  });

  it("fail one that has no command, at its place in the round", async () => {
    const empty = { ...gate("tests", NOTHING), command: [] };
    expect(await gates.runRound(round([gate("lint", NOTHING), empty]))).toMatchObject({
      kind: "failed",
      gate: "tests",
      detail: "The gate has no command.",
      indexInRound: 1,
    });
  });

  it("keep what each command printed as evidence, one folder per round and per gate", async () => {
    const request = round([gate("unit tests", 'console.log("2 tests failed"); process.exit(1)')]);
    await gates.runRound(request);
    const log = readFileSync(join(gates.folderOf(request.ref), "1-unit-tests", "output.log"), "utf8");
    expect(log).toContain("2 tests failed");
  });

  it("tell every command where the change of the stream is, whatever a variable of the project says", async () => {
    const patch = join(folder, "stream-1.patch");
    const told = `process.exit(process.env.BOROS_PATCH === ${JSON.stringify(patch)} ? 0 : 1)`;
    const request = { ...round([gate("lint", told), gate("tests", told)]), patch };
    expect(await gates.runRound(request)).toMatchObject({ kind: "passed" });

    const renamed = { ...request, ref: round([]).ref, environment: { BOROS_PATCH: "/somewhere/else" } };
    expect(await gates.runRound(renamed)).toMatchObject({ kind: "passed" });
  });

  it("hand what holds their commands the round, which names its change", async () => {
    const patch = join(folder, "held.patch");
    const told: (string | undefined)[] = [];
    const wrap = (request: GateRequest) => {
      told.push(request.patch);
      return (spec: ExecSpec) => spec;
    };
    const held = new CommandGates(evidence, { slowestPollMs: 50, wrap });
    const request = { ...round([gate("lint", NOTHING), gate("tests", NOTHING)]), patch };
    expect(await held.runRound(request)).toMatchObject({ kind: "passed" });
    expect(told).toEqual([patch]);
  });

  it("say nothing of a change to the commands of a round that has none", async () => {
    const untold = 'process.exit("BOROS_PATCH" in process.env ? 1 : 0)';
    expect(await gates.runRound(round([gate("install", untold)]))).toMatchObject({ kind: "passed" });
  });

  it("do not pass the environment of boros on to the command", async () => {
    process.env["BOROS_TEST_SECRET"] = "do-not-leak";
    const script = "process.exit(process.env.BOROS_TEST_SECRET ? 1 : 0)";
    expect(await gates.runRound(round([gate("env", script)]))).toMatchObject({ kind: "passed" });
    delete process.env["BOROS_TEST_SECRET"];
  });
});

describe("the variables of a project", () => {
  it("reach every command, on top of the few that boros passes on", async () => {
    const script = 'process.exit(process.env.STORE_DIR === "/caches/store" && process.env.PATH ? 0 : 1)';
    expect(await gates.runRound(round([gate("env", script)]))).toMatchObject({ kind: "passed" });
  });
});

describe("a round of gates that is asked for again", () => {
  it("does not run again the gates that already ended, and gives the same answer", async () => {
    const counter = join(folder, "counter.txt");
    const specs = [
      gate("first", countingIn(counter)),
      gate("second", `${countingIn(counter)}; process.exit(1)`),
    ];
    const first = await gates.runRound(round(specs, "repeated"));
    const second = await gates.runRound(round(specs, "repeated"));

    expect(second).toEqual(first);
    expect(readFileSync(counter, "utf8")).toBe("xx");
  });

  it("runs under another name as a new round", async () => {
    const counter = join(folder, "rounds.txt");
    await gates.runRound(round([gate("count", countingIn(counter))]));
    await gates.runRound(round([gate("count", countingIn(counter))]));
    expect(readFileSync(counter, "utf8")).toBe("xx");
  });
});

describe("a round of gates that is told to stop", () => {
  /** A gate that says it started, by a file, and then waits for a minute. */
  const waitingAfter = (file: string) =>
    `require("node:fs").writeFileSync(${JSON.stringify(file)}, ""); setTimeout(() => {}, 60000)`;

  async function written(file: string): Promise<void> {
    for (let tries = 0; tries < 400 && !existsSync(file); tries++) await sleep(25);
    if (!existsSync(file)) throw new Error("The gate never started.");
  }

  it("is found under way, has its gate ended, and starts none of the gates that were to follow", async () => {
    const started = join(folder, "stop-started.txt");
    const later = join(folder, "stop-later.txt");
    const asked = round([gate("slow", waitingAfter(started)), gate("later", countingIn(later))]);
    const failed = expect(gates.runRound(asked)).rejects.toThrow(
      `The gate slow ended without saying how. Its folder is ${join(gates.folderOf(asked.ref), "1-slow")}.`,
    );
    await written(started);
    expect(await gates.underWay()).toContainEqual(asked.ref);

    await gates.stop(asked.ref);

    await failed;
    expect(await gates.underWay()).not.toContainEqual(asked.ref);
    expect(existsSync(later)).toBe(false);
  });

  it("never runs when it is asked for after the order to stop, nor again when asked a second time", async () => {
    const marker = join(folder, "stop-never.txt");
    const asked = round([gate("tests", countingIn(marker))]);
    await gates.stop(asked.ref);

    await expect(gates.runRound(asked)).rejects.toBeInstanceOf(RoundCutShort);
    await expect(gates.runRound(asked)).rejects.toThrow("was stopped");
    expect(existsSync(marker)).toBe(false);
  });

  it("is cut short when the order comes between two of its gates, and starts none after it", async () => {
    const later = join(folder, "stop-between.txt");
    const asked = round([gate("first", NOTHING), gate("later", countingIn(later))]);
    const stopBeforeLater: ExecWrapper = (spec, dir) => {
      if (basename(dir) === "2-later") markStopped(dirname(dir));
      return spec;
    };
    const held = new CommandGates(evidence, { slowestPollMs: 50, wrap: () => stopBeforeLater });

    const cut = held.runRound(asked);
    await expect(cut).rejects.toBeInstanceOf(RoundCutShort);
    await expect(cut).rejects.toThrow(
      `The round was stopped before the gate later started. Its folder is ${join(held.folderOf(asked.ref), "2-later")}.`,
    );
    expect(existsSync(later)).toBe(false);
  });

  it("is not what a round says when a gate of it cannot be started for another reason", async () => {
    const refusing: ExecWrapper = () => {
      throw new Error("The sandbox cannot be set up here.");
    };
    const held = new CommandGates(evidence, { slowestPollMs: 50, wrap: () => refusing });

    const failed = held.runRound(round([gate("tests", NOTHING)]));
    await expect(failed).rejects.toThrow("The sandbox cannot be set up here.");
    await expect(failed).rejects.not.toBeInstanceOf(RoundCutShort);
  });

  it("leaves the other rounds as they were", async () => {
    await gates.stop(round([gate("tests", NOTHING)]).ref);
    expect(await gates.runRound(round([gate("tests", NOTHING)]))).toMatchObject({ kind: "passed" });
  });
});

describe("a round of gates that asks for a container", () => {
  const inContainer = {
    container: ContainerSchema.parse({ image: "tools:1" }),
    tree: join(folder, "tree"),
  };
  /** A stand-in for a container: it runs the command as it is, and leaves a note that it was asked. */
  const noted: string[] = [];
  const runner = {
    check: async (request: GateRequest) => {
      noted.push(`check ${request.inContainer?.container.image}`);
      if (request.inContainer?.container.image === "missing:1")
        throw new Error("The image missing:1 is not here.");
    },
    wrap: (request: GateRequest) => (spec: ExecSpec) => {
      noted.push(`wrap ${request.inContainer?.tree}`);
      return { ...spec, env: { ...spec.env, HELD_IN: "a container" } };
    },
  };
  const held = new CommandGates(evidence, { slowestPollMs: 50, wrap: () => never(), inContainer: runner });
  function never(): never {
    throw new Error("The round was held by what holds the rounds that ask for no container.");
  }

  it("has each of its commands held by the container, after the container was checked once", async () => {
    noted.length = 0;
    const asksWhere = 'process.exit(process.env.HELD_IN === "a container" ? 0 : 1)';
    const outcome = await held.runRound({
      ...round([gate("one", asksWhere), gate("two", asksWhere)]),
      inContainer,
    });
    expect(outcome).toMatchObject({ kind: "passed" });
    expect(noted).toEqual(["check tools:1", `wrap ${inContainer.tree}`, `wrap ${inContainer.tree}`]);
  });

  it("does not start when the container cannot be run, and says why as its own failure", async () => {
    const marker = join(folder, "container-missing.txt");
    const missing = { ...inContainer, container: ContainerSchema.parse({ image: "missing:1" }) };
    const asked = { ...round([gate("tests", countingIn(marker))]), inContainer: missing };
    await expect(held.runRound(asked)).rejects.toThrow("The image missing:1 is not here.");
    expect(existsSync(marker)).toBe(false);
  });

  it("is never run with less than it asked for: without a way to run a container it does not run", async () => {
    const marker = join(folder, "container-none.txt");
    const asked = { ...round([gate("tests", countingIn(marker))]), inContainer };
    await expect(gates.runRound(asked)).rejects.toThrow("was given no way to run one");
    expect(existsSync(marker)).toBe(false);
  });

  it("leaves a round that asks for none held as before", async () => {
    const plain = new CommandGates(evidence, { slowestPollMs: 50, inContainer: runner });
    noted.length = 0;
    expect(await plain.runRound(round([gate("tests", NOTHING)]))).toMatchObject({ kind: "passed" });
    expect(noted).toEqual([]);
  });
});
