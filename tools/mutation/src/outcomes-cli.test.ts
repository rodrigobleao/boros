import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
import { addingAll, makeBare, namesCode, namesTest, PRICE, PRICE_TEST } from "./testing/shop.ts";

vi.setConfig({ testTimeout: 180_000 });

const CLI = fileURLToPath(new URL("./cli.ts", import.meta.url));

const folder = mkdtempSync(join(tmpdir(), "boros-mutation-outcomes-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

let made = 0;

function projectArguments(code: string, namesHeld: number): string[] {
  const root = join(folder, `project-${++made}`);
  makeBare(root, { [PRICE]: code, [PRICE_TEST]: namesTest(namesHeld) });
  const patch = join(folder, `project-${made}.patch`);
  writeFileSync(patch, addingAll(PRICE, code));
  return ["--root", root, "--patch", patch];
}

function startMutationTool(args: readonly string[]) {
  const { BOROS_PATCH: _, ...env } = process.env;
  const ended = spawnSync(process.execPath, [CLI, ...args], { cwd: folder, env, encoding: "utf8" });
  return { status: ended.status, printed: ended.stdout, complained: ended.stderr };
}

function outcomesWrittenFor(args: readonly string[]) {
  const file = join(folder, `outcomes-${++made}.json`);
  const ended = startMutationTool([...args, "--copies", "1", "--outcomes", file]);
  const written: unknown = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : "no file";
  return { ...ended, written };
}

function emptiedName(place: number, result: string) {
  return { file: PRICE, line: place + 1, shown: `the text "name${place}" emptied`, result };
}

describe("the mutation tool asked for a file of its outcomes", () => {
  it("lists each wrong change it tried, noticed or not, and without the option prints the same and writes no file", () => {
    const args = projectArguments(namesCode(2), 1);
    const project = made;
    const { status, printed, written } = outcomesWrittenFor(args);
    expect(status).toBe(1);
    expect(written).toEqual([emptiedName(0, "noticed"), emptiedName(1, "unnoticed")]);

    const namesBesideAndInProject = () => [
      readdirSync(folder),
      readdirSync(join(folder, `project-${project}`)),
    ];
    const before = namesBesideAndInProject();
    const plain = startMutationTool([...args, "--copies", "1"]);
    expect(namesBesideAndInProject()).toEqual(before);
    const withoutTime = (text: string): string => text.replace(/The round took \d+ s\./, "");
    expect(withoutTime(plain.printed)).toBe(withoutTime(printed));
    expect(plain.status).toBe(1);
  });

  it("writes an empty list for a shard that holds none of the wrong changes", () => {
    const args = projectArguments(namesCode(1), 1);
    const shards = ["1/2", "2/2"].map((shard) => outcomesWrittenFor([...args, "--shard", shard]));
    const empty = shards.filter(({ printed }) => printed.includes("holds none"));
    const trying = shards.filter(({ printed }) => !printed.includes("holds none"));
    expect(empty.map(({ status, written }) => ({ status, written }))).toEqual([{ status: 0, written: [] }]);
    expect(trying.map(({ status, written }) => ({ status, written }))).toEqual([
      { status: 0, written: [emptiedName(0, "noticed")] },
    ]);
  });

  it("writes an empty list for a change with nothing to try, and for one whose every line is excused", () => {
    const patch = join(folder, "docs.patch");
    writeFileSync(patch, addingAll("README.md", "A shop.\n"));
    const [rootOption = "", root = ""] = projectArguments(namesCode(1), 1);
    expect(outcomesWrittenFor([rootOption, root, "--patch", patch])).toEqual({
      status: 0,
      printed: "Mutation: the change has no line of code to make a wrong change to.\n",
      complained: "",
      written: [],
    });

    const excused = `// unobservable: quiet: this name is shown to nobody\n${namesCode(1)}`;
    const { status, printed, written } = outcomesWrittenFor(projectArguments(excused, 1));
    expect(printed).toContain("Mutation: 0 wrong changes were made");
    expect({ status, written }).toEqual({ status: 0, written: [] });
  });

  it("writes the outcomes it has when the work is refused for what --most left out", () => {
    const args = [...projectArguments(namesCode(3), 3), "--most", "1"];
    const { status, printed, written } = outcomesWrittenFor(args);
    expect(printed).toContain("The work is refused: 2 wrong changes that the change offers were not tried");
    expect(status).toBe(1);
    expect(written).toEqual([expect.objectContaining({ file: PRICE, result: "noticed" })]);
  });

  it("writes no file when it could tell nothing", () => {
    const args = projectArguments(namesCode(1), 1);
    for (const untold of [
      [],
      [...args, "--shard", "3/2"],
      [...args, "--patch", join(folder, "none.patch")],
    ]) {
      const { status, written } = outcomesWrittenFor(untold);
      expect({ status, written }).toEqual({ status: 2, written: "no file" });
    }
  });

  it("tells nothing, and gives no verdict, when the file cannot be written", () => {
    const excused = `// unobservable: quiet: this name is shown to nobody\n${namesCode(1)}`;
    const lost = join(folder, "no-such-folder", "outcomes.json");
    const { status, printed } = startMutationTool([...projectArguments(excused, 1), "--outcomes", lost]);
    expect(status).toBe(2);
    expect(printed).toMatch(/^Mutation: nothing can be told\. ENOENT: .*outcomes\.json'\n$/);
  });

  it("is explained in what the tool says of how it is used", () => {
    const { complained } = startMutationTool([]);
    expect(complained).toContain("[--shard <i>/<n>]\n                     [--outcomes <file>]\n");
    expect(complained).toContain(
      "--outcomes writes every wrong change that was tried, with its file, its line, what was done and its\nresult, to that file as JSON: an empty list when none was tried, and no file when nothing can be told.\n",
    );
  });
});
