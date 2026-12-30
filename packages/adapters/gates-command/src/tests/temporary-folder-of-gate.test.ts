import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { GateOfRound, GateRequest } from "@boros/application";
import { ExecSpecSchema } from "@boros/jobs";
import { StreamIdSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CommandGates } from "../command-gates.ts";
import { letOwnerRemoveFolder } from "../gate-folder.ts";
import { gateOfNode, makeTemporaryFolder, roundOfGates } from "../testing/rounds-of-gates.ts";
import {
  makeShortTemporaryFolder,
  refusalOf,
  temporaryFolderExpectedOf,
} from "../testing/temporary-folders.ts";

const LONGEST_NAME_CHARS = 24;
const LONGEST_SOCKET_PATH_OF_MACOS_BYTES = 104;

let folder = "";
let temporary = "";
let target = "";
beforeEach(() => {
  folder = makeTemporaryFolder();
  temporary = makeShortTemporaryFolder();
  vi.stubEnv("TMPDIR", temporary);
  target = join(folder, "of-someone-else");
  mkdirSync(target);
  writeFileSync(join(target, "kept"), "as it was");
  chmodSync(target, 0o750);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  for (const each of [folder, temporary]) {
    letOwnerRemoveFolder(each);
    rmSync(each, { recursive: true, force: true });
  }
});

function gatesIn(dataFolder = folder): CommandGates {
  return new CommandGates(join(dataFolder, "evidence"), { slowestPollMs: 50 });
}

function unheldGateNamed(name: string, script: string): GateOfRound {
  return { ...gateOfNode(`const fs = require("node:fs"); ${script}`), name, unheld: true };
}

function temporaryFolderHandedTo(gates: CommandGates, request: GateRequest, name: string): string {
  const command = readFileSync(join(gates.folderOf(request.ref), name, "command.json"), "utf8");
  return ExecSpecSchema.parse(JSON.parse(command)).env["TMPDIR"] ?? "";
}

function expectLinkAndTargetUntouched(link: string): void {
  expect(readlinkSync(link)).toBe(target);
  expect(readFileSync(join(target, "kept"), "utf8")).toBe("as it was");
  expect(statSync(target).mode & 0o777).toBe(0o750);
}

describe("the temporary folder of a gate that nothing holds", () => {
  it("listens on a socket in its temporary folder, however long the data folder, the stream and the gate are named", async () => {
    const listens = `
      const server = require("node:net").createServer();
      server.listen(process.env.TMPDIR + "/gate.sock", () => {
        console.log(process.env.TMPDIR);
        server.close();
      });`;
    const gates = gatesIn(join(folder, "data-folder-".repeat(8)));
    const round = roundOfGates(folder, [unheldGateNamed("tests-of-the-machine-".repeat(3), listens)]);
    const stream = StreamIdSchema.parse("stream-with-a-long-name-".repeat(2));
    const request = { ...round, ref: { ...round.ref, stream } };
    const folderOfGate = join(gates.folderOf(request.ref), `1-${"tests-of-the-machine-".repeat(3)}`);
    expect(join(folderOfGate, "tmp", "gate.sock").length).toBeGreaterThan(LONGEST_SOCKET_PATH_OF_MACOS_BYTES);

    expect(await gates.runRound(request)).toMatchObject({ kind: "passed" });
    const own = readFileSync(join(folderOfGate, "output.log"), "utf8").trimEnd();
    expect(own).toBe(temporaryFolderExpectedOf(folderOfGate));
    expect(dirname(own)).toBe(tmpdir());
    expect(basename(own).length).toBeLessThanOrEqual(LONGEST_NAME_CHARS);
    expect(basename(own)).toMatch(/^boros-[0-9a-f]{16}$/);
  });

  it("is the same when the round is asked again, and no other gate, round, stream, data folder or probe has it", async () => {
    const lint = unheldGateNamed("lint", "");
    const request = roundOfGates(folder, [lint, unheldGateNamed("tests", "process.exit(1)")]);
    const alone = { ...request, gates: [lint] };
    const others: [CommandGates, GateRequest][] = [
      [gatesIn(), roundOfGates(folder, [lint], "round-2")],
      [gatesIn(), { ...alone, ref: { ...alone.ref, stream: StreamIdSchema.parse("stream-2") } }],
      [gatesIn(join(folder, "other-data")), alone],
    ];
    await Promise.all([
      gatesIn()
        .runRound(request)
        .then(() => gatesIn().evidenceOfFailedGate(request)),
      ...others.map(([gates, round]) => gates.runRound(round)),
    ]);
    const handed = [
      ...["1-lint", "2-tests", "probe-of-2-tests"].map((name) =>
        temporaryFolderHandedTo(gatesIn(), request, name),
      ),
      ...others.map(([gates, round]) => temporaryFolderHandedTo(gates, round, "1-lint")),
    ];
    expect(new Set(handed).size).toBe(6);

    const folderOfFirst = join(gatesIn().folderOf(request.ref), "1-lint");
    for (const file of ["result.json", "command.json"]) rmSync(join(folderOfFirst, file));
    await gatesIn().runRound(request);
    expect(temporaryFolderHandedTo(gatesIn(), request, "1-lint")).toBe(handed[0]);
  });

  it("may be in a place that is a link itself, as /tmp is on macOS", async () => {
    const place = join(folder, "place");
    symlinkSync(temporary, place);
    vi.stubEnv("TMPDIR", place);
    const gates = gatesIn();
    const request = roundOfGates(folder, [unheldGateNamed("tests", "console.log(process.env.TMPDIR)")]);

    expect(await gates.runRound(request)).toMatchObject({ kind: "passed" });
    expect(dirname(temporaryFolderHandedTo(gates, request, "1-tests"))).toBe(place);
    expect(readdirSync(temporary)).toEqual([]);
  });
});

