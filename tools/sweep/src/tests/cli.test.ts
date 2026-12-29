import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type FixtureRepository, writeFixtureRepository } from "../testing/fixture-repository.ts";
import { TABLE_OF_PACKAGE, TEXT_BEFORE_SWEEP } from "../testing/package-to-sweep.ts";

const COMMAND_OF_THE_SWEEP = join(import.meta.dirname, "..", "cli.ts");
const TABLE_PATH = "tools/sweep/names/package-a.json";
const EXIT_OK = 0;
const EXIT_REFUSED = 1;
const EXIT_USAGE = 2;
const USAGE = `Usage: pnpm sweep count <prefix or file>...
       pnpm sweep apply <table>
       pnpm sweep prove <table> [--since <commit>]

count tells, for the files under the prefixes, how many comments the sweep takes out, which names the
check refuses and which functions are over the limit of lines.
apply renames what the table of names says, by the language service, takes the comments out of the
files under the prefixes of the table, and formats what it changed. Run twice, it changes nothing more.
prove compares the syntax trees of the files with those of the commit (HEAD unless told),
and fails unless only names of the table changed and only comments left.
`;

const fixtures: FixtureRepository[] = [];
afterEach(() => {
  for (const fixture of fixtures.splice(0)) fixture.remove();
});

function fixtureWithTable(table: unknown): FixtureRepository {
  const fixture = writeFixtureRepository(TEXT_BEFORE_SWEEP);
  fixtures.push(fixture);
  fixture.write(TABLE_PATH, JSON.stringify(table));
  return fixture;
}

function runSweep(fixture: FixtureRepository, commandArguments: readonly string[]) {
  return spawnSync(process.execPath, [COMMAND_OF_THE_SWEEP, ...commandArguments], {
    cwd: fixture.root,
    encoding: "utf8",
  });
}

describe("the command of the sweep", () => {
  it("applies a table, then proves the sweep against the last commit or the one it is told", () => {
    const fixture = fixtureWithTable(TABLE_OF_PACKAGE);

    const applied = runSweep(fixture, ["apply", TABLE_PATH]);
    expect([applied.stdout, applied.status]).toEqual(["Swept: 2 files changed.\n", EXIT_OK]);
    for (const proveArguments of [[TABLE_PATH], [TABLE_PATH, "--since", "HEAD"]]) {
      const proved = runSweep(fixture, ["prove", ...proveArguments]);
      expect([proved.stdout, proved.status]).toEqual([
        "Proved: only names of the table changed, and only comments left.\n",
        EXIT_OK,
      ]);
    }
  });

  it("fails the proof of a change beyond the table, saying where", () => {
    const fixture = fixtureWithTable(TABLE_OF_PACKAGE);
    runSweep(fixture, ["apply", TABLE_PATH]);
    fixture.write("packages/b/src/use.ts", fixture.read("packages/b/src/use.ts").replace('"clip"', '"cut"'));

    const proved = runSweep(fixture, ["prove", TABLE_PATH]);
    expect([proved.stderr, proved.status]).toEqual([
      "packages/b/src/use.ts:4: a value changed\n",
      EXIT_REFUSED,
    ]);
  });

  it("refuses a table whose row it cannot apply, and says why", () => {
    const row = { file: "packages/a/src/text.ts", name: "size", within: "Port", to: "sizeOfPort" };
    const fixture = fixtureWithTable({ prefixes: ["packages/a/"], rows: [row] });

    const applied = runSweep(fixture, ["apply", TABLE_PATH]);
    expect([applied.stderr, applied.status]).toEqual([
      "packages/a/src/text.ts: size in Port to sizeOfPort: a field may be written outside the code, in a log or a file: it is kept\n",
      EXIT_REFUSED,
    ]);
  });

  it("counts what the sweep of a prefix would meet", () => {
    const counted = runSweep(fixtureWithTable(TABLE_OF_PACKAGE), ["count", "packages/a/", "packages/b/"]);

    expect(counted.stdout).toMatch(/^Files: 2\nComments to take out: 4\n/);
    expect(counted.status).toBe(EXIT_OK);
  });

  it.each([
    [[]],
    [["count"]],
    [["apply"]],
    [["apply", TABLE_PATH, "more"]],
    [["prove", TABLE_PATH, "--since"]],
    [["prove", TABLE_PATH, "--after", "HEAD"]],
    [["prove", TABLE_PATH, "--since", "HEAD", "more"]],
    [["sweep", TABLE_PATH]],
  ])("shows its usage when its arguments are %j", (commandArguments) => {
    const used = runSweep(fixtureWithTable(TABLE_OF_PACKAGE), commandArguments);

    expect([used.stderr, used.status]).toEqual([USAGE, EXIT_USAGE]);
  });
});
