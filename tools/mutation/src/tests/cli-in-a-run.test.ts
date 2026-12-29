import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
import { SEED_GIVEN } from "../testing/found.ts";
import {
  MARKS_OF_A_HELD_GATE,
  MARKS_OF_A_RUN,
  makeServedShop,
  SERVED_CODE,
  SERVED_TEST,
} from "../testing/served.ts";
import { addingAll, PRICE } from "../testing/shop.ts";

vi.setConfig({ testTimeout: 180_000 });

const CLI = fileURLToPath(new URL("../cli.ts", import.meta.url));

const folder = mkdtempSync(join(tmpdir(), "boros-mutation-cli-in-a-run-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

let shops = 0;

function mutationMarked(marks: Readonly<Record<string, string>>) {
  const root = join(folder, `shop-${++shops}`);
  const starts = join(folder, `starts-${shops}`);
  makeServedShop(root, starts);
  const patch = join(folder, `change-${shops}.patch`);
  writeFileSync(patch, addingAll(PRICE, SERVED_CODE));
  const { BOROS_PATCH: _patch, CLAUDECODE: _agent, SANDBOX_RUNTIME: _sandbox, ...unmarked } = process.env;
  const ended = spawnSync(process.execPath, [CLI, "--root", root, "--patch", patch, "--copies", "2"], {
    env: { ...unmarked, ...marks },
    encoding: "utf8",
  });
  const closing = ended.stdout.slice(ended.stdout.lastIndexOf("Mutation: ")).trimEnd().split("\n");
  return { status: ended.status, closing, startedServedTest: existsSync(starts) };
}

describe("the mutation tool, on a project that names a test file as unable to pass inside a run", () => {
  it("does not start that file inside a run, names it and what only it could judge, and refuses nothing for it", () => {
    expect(mutationMarked(MARKS_OF_A_RUN)).toEqual({
      status: 0,
      closing: [
        "Mutation: 1 wrong change was made to the lines of this change, one at a time, and a test noticed every one. 1 more was not judged here.",
        SEED_GIVEN,
        `1 test file was not run, since mutation.json names what cannot pass inside a run. The forge runs what was left out: ${SERVED_TEST}`,
        `1 wrong change is in code that no test file run here reaches. That refuses nothing here, and the forge, which runs the test files left out, judges it: ${PRICE}:5`,
      ],
      startedServedTest: false,
    });
  });

  it.each([
    ["in a gate that boros holds in the sandbox", MARKS_OF_A_HELD_GATE],
    ["in a shell with no mark, as at the forge", {}],
  ])("runs every file %s", (_where, marks) => {
    expect(mutationMarked(marks)).toEqual({
      status: 0,
      closing: [
        "Mutation: 2 wrong changes were made to the lines of this change, one at a time, and a test noticed every one.",
        SEED_GIVEN,
      ],
      startedServedTest: true,
    });
  });

  it("says in how it is used that a run leaves those files out", () => {
    const ended = spawnSync(process.execPath, [CLI], { cwd: folder, env: {}, encoding: "utf8" });
    expect(ended.stderr).toContain(
      "\n\nInside a run of boros, the test files that mutation.json names under notInARun are not run.\n\n",
    );
  });
});
