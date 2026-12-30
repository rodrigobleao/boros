import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ContainerSchema, type GateRequest, GateSpecSchema, RoundCutShort } from "@boros/application";
import type { ExecSpec, ExecWrapper } from "@boros/jobs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CommandGates } from "../command-gates.ts";
import { gateOfNode, heldByShell, makeTemporaryFolder, roundOfGates } from "../testing/rounds-of-gates.ts";

let folder = "";
beforeEach(() => {
  folder = makeTemporaryFolder();
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const PROBE_FOLDER = "probe-of-1-tests";
const AS_IT_IS = 'exec "$@"';
const PROBE_REFUSED = 'case "$*" in *boros-probe*) exit 1;; *) exec "$@";; esac';
const SILENT_PAST_ITS_LIMIT = gateOfNode("setTimeout(() => {}, 60000)", 1_000);
const ENDED_BY_A_SIGNAL: [string, string, number | null][] = [
  ["no exit code, when that signal reached it", 'process.kill(process.pid, "SIGKILL")', null],
  ["the exit code that its shell gives for one", "process.exit(134)", 134],
];

function gatesHeldBy(wrapper?: ExecWrapper): CommandGates {
  const wrap = wrapper ? { wrap: () => wrapper } : {};
  return new CommandGates(join(folder, "evidence"), { slowestPollMs: 50, ...wrap });
}

async function evidenceOf(gates: CommandGates, request: GateRequest) {
  expect(await gates.runRound(request)).toMatchObject({ gate: "tests" });
  return gates.evidenceOfFailedGate(request);
}

function foldersOfRound(gates: CommandGates, request: GateRequest): string[] {
  return readdirSync(gates.folderOf(request.ref)).sort();
}

describe("a gate that ran and failed", () => {
  it("is not told, and starts no probe, once whoever asked gave the wait up", async () => {
    const gates = gatesHeldBy(heldByShell(AS_IT_IS));
    const request = roundOfGates(folder, [gateOfNode("process.exitCode = 3")]);
    expect(await gates.runRound(request, () => false)).toMatchObject({ gate: "tests" });

    await expect(gates.evidenceOfFailedGate(request, () => true)).rejects.toThrow(
      new RoundCutShort("Nobody waits for the round any more, so the gate tests is not started."),
    );
    expect(foldersOfRound(gates, request)).toEqual(["1-tests"]);
  });

  it("is told with its exit code and its first lines, not its last, once a probe held the same way worked", async () => {
    const script = 'for (let n = 1; n <= 500; n++) console.log("line " + n); process.exitCode = 3';
    const gates = gatesHeldBy(heldByShell(AS_IT_IS));
    const request = roundOfGates(folder, [gateOfNode(script)]);

    const evidence = await evidenceOf(gates, request);
    const firstLines = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join("\n");
    expect(evidence).toEqual({
      kind: "failed",
      gate: "tests",
      ending: { kind: "exited", exitCode: 3 },
      firstLines,
    });
    expect(foldersOfRound(gates, request)).toEqual(["1-tests", PROBE_FOLDER]);
  });

  it("is told as stopped at its time limit when it ended well just past it", async () => {
    const gates = gatesHeldBy();
    const request = roundOfGates(folder, [gateOfNode('console.log("1 passed")')]);
    expect(await gates.runRound(request)).toMatchObject({ kind: "passed" });
    const result = join(gates.folderOf(request.ref), "1-tests", "result.json");
    writeFileSync(result, JSON.stringify({ exitCode: 0, timedOut: true }));

    expect(await evidenceOf(gates, request)).toMatchObject({ kind: "failed", ending: { kind: "timed_out" } });
  });

  it.each(ENDED_BY_A_SIGNAL)(
    "is told as ended by a signal, with %s, once a probe held the same way worked",
    async (_, script, exitCode) => {
      const gates = gatesHeldBy(heldByShell(AS_IT_IS));
      const request = roundOfGates(folder, [gateOfNode(script)]);
      expect(await evidenceOf(gates, request)).toEqual({
        kind: "failed",
        gate: "tests",
        ending: { kind: "signalled", exitCode },
        firstLines: "",
      });
      expect(foldersOfRound(gates, request)).toEqual(["1-tests", PROBE_FOLDER]);
    },
  );

  it("is told as stopped at its time limit when it printed nothing, once a probe held the same way worked", async () => {
    const gates = gatesHeldBy(heldByShell(AS_IT_IS));
    const request = roundOfGates(folder, [SILENT_PAST_ITS_LIMIT]);
    expect(await evidenceOf(gates, request)).toEqual({
      kind: "failed",
      gate: "tests",
      ending: { kind: "timed_out" },
      firstLines: "",
    });
    expect(foldersOfRound(gates, request)).toEqual(["1-tests", PROBE_FOLDER]);
  });

  it("runs no probe in the round itself", async () => {
    const gates = gatesHeldBy();
    const request = roundOfGates(folder, [gateOfNode("process.exit(1)")]);
    await gates.runRound(request);
    expect(foldersOfRound(gates, request)).toEqual(["1-tests"]);
  });

  it("has its probe find the variables of the project and the patch, as the gate did, in the workspace", async () => {
    const seen: ExecSpec[] = [];
    const gates = gatesHeldBy((spec) => {
      seen.push(spec);
      return spec;
    });
    const request = {
      ...roundOfGates(folder, [gateOfNode("process.exit(1)")]),
      environment: { STORE_DIR: "/caches/store" },
      patch: join(folder, "stream-1.patch"),
    };
    await evidenceOf(gates, request);

    const [gate, probe] = seen;
    expect(seen).toHaveLength(2);
    expect(probe?.env).toEqual(gate?.env);
    expect(probe?.env).toMatchObject({ STORE_DIR: "/caches/store", BOROS_PATCH: request.patch });
    expect(probe?.cwd).toBe(folder);
  });
});

describe("a gate that could not run", () => {
  const GATE = gateOfNode("process.exit(1)");

  it.each([
    ["write its output", 'exec "$@" >&- 2>&-'],
    ["write in its temporary folder", 'TMPDIR=/no-such-folder exec "$@"'],
    ["end by itself, though the command of the gate is printed", 'echo "$@"; exit 1'],
  ])("is told so when nothing held as it was can %s", async (_, script) => {
    const evidence = await evidenceOf(gatesHeldBy(heldByShell(script)), roundOfGates(folder, [GATE]));
    expect(evidence).toMatchObject({
      kind: "could_not_run",
      gate: "tests",
      ending: { kind: "exited", exitCode: 1 },
    });
  });

  it("is told why it never started, when its program does not exist, with no probe", async () => {
    const missing = GateSpecSchema.parse({ name: "tests", command: ["no-such-program-here"] });
    const gates = gatesHeldBy();
    const request = roundOfGates(folder, [missing]);
    expect(await evidenceOf(gates, request)).toEqual({
      kind: "could_not_run",
      gate: "tests",
      ending: { kind: "never_started", why: "spawn no-such-program-here ENOENT" },
      firstLines: "",
    });
    expect(foldersOfRound(gates, request)).toEqual(["1-tests"]);
  });

  it.each(ENDED_BY_A_SIGNAL)(
    "is told as ended by a signal, with %s, once a probe held the same way failed",
    async (_, script, exitCode) => {
      const gates = gatesHeldBy(heldByShell(PROBE_REFUSED));
      const request = roundOfGates(folder, [gateOfNode(script)]);
      expect(await evidenceOf(gates, request)).toEqual({
        kind: "could_not_run",
        gate: "tests",
        ending: { kind: "signalled", exitCode },
        firstLines: "",
      });
      expect(foldersOfRound(gates, request)).toEqual(["1-tests", PROBE_FOLDER]);
    },
  );

  it("is told so when it went past its time limit and printed nothing, once a probe held the same way failed", async () => {
    const gates = gatesHeldBy(heldByShell(PROBE_REFUSED));
    const request = roundOfGates(folder, [SILENT_PAST_ITS_LIMIT]);
    expect(await evidenceOf(gates, request)).toEqual({
      kind: "could_not_run",
      gate: "tests",
      ending: { kind: "timed_out" },
      firstLines: "",
    });
    expect(foldersOfRound(gates, request)).toEqual(["1-tests", PROBE_FOLDER]);
  });

  it.each([126, 127])("is told so by the exit code %i of its shell, with no probe", async (exitCode) => {
    const gates = gatesHeldBy(heldByShell(AS_IT_IS));
    const request = roundOfGates(folder, [gateOfNode(`process.exit(${exitCode})`)]);
    const ending = { kind: "exited", exitCode };
    expect(await evidenceOf(gates, request)).toMatchObject({ kind: "could_not_run", ending });
    expect(foldersOfRound(gates, request)).toEqual(["1-tests"]);
  });

  it("is not told so by 125, which no shell says, when the probe works", async () => {
    const request = roundOfGates(folder, [gateOfNode("process.exit(125)")]);
    const ending = { kind: "exited", exitCode: 125 };
    expect(await evidenceOf(gatesHeldBy(), request)).toMatchObject({ kind: "failed", ending });
  });
});

describe("a gate of a round in a container", () => {
  const inContainer = { container: ContainerSchema.parse({ image: "tools:1" }), tree: "/tree" };
  const askedOfDocker: string[] = [];
  const runner = {
    check: async () => {
      askedOfDocker.push("check");
    },
    wrap: (): ExecWrapper => (spec) => {
      askedOfDocker.push("wrap");
      return spec;
    },
  };

  it.each([
    [125, "could_not_run", "exited"],
    [126, "could_not_run", "exited"],
    [127, "could_not_run", "exited"],
    [1, "failed", "exited"],
    [137, "failed", "signalled"],
  ])(
    "that ended with %i is told as %s, and Docker is asked nothing more",
    async (exitCode, kind, endedAs) => {
      askedOfDocker.length = 0;
      const gates = new CommandGates(join(folder, "evidence"), {
        slowestPollMs: 50,
        inContainer: runner,
      });
      const script = `console.log("EPERM: refused"); process.exit(${exitCode})`;
      const request = { ...roundOfGates(folder, [gateOfNode(script)]), inContainer };

      expect(await evidenceOf(gates, request)).toEqual({
        kind,
        gate: "tests",
        ending: { kind: endedAs, exitCode },
        firstLines: "EPERM: refused",
        refusals: ["EPERM: refused"],
      });
      expect(askedOfDocker).toEqual(["check", "wrap"]);
      expect(foldersOfRound(gates, request)).toEqual(["1-tests"]);
    },
  );
});

describe("the probe of a gate", () => {
  const failing = [gateOfNode("process.exit(1)")];
  const brokenWhile = (mark: string) => heldByShell(`if [ -e '${mark}' ]; then exit 1; fi; exec "$@"`);

  it("is not run again when the evidence is asked for again, as the gate is not", async () => {
    const mark = join(folder, "broken");
    const gates = gatesHeldBy(brokenWhile(mark));
    const request = roundOfGates(folder, failing);
    const first = await evidenceOf(gates, request);
    mkdirSync(mark);

    expect(first).toMatchObject({ kind: "failed" });
    expect(await gates.evidenceOfFailedGate(request)).toEqual(first);
  });

  it("is run anew once the round asks its gate something else", async () => {
    const mark = join(folder, "broken");
    const gates = gatesHeldBy(brokenWhile(mark));
    const request = roundOfGates(folder, failing);
    mkdirSync(mark);
    expect(await evidenceOf(gates, request)).toMatchObject({ kind: "could_not_run" });
    rmSync(mark, { recursive: true });

    const otherwise = { ...request, environment: { STORE_DIR: "/caches/other" } };
    expect(await evidenceOf(gates, otherwise)).toMatchObject({ kind: "failed" });
  });

  it("prints what it read back, and leaves nothing in the temporary folder it wrote in", async () => {
    const temporary = join(folder, "temporary");
    mkdirSync(temporary);
    const gates = gatesHeldBy(heldByShell(`TMPDIR='${temporary}' exec "$@"`));
    const request = roundOfGates(folder, failing);
    expect(await evidenceOf(gates, request)).toMatchObject({ kind: "failed" });
    const output = join(gates.folderOf(request.ref), PROBE_FOLDER, "output.log");
    expect(readFileSync(output, "utf8")).toBe("written-and-read-back");
    expect(readdirSync(temporary)).toEqual([]);
  });

  it("fails the question when the round is stopped, and is not taken for a gate that could not run", async () => {
    const started = join(folder, "probe-started");
    const script = `case "$*" in *boros-probe*) touch '${started}'; exec sleep 60;; *) exec "$@";; esac`;
    const gates = gatesHeldBy(heldByShell(script));
    const request = roundOfGates(folder, failing);
    await gates.runRound(request);

    const asked = gates.evidenceOfFailedGate(request);
    const dir = join(gates.folderOf(request.ref), PROBE_FOLDER);
    const refused = expect(asked).rejects.toThrow(
      `The probe for the gate tests ended without saying how. Its folder is ${dir}.`,
    );
    await expect.poll(() => existsSync(started), { timeout: 20_000 }).toBe(true);
    expect(await gates.underWay()).toEqual([request.ref]);
    await gates.stop(request.ref);
    await refused;
  });
});
