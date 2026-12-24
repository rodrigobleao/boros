import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  breakingOnce,
  makeProject,
  onePackage,
  patchOf,
  type Sample,
  TOLD,
  testsApart,
  told,
  workspace,
} from "./testing/projects.ts";

/** Each of these runs the tool as a program, and most have it run a real test runner a few times. */
vi.setConfig({ testTimeout: 180_000 });

const CLI = fileURLToPath(new URL("./cli.ts", import.meta.url));

/** Named as the system names it, which is how a program started there is told where it is. */
const folder = realpathSync(mkdtempSync(join(tmpdir(), "boros-mutation-elsewhere-")));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

/** What a gate of boros is given of the machine, and no more: nothing of this repository is among it. */
const OF_A_GATE = ["PATH", "HOME", "TMPDIR", "LANG"];

let projects = 0;

/**
 * Makes the project of a sample and runs the tool on its change as a gate of boros runs it: in the
 * folder of the project, with the change in the file that the variable names, and no option.
 */
function gateOn(sample: Sample, options: readonly string[] = []) {
  const root = join(folder, `project-${++projects}`);
  makeProject(root, sample);
  const patch = join(folder, `change-${projects}.patch`);
  writeFileSync(patch, patchOf(sample));
  const given = Object.fromEntries(OF_A_GATE.map((name) => [name, process.env[name] ?? ""]));
  const ended = spawnSync(process.execPath, [CLI, ...options], {
    cwd: root,
    env: { ...given, BOROS_PATCH: patch },
    encoding: "utf8",
  });
  return { root, status: ended.status, printed: ended.stdout, complained: ended.stderr };
}

function closing(printed: string, from: string): string[] {
  return printed.slice(printed.indexOf(from)).trimEnd().split("\n");
}

const EVERY_ONE =
  "Mutation: 2 wrong changes were made to the lines of this change, one at a time, and a test noticed every one.";

const WHAT_TO_DO =
  "For each one, make that change by hand, see the tests of its package still pass, and write the test that fails with it. Code that nothing needs is better removed. Only a line that no test can see go wrong may say so, in a comment of its own right above it: `// unobservable: `, the kind of line, and the reason, which a reviewer reads.";

/** How the tool closes when the second name of a file of two went unnoticed. */
function refusedAt(file: string): string[] {
  return [
    "Mutation: 2 wrong changes were made to the lines of this change, one at a time, and a test noticed 1. Every one has to be noticed.",
    "The work is refused: 1 went unnoticed, on these lines:",
    `${file}: 2`,
    "The first of them:",
    `1. ${file}:2 the text "name1" emptied`,
    WHAT_TO_DO,
  ];
}

describe("the mutation tool, on a project that is one package", () => {
  it("passes a change whose tests notice every wrong change, finding by itself where the code and the tests are", () => {
    const { status, printed, complained } = gateOn(onePackage(2));
    expect(printed.trimEnd().split("\n").at(-1)).toBe(EVERY_ONE);
    expect(complained).toBe("");
    expect(status).toBe(0);
  });

  it("refuses a change with a line that no test notices, and names the line", () => {
    const { status, printed } = gateOn(onePackage(1));
    expect(closing(printed, "Mutation: 2 wrong changes were")).toEqual(refusedAt("src/price.ts"));
    expect(status).toBe(1);
  });
});

describe("the mutation tool, on a project whose tests are in a folder apart from the code", () => {
  it("passes a change whose tests notice every wrong change", () => {
    const { status, printed } = gateOn(testsApart(2));
    expect(printed.trimEnd().split("\n").at(-1)).toBe(EVERY_ONE);
    expect(status).toBe(0);
  });

  it("refuses a change with a line that no test notices, and names the line", () => {
    const { status, printed } = gateOn(testsApart(1));
    expect(closing(printed, "Mutation: 2 wrong changes were")).toEqual(refusedAt("src/price.ts"));
    expect(status).toBe(1);
  });
});

describe("the mutation tool, on a workspace whose packages each have a runner and say how it runs", () => {
  it("passes a change that the tests of its own package notice, run where that package says how", () => {
    const { status, printed } = gateOn(workspace(2));
    expect(printed.trimEnd().split("\n").at(-1)).toBe(EVERY_ONE);
    expect(status).toBe(0);
  });

  it("refuses a change that only the tests of another package notice, and names the line", () => {
    const { status, printed } = gateOn(workspace(1));
    expect(closing(printed, "Mutation: 2 wrong changes were")).toEqual(
      refusedAt("packages/cart/src/price.ts"),
    );
    expect(status).toBe(1);
  });
});