describe("what is found under the name of the temporary folder of a gate", () => {
  const passing = unheldGateNamed("tests", 'fs.writeFileSync("ran", "")');

  it("fails the round when it is a link, which is neither followed nor taken away", async () => {
    const gates = gatesIn();
    const request = roundOfGates(folder, [passing]);
    const link = temporaryFolderExpectedOf(join(gates.folderOf(request.ref), "1-tests"));
    symlinkSync(target, link);

    for (const _time of ["first", "second"]) {
      await expect(gates.runRound(request)).rejects.toThrow(new Error(refusalOf(link, "a link")));
      expectLinkAndTargetUntouched(link);
    }
    expect(existsSync(join(folder, "ran"))).toBe(false);
  });

  it("fails the round when it is a file, which stays", async () => {
    const gates = gatesIn();
    const request = roundOfGates(folder, [passing]);
    const file = temporaryFolderExpectedOf(join(gates.folderOf(request.ref), "1-tests"));
    writeFileSync(file, "of someone", { mode: 0o640 });

    await expect(gates.runRound(request)).rejects.toThrow(new Error(refusalOf(file, "not a folder")));
    expect(readFileSync(file, "utf8")).toBe("of someone");
    expect(statSync(file).mode & 0o777).toBe(0o640);
  });

  it.each<[string, (owner: number) => void]>([
    ["is of another user", (owner) => vi.spyOn(process, "getuid").mockReturnValue(owner + 1)],
    [
      "cannot be told to be of this user",
      () => vi.stubGlobal("process", Object.create(process, { getuid: { value: undefined } })),
    ],
  ])(
    "fails the round when it is a folder that %s, which keeps its files and its mode",
    async (_whose, pretend) => {
      const gates = gatesIn();
      const request = roundOfGates(folder, [passing]);
      const found = temporaryFolderExpectedOf(join(gates.folderOf(request.ref), "1-tests"));
      mkdirSync(found);
      writeFileSync(join(found, "kept"), "as it was");
      chmodSync(found, 0o750);
      pretend(lstatSync(found).uid);

      await expect(gates.runRound(request)).rejects.toThrow(
        new Error(refusalOf(found, "a folder of another user")),
      );
      expect(readdirSync(found)).toEqual(["kept"]);
      expect(statSync(found).mode & 0o777).toBe(0o750);
    },
  );
});

describe("a gate that puts a link in place of its temporary folder", () => {
  const putsLink = () => `
    fs.rmdirSync(process.env.TMPDIR);
    fs.symlinkSync(${JSON.stringify(target)}, process.env.TMPDIR);
    fs.appendFileSync(${JSON.stringify(join(folder, "started"))}, "x");`;

  it("fails its round, asked again too, and is not forgotten, until the link is taken away", async () => {
    const gates = gatesIn();
    const request = roundOfGates(folder, [unheldGateNamed("tests", putsLink())]);
    const link = temporaryFolderExpectedOf(join(gates.folderOf(request.ref), "1-tests"));
    const refused = new Error(refusalOf(link, "a link"));

    await expect(gates.runRound(request)).rejects.toThrow(refused);
    await expect(gates.runRound(request)).rejects.toThrow(refused);
    expectLinkAndTargetUntouched(link);
    unlinkSync(link);
    expect(await gates.runRound(request)).toMatchObject({ kind: "passed" });
    expect(readFileSync(join(folder, "started"), "utf8")).toBe("x");

    symlinkSync(target, link);
    await expect(gates.forgetRound(request.ref)).rejects.toThrow(refused);
    expectLinkAndTargetUntouched(link);
    expect(readdirSync(gates.folderOf(request.ref))).toContain("1-tests");
    unlinkSync(link);
    await gates.forgetRound(request.ref);
    expect(readdirSync(join(folder, "evidence"))).toEqual([]);
  });

  it("is told by the link and not as a round cut short, when it is stopped", async () => {
    const gates = gatesIn();
    const lasting = unheldGateNamed("tests", `${putsLink()} setTimeout(() => {}, 60000)`);
    const request = roundOfGates(folder, [lasting]);
    const link = temporaryFolderExpectedOf(join(gates.folderOf(request.ref), "1-tests"));
    const refused = new Error(refusalOf(link, "a link"));
    const waiting = expect(gates.runRound(request)).rejects.toThrow(refused);
    await expect.poll(() => existsSync(join(folder, "started")), { timeout: 20_000 }).toBe(true);

    await gates.stop(request.ref);
    await waiting;
    expectLinkAndTargetUntouched(link);
  });
});
