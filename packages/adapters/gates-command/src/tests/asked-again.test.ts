import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { ContainerSchema, type GateRequest, type GateSpec, GateSpecSchema } from "@boros/application";
import { type ExecSpec, startOf, stopMarkOf } from "@boros/jobs";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, describe, expect, it } from "vitest";
import { CommandGates } from "../command-gates.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-gates-again-"));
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

describe("a round of gates that is asked for again by a boros started after", () => {
  /** A gate that writes the id of its process in a file, by which it says it started, and then waits for a minute. */
  const waitingAfter = (file: string) =>
    `require("node:fs").writeFileSync(${JSON.stringify(file)}, String(process.pid)); setTimeout(() => {}, 60000)`;

  /** The process of a gate that said it started. */
  async function startedIn(file: string): Promise<number> {
    for (let tries = 0; tries < 400; tries++) {
      const pid = existsSync(file) ? Number(readFileSync(file, "utf8")) : 0;
      if (pid > 0) return pid;
      await sleep(25);
    }
    throw new Error("The gate never started.");
  }

  async function gone(pid: number): Promise<boolean> {
    for (let tries = 0; tries < 100 && (await startOf(pid)) !== undefined; tries++) await sleep(50);
    return (await startOf(pid)) === undefined;
  }

  /** A boros that was started again: it knows the rounds only by what the earlier one left in the folder. */
  const startedAgain = () => new CommandGates(evidence, { slowestPollMs: 50 });

  it("ends the gate that the new list of gates no longer has, and runs the new ones", async () => {
    const started = join(folder, "again-started.txt");
    const earlier = round([gate("slow", waitingAfter(started))]);
    // The boros that started it is dead: nobody awaits its answer.
    const dead = gates.runRound(earlier).catch(() => undefined);
    const slow = await startedIn(started);
    const next = startedAgain();

    const outcome = await next.runRound({ ...earlier, gates: [gate("quick", NOTHING)] });

    expect(outcome).toMatchObject({ kind: "passed" });
    expect(await next.underWay()).not.toContainEqual(earlier.ref);
    expect(await gone(slow)).toBe(true);
    await dead;
  });

  it("starts anew a gate that it ended, when the list of gates goes back to it", async () => {
    const started = join(folder, "back-started.txt");
    // It waits the first time it runs, and passes at once the second time.
    const script = `if (require("node:fs").existsSync(${JSON.stringify(started)})) process.exit(0); ${waitingAfter(started)}`;
    const earlier = round([gate("slow", script)]);
    const dead = gates.runRound(earlier).catch(() => undefined);
    await startedIn(started);
    await startedAgain().runRound({ ...earlier, gates: [gate("quick", NOTHING)] });
    await dead;

    expect(await startedAgain().runRound(earlier)).toMatchObject({ kind: "passed" });
  });

  it("leaves as evidence, unmarked, a gate that ended and is no longer in the list", async () => {
    const counter = join(folder, "evidence-counter.txt");
    const asked = round([gate("old", countingIn(counter))]);
    await gates.runRound(asked);
    const next = startedAgain();
    await next.runRound({ ...asked, gates: [gate("new", NOTHING)] });

    expect(existsSync(stopMarkOf(join(next.folderOf(asked.ref), "1-old")))).toBe(false);
    expect(await next.runRound(asked)).toMatchObject({ kind: "passed" });
    expect(readFileSync(counter, "utf8")).toBe("x");
  });

  it("waits for the gate that the same list still has, and does not run it twice", async () => {
    const counter = join(folder, "again-counter.txt");
    const script = `${countingIn(counter)}; setTimeout(() => {}, 600)`;
    const asked = round([gate("slow", script)]);
    const first = gates.runRound(asked);
    for (let tries = 0; tries < 400 && !existsSync(counter); tries++) await sleep(25);

    expect(await startedAgain().runRound(asked)).toMatchObject({ kind: "passed" });
    expect(await first).toMatchObject({ kind: "passed" });
    expect(readFileSync(counter, "utf8")).toBe("x");
  });

  it("ends a gate that is now asked another command under the same name, and runs that command", async () => {
    const started = join(folder, "command-started.txt");
    const counter = join(folder, "command-counter.txt");
    const earlier = round([gate("tests", waitingAfter(started))]);
    const dead = gates.runRound(earlier).catch(() => undefined);
    const old = await startedIn(started);

    const outcome = await startedAgain().runRound({
      ...earlier,
      gates: [gate("tests", countingIn(counter))],
    });

    expect(outcome).toMatchObject({ kind: "passed" });
    expect(readFileSync(counter, "utf8")).toBe("x");
    expect(await gone(old)).toBe(true);
    await dead;
  });

  const container = (image: string) => ({
    inContainer: { container: ContainerSchema.parse({ image }), tree: join(folder, "tree") },
  });
  const inContainer = { wrap: () => (spec: ExecSpec) => spec, check: async () => undefined };
  const counting = (file: string, timeoutMs?: number) => [gate("tests", countingIn(file), timeoutMs)];
  /** The same gate by name and command, asked in two ways that differ in one thing only. */
  const differences: [string, (file: string) => [GateRequest, GateRequest]][] = [
    [
      "time limit",
      (file) => [round(counting(file, 20_000), "limit"), round(counting(file, 30_000), "limit")],
    ],
    [
      "variables of the project",
      (file) => [
        round(counting(file), "variables"),
        { ...round(counting(file), "variables"), environment: { STORE_DIR: "/caches/other" } },
      ],
    ],
    [
      "container",
      (file) => [
        { ...round(counting(file), "container"), ...container("tools:1") },
        { ...round(counting(file), "container"), ...container("tools:2") },
      ],
    ],
  ];

  it.each(differences)("runs again a gate that ended, when its %s changed", async (what, asked) => {
    const counter = join(folder, `changed-${what.replaceAll(" ", "-")}.txt`);
    const [before, after] = asked(counter);
    const held = () => new CommandGates(evidence, { slowestPollMs: 50, inContainer });
    await held().runRound(before);
    await held().runRound(before);
    expect(readFileSync(counter, "utf8")).toBe("x");

    expect(await held().runRound(after)).toMatchObject({ kind: "passed" });
    expect(readFileSync(counter, "utf8")).toBe("xx");
  });
});