describe("the mutation tool, on a workspace whose runner breaks once", () => {
  it("starts the runner once more where the package says, and once only, before it takes its word", () => {
    const starts = join(folder, "starts-of-the-runner");
    const { status, printed } = gateOn(breakingOnce(starts), ["--copies", "1"]);
    expect(printed.trimEnd().split("\n").at(-1)).toBe(EVERY_ONE);
    expect(status).toBe(0);
    // Once for the test on the code as it is, once for it on the file broken at its top, which is the
    // run that broke and is started once more, and once for each of the two wrong changes.
    expect(readFileSync(starts, "utf8")).toBe("started\n".repeat(5));
  });
});

describe("the mutation tool, on a project that tells what cannot be found", () => {
  it("passes a change whose tests notice every wrong change, where the project says its code and tests are", () => {
    const { status, printed } = gateOn(told(2, TOLD));
    expect(printed.trimEnd().split("\n").at(-1)).toBe(EVERY_ONE);
    expect(status).toBe(0);
  });

  it("refuses a change with a line that no test notices, and names the line", () => {
    const { status, printed } = gateOn(told(1, TOLD));
    expect(closing(printed, "Mutation: 2 wrong changes were")).toEqual(refusedAt("lib/price.ts"));
    expect(status).toBe(1);
  });

  it("tells nothing of a project that tells it something it does not know, and says what to correct", () => {
    expect(gateOn(told(2, '{ "source": ["lib/**"] }'))).toMatchObject({
      status: 2,
      printed:
        'Mutation: nothing can be told. mutation.json is not what this tool reads.\n✖ Unrecognized key: "source"\nIts keys are "sources", "tests", "notTried" and "notCopied", each a list of patterns of paths from the root. Correct what is named above, or take it out.\n',
      complained: "",
    });
  });
});

describe("the mutation tool, on a project that it cannot judge", () => {
  it("tells nothing of a project in JavaScript, and says why", () => {
    const sample = {
      files: {
        "package.json": '{ "name": "plain", "type": "module" }\n',
        "src/price.js": 'export const NAME = "name";\n',
        "src/price.test.js": 'import { it } from "vitest";\nit("holds nothing", () => {});\n',
      },
      changed: ["src/price.js"],
    };
    expect(gateOn(sample)).toMatchObject({
      status: 2,
      printed:
        'Mutation: nothing can be told. No file of this project holds code to try: TypeScript, in files that end in .ts, under src/**. A project in JavaScript is not one that this tool can judge. When the code is in other folders, name them under "sources" in mutation.json.\n',
    });
  });

  it("tells nothing of a change to code that it does not read, and names the files", () => {
    const sample = onePackage(2);
    const files = { ...sample.files, "src/page.tsx": "export const Page = () => <p>shop</p>;\n" };
    expect(gateOn({ ...sample, files, changed: ["src/price.ts", "src/page.tsx"] })).toMatchObject({
      status: 2,
      printed:
        "Mutation: nothing can be told. The change touches code that this tool does not read: src/page.tsx. It reads TypeScript in files that end in .ts, and nobody would try a wrong change to these. First move that code into files that end in .ts, so that its lines are tried. Whether code of the project is judged at all is for its owner to say, and not for a change to.\n",
    });
  });

  it("tells nothing of a project that has no vitest installed, and says where it looked", () => {
    const { root, status, printed } = gateOn({ ...onePackage(2), vitestIn: [] });
    expect(printed.trimEnd().split("\n").at(-1)).toBe(
      `Mutation: nothing can be told. No vitest is installed for the project: node_modules/vitest/vitest.mjs is in none of its folders up to ${root}. This tool runs the tests with vitest, and with no other runner. Install the packages of the project first.`,
    );
    expect(status).toBe(2);
  });

  it("says how it is started in another project, and where a project tells what is not found", () => {
    const ended = spawnSync(process.execPath, [CLI], { cwd: folder, env: {}, encoding: "utf8" });
    expect(ended.status).toBe(2);
    expect(ended.stderr.trimEnd().split("\n\n").at(-1)).toBe(
      [
        "It works on the project in the folder it is started in, or in the one that --root names: a package",
        "or a workspace of packages, in TypeScript, with tests that vitest runs. In a project other than the",
        "one this tool is kept in, it is started as node <where the tool is kept>/src/cli.ts. What it does",
        "not find by itself, the project tells in mutation.json: the README beside the tool says how.",
      ].join("\n"),
    );
  });
});
