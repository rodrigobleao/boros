import { existsSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { ContainerSchema, type GateOfRound, type GateRequest, RoundCutShort } from "@boros/application";
import { type ExecSpec, ExecSpecSchema, type ExecWrapper, MARKS_VARIABLE } from "@boros/jobs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CommandGates, type GateOptions } from "../command-gates.ts";
import { letOwnerRemoveFolder } from "../gate-folder.ts";
import { gateOfNode, heldByShell, makeTemporaryFolder, roundOfGates } from "../testing/rounds-of-gates.ts";
import {
  leaveTemporaryFolderOf,
  makeShortTemporaryFolder,
  temporaryFolderExpectedOf,
} from "../testing/temporary-folders.ts";

const PROBE_FOLDER = "probe-of-1-tests";
const LEAVES_A_FOLDER_THAT_NOBODY_MAY_WRITE_IN = `
  const store = process.env.HOME + "/store";
  fs.mkdirSync(store);
  fs.writeFileSync(store + "/package.txt", "kept");
  fs.chmodSync(store, 0o500);
`;

let folder = "";
let temporary = "";
let held: string[] = [];
beforeEach(() => {
  folder = makeTemporaryFolder();
  temporary = makeShortTemporaryFolder();
  held = [];
  vi.stubEnv("TMPDIR", temporary);
  vi.stubEnv("HOME", "/the/home/of/boros");
  vi.stubEnv("LANG", "pt_BR.UTF-8");
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/the/settings/of/boros");
  vi.stubEnv("BOROS_TEST_SECRET", "do-not-leak");
});
afterEach(() => {
  vi.unstubAllEnvs();
  for (const each of [folder, temporary]) {
    letOwnerRemoveFolder(each);
    rmSync(each, { recursive: true, force: true });
  }
});

const noteWhatIsHeld: ExecWrapper = (spec: ExecSpec, dir: string) => {
  held.push(basename(dir));
  return spec;
};

function gatesWith(options: GateOptions = { wrap: () => noteWhatIsHeld }): CommandGates {
  return new CommandGates(join(folder, "evidence"), { slowestPollMs: 50, ...options });
}

function unheldGateOfNode(script: string, timeoutMs?: number): GateOfRound {
  return { ...gateOfNode(`const fs = require("node:fs"); ${script}`, timeoutMs), unheld: true };
}

function pathInRound(gates: CommandGates, request: GateRequest, ...names: string[]): string {
  return join(gates.folderOf(request.ref), ...names);
}

function outputOfGate(gates: CommandGates, request: GateRequest, folderOfGate = "1-tests"): string {
  return readFileSync(pathInRound(gates, request, folderOfGate, "output.log"), "utf8");
}

function variablesHandedTo(gates: CommandGates, request: GateRequest, folderOfGate: string) {
  const command = readFileSync(pathInRound(gates, request, folderOfGate, "command.json"), "utf8");
  return ExecSpecSchema.parse(JSON.parse(command)).env;
}

describe("a gate that nothing holds", () => {
  it("finds PATH and the variables of the project alone, the workspace, and a home and a temporary folder of its own, empty and closed to others", async () => {
    const saysWhatItFinds = `
      const { __CF_USER_TEXT_ENCODING: addedByMacosToEveryProcess, ...variables } = process.env;
      const own = [variables.HOME, variables.TMPDIR];
      console.log(JSON.stringify({
        variables,
        workingFolder: process.cwd(),
        modes: own.map((path) => fs.statSync(path).mode & 0o777),
        found: own.map((path) => fs.readdirSync(path)),
      }));`;
    const gates = gatesWith();
    const request = {
      ...roundOfGates(folder, [unheldGateOfNode(saysWhatItFinds)]),
      environment: { STORE_DIR: "/caches/store", HOME: "/of/the/project", TMPDIR: "/of/the/project" },
      patch: join(folder, "stream-1.patch"),
    };
    expect(await gates.runRound(request)).toMatchObject({ kind: "passed" });

    expect(JSON.parse(outputOfGate(gates, request))).toEqual({
      variables: {
        PATH: process.env["PATH"],
        STORE_DIR: "/caches/store",
        HOME: pathInRound(gates, request, "1-tests", "home"),
        TMPDIR: temporaryFolderExpectedOf(pathInRound(gates, request, "1-tests")),
        [MARKS_VARIABLE]: expect.any(String),
      },
      workingFolder: folder,
      modes: [0o700, 0o700],
      found: [[], []],
    });
  });

  it("is not handed to what holds the other gates of its round, which stay held", async () => {
    const passing = gateOfNode("0");
    const gates = gatesWith();
    const request = roundOfGates(folder, [passing, unheldGateOfNode(""), passing]);

    expect(await gates.runRound(request)).toMatchObject({ kind: "passed" });
    expect(held).toEqual(["1-tests", "3-tests"]);
    expect(readdirSync(gates.folderOf(request.ref)).sort()).toEqual(["1-tests", "2-tests", "3-tests"]);
  });

  it("is stopped at its time limit, and told as any gate is", async () => {
    const gates = gatesWith();
    const lasting = unheldGateOfNode('console.log("still at it"); setTimeout(() => {}, 60000)', 3_000);

    expect(await gates.runRound(roundOfGates(folder, [lasting]))).toMatchObject({
      kind: "failed",
      gate: "tests",
      detail: "still at it\nstopped after 3000 ms",
      indexInRound: 0,
    });
  });

  it("does not start in a round that was stopped before it, as any gate", async () => {
    const gates = gatesWith();
    const request = roundOfGates(folder, [unheldGateOfNode('fs.writeFileSync("ran", "")')]);
    await gates.stop(request.ref);

    await expect(gates.runRound(request)).rejects.toThrow(
      new RoundCutShort(
        `The round was stopped before the gate tests started. Its folder is ${pathInRound(gates, request, "1-tests")}.`,
      ),
    );
    expect(existsSync(join(folder, "ran"))).toBe(false);
    expect(readdirSync(temporary)).toEqual([]);
  });

  it("is waited for with its home as it is, when it still runs and is asked for again", async () => {
    const started = join(folder, "started");
    const go = join(folder, "go");
    const script = `
      fs.writeFileSync(process.env.HOME + "/settings", "of this gate");
      fs.writeFileSync(process.env.TMPDIR + "/draft", "of this gate");
      fs.writeFileSync(${JSON.stringify(started)}, "");
      setInterval(() => {
        if (!fs.existsSync(${JSON.stringify(go)})) return;
        console.log(JSON.stringify([fs.readdirSync(process.env.HOME), fs.readdirSync(process.env.TMPDIR)]));
        process.exit(0);
      }, 20);`;
    const gates = gatesWith();
    const request = roundOfGates(folder, [unheldGateOfNode(script)]);
    const first = gates.runRound(request);
    await expect.poll(() => existsSync(started), { timeout: 20_000 }).toBe(true);

    const asked = pathInRound(gates, request, "1-tests", "asked.json");
    utimesSync(asked, 0, 0);
    const again = gatesWith().runRound(request);
    await expect.poll(() => statSync(asked).mtimeMs, { timeout: 20_000 }).toBeGreaterThan(0);
    writeFileSync(go, "");

    expect(await Promise.all([first, again])).toMatchObject([{ kind: "passed" }, { kind: "passed" }]);
    expect(outputOfGate(gates, request)).toBe('[["settings"],["draft"]]\n');
  });

  it("starts again with both folders empty when it was lost, whatever it had left in them", async () => {
    const script = `
      console.log(JSON.stringify([fs.readdirSync(process.env.HOME), fs.readdirSync(process.env.TMPDIR)]));
      fs.writeFileSync(process.env.TMPDIR + "/draft", "");
      ${LEAVES_A_FOLDER_THAT_NOBODY_MAY_WRITE_IN}`;
    const gates = gatesWith();
    const request = roundOfGates(folder, [unheldGateOfNode(script)]);
    await gates.runRound(request);
    expect(readdirSync(pathInRound(gates, request, "1-tests", "home"))).toEqual(["store"]);
    rmSync(pathInRound(gates, request, "1-tests", "result.json"));
    leaveTemporaryFolderOf(pathInRound(gates, request, "1-tests"));

    expect(await gates.runRound(request)).toMatchObject({ kind: "passed" });
    expect(outputOfGate(gates, request)).toBe("[[],[]]\n[[],[]]\n");
  });

  it("leaves no home to a held gate that takes its place, and says in what it was asked that nothing held it", async () => {
    const gates = gatesWith();
    const unheld = unheldGateOfNode(LEAVES_A_FOLDER_THAT_NOBODY_MAY_WRITE_IN);
    const request = roundOfGates(folder, [unheld]);
    await gates.runRound(request);
    const asked = readFileSync(pathInRound(gates, request, "1-tests", "asked.json"), "utf8");
    expect(asked).toBe(`[${JSON.stringify(unheld.command)},20000,{},null,{"unheld":true}]`);

    await gates.runRound({ ...request, gates: [gateOfNode("0")] });
    expect(held).toEqual(["1-tests"]);
    expect(readdirSync(pathInRound(gates, request, "1-tests"))).not.toContain("home");
    expect(readdirSync(temporary)).toEqual([]);
  });

  it("is forgotten with its home and its temporary folder, and those of its probe", async () => {
    const gates = gatesWith();
    const script = `${LEAVES_A_FOLDER_THAT_NOBODY_MAY_WRITE_IN} process.exit(1)`;
    const request = roundOfGates(folder, [unheldGateOfNode(script)]);
    await gates.runRound(request);
    await gates.evidenceOfFailedGate(request);
    for (const each of ["1-tests", PROBE_FOLDER]) {
      expect(readdirSync(pathInRound(gates, request, each))).toContain("home");
      leaveTemporaryFolderOf(pathInRound(gates, request, each));
    }

    await gates.forgetRound(request.ref);
    expect(readdirSync(join(folder, "evidence"))).toEqual([]);
    expect(readdirSync(temporary)).toEqual([]);
  });

  it("is refused in a round in a container before the container is looked at and before anything of the round is touched", async () => {
    const check = vi.fn(async () => undefined);
    const gates = gatesWith({ inContainer: { check, wrap: () => noteWhatIsHeld } });
    const inContainer = {
      container: ContainerSchema.parse({ image: "tools:1" }),
      tree: join(folder, "tree"),
    };
    const request = { ...roundOfGates(folder, [gateOfNode("0"), unheldGateOfNode("")]), inContainer };

    await expect(gates.runRound(request)).rejects.toThrow(
      "The gate tests is to run with nothing holding it, and its round runs in a container.",
    );
    expect(check).not.toHaveBeenCalled();
    expect(held).toEqual([]);
    expect(existsSync(gates.folderOf(request.ref))).toBe(false);
  });
});

describe("the evidence of a gate that nothing held", () => {
  const REFUSED = 'console.log("EPERM: operation not permitted"); process.exit(1)';
  const failed = {
    kind: "failed",
    gate: "tests",
    ending: { kind: "exited", exitCode: 1 },
    firstLines: "EPERM: operation not permitted",
  };

  it("quotes no refusal of a sandbox, where that of a held gate that printed the same does", async () => {
    const gates = gatesWith();
    const request = roundOfGates(folder, [unheldGateOfNode(REFUSED)]);
    await gates.runRound(request);
    expect(await gates.evidenceOfFailedGate(request)).toEqual(failed);

    const heldRequest = roundOfGates(folder, [gateOfNode(REFUSED)], "round-2");
    await gates.runRound(heldRequest);
    expect(await gates.evidenceOfFailedGate(heldRequest)).toEqual({
      ...failed,
      refusals: ["EPERM: operation not permitted"],
    });
  });

  it("comes from a probe that nothing held either, with the same variables and folders of its own", async () => {
    const gates = gatesWith({ wrap: () => heldByShell("exit 1") });
    const request = {
      ...roundOfGates(folder, [unheldGateOfNode(REFUSED)]),
      environment: { STORE_DIR: "/caches/store" },
      patch: join(folder, "stream-1.patch"),
    };
    await gates.runRound(request);
    expect(await gates.evidenceOfFailedGate(request)).toEqual(failed);

    expect(outputOfGate(gates, request, PROBE_FOLDER)).toBe("written-and-read-back");
    const ofTheGate = variablesHandedTo(gates, request, "1-tests");
    expect(variablesHandedTo(gates, request, PROBE_FOLDER)).toEqual({
      ...ofTheGate,
      HOME: pathInRound(gates, request, PROBE_FOLDER, "home"),
      TMPDIR: temporaryFolderExpectedOf(pathInRound(gates, request, PROBE_FOLDER)),
    });
    expect(Object.keys(ofTheGate).sort()).toEqual(["HOME", "PATH", "STORE_DIR", "TMPDIR"]);
  });
});
