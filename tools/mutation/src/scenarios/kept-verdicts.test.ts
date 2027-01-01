import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { markVerdicts } from "../kept/mark-of-verdict.ts";
import type { Judgement } from "../runs/outcome.ts";
import { filesIn } from "../runs/tree.ts";
import { tryAll } from "../shards/round.ts";
import { changedLines } from "../shared/patch.ts";
import { settingsOf } from "../shared/settings.ts";
import {
  leaveOutTimeOfRound,
  runMutationTool,
  runMutationToolBesideOthers,
} from "../testing/mutation-tool.ts";
import { makeProjectOfNames } from "../testing/project-of-names.ts";
import { addingAll, namesCode, namesTest, PRICE, PRICE_TEST } from "../testing/shop.ts";
import { offeredIn } from "../verdict/offer.ts";

vi.setConfig({ testTimeout: 180_000 });

const top = mkdtempSync(join(tmpdir(), "boros-kept-verdicts-"));
afterAll(() => rmSync(top, { recursive: true, force: true }));

function readNamesOfKeptWrongChanges(kept: string): string[] {
  const code = namesCode(10);
  return readdirSync(kept)
    .map((name) => {
      const { mutant, noticedBy } = JSON.parse(readFileSync(join(kept, name), "utf8"));
      expect([mutant.file, noticedBy]).toEqual([PRICE, PRICE_TEST]);
      return code.slice(mutant.start, mutant.end);
    })
    .sort();
}

describe("a shard of a small change that is given a folder of parts", () => {
  it("keeps there what a test noticed when the change is refused, and the same round takes all but one and leaves them as they are", () => {
    const { root, folder, kept, change } = makeProjectOfNames(top, 4, 3);
    const without = runMutationTool([...change, "--shard", "1/1"]);
    const asked = [...change, "--shard", "1/1", "--prepared", folder];
    const first = runMutationTool(asked);
    expect([without.status, first.status]).toEqual([1, 1]);
    expect(leaveOutTimeOfRound(first.printed)).toBe(
      `Split of the wrong changes: hash\n${leaveOutTimeOfRound(without.printed)}`,
    );
    expect(readNamesOfKeptWrongChanges(kept)).toEqual(["name0", "name1", "name2"]);
    const readEach = () => readdirSync(kept).map((name) => [name, readFileSync(join(kept, name), "utf8")]);
    const before = readEach();
    for (const [mark, written] of before)
      expect(markVerdicts(root, { notCopied: [] }, [JSON.parse(written ?? "")])).toEqual([
        { kind: "marked", mark },
      ]);

    const again = runMutationTool(asked);
    expect(again.status).toBe(1);
    expect(again.printed).toContain(
      "\nMutation: 2 wrong changes were made to the lines of this change, one at a time, and a test noticed 1. Every one has to be noticed.\nTaken as noticed from the verdicts that earlier rounds kept: 2 wrong changes of the whole change. Tried by this call: 2.\n",
    );
    expect(readEach()).toEqual(before);
  });

  it("keeps what it noticed beside other shards at work in that folder, also one that tries the same", async () => {
    const { kept, folder, change } = makeProjectOfNames(top, 6, 6);
    const shards = ["1/2", "2/2", "1/2", "2/2"];
    const ended = await Promise.all(
      shards.map((shard) => runMutationToolBesideOthers([...change, "--shard", shard, "--prepared", folder])),
    );
    for (const { status, printed } of ended) {
      expect(status).toBe(0);
      expect(printed).not.toContain("could not be kept");
    }
    expect(readNamesOfKeptWrongChanges(kept)).toEqual(["name0", "name1", "name2", "name3", "name4", "name5"]);
  });

  it("ends as it would when nothing can be written there, and says so once", () => {
    const { folder, kept, change } = makeProjectOfNames(top, 2, 2);
    const without = runMutationTool([...change, "--shard", "1/1"]);
    mkdirSync(folder);
    writeFileSync(kept, "a file");
    const { status, printed } = runMutationTool([...change, "--shard", "1/1", "--prepared", folder]);
    expect([without.status, status]).toEqual([0, 0]);
    const isOfKeeping = (line: string): boolean => line.startsWith("Verdicts of noticed wrong changes");
    const lines = leaveOutTimeOfRound(printed).split("\n");
    expect(lines.filter(isOfKeeping)).toEqual([
      `Verdicts of noticed wrong changes could not be kept, which changes no verdict: Error: EEXIST: file already exists, mkdir '${kept}'`,
    ]);
    expect(lines.filter((line) => !isOfKeeping(line)).join("\n")).toBe(
      `Split of the wrong changes: hash\n${leaveOutTimeOfRound(without.printed)}`,
    );
  });

  it("keeps nothing when the project says so, and ends the same", () => {
    const { folder, change } = makeProjectOfNames(top, 2, 2, {
      "mutation.json": '{ "keptVerdicts": false }',
    });
    expect(runMutationTool([...change, "--shard", "1/1", "--prepared", folder]).status).toBe(0);
    expect(existsSync(folder)).toBe(false);
  });
});

describe("a call that is no shard with a folder of parts", () => {
  it.each([
    ["--shard alone", ["--shard", "1/1"], 0],
    ["no option of shards", [], 0],
    ["--needed-of", ["--needed-of", "2"], 0],
  ])("leaves no file behind with %s", (_, asked, status) => {
    const { inside, change } = makeProjectOfNames(top, 1, 1);
    const before = filesIn(inside, "", []);
    expect(runMutationTool([...change, ...asked]).status).toBe(status);
    expect(filesIn(inside, "", [])).toEqual(before);
  });

  it("leaves no file behind with --again", () => {
    const { inside, root } = makeProjectOfNames(top, 1, 1);
    const before = filesIn(inside, "", []);
    const refusedLines = [{ path: PRICE, line: 1, wrong: 'the text "name0" emptied' }];
    const asked = JSON.stringify({ refusedLines, changedPaths: [PRICE_TEST] });
    const ended = runMutationTool(["--root", root, "--again"], { BOROS_WRONG_CHANGES: asked });
    expect(ended.status).toBe(0);
    expect(filesIn(inside, "", [])).toEqual(before);
  });
});

describe("the mark of a verdict that a round keeps", () => {
  it("is made of the files as they were when the round tried them, whatever became of them since", async () => {
    const { root, folder, kept } = makeProjectOfNames(top, 1, 1);
    const settings = settingsOf(root);
    const { targets } = offeredIn(root, changedLines(addingAll(PRICE, namesCode(1))), settings);
    const mutants = targets.flatMap((target) => target.mutants);
    const markNow = () =>
      markVerdicts(
        root,
        settings,
        mutants.map((mutant) => ({ mutant, noticedBy: PRICE_TEST })),
      );
    const before = markNow();
    const editTestOfProject = () => writeFileSync(join(root, PRICE_TEST), `${namesTest(1)}\n`);
    const round = await tryAll(root, targets, {
      say: editTestOfProject,
      mostCopies: 1,
      settings,
      insideARun: false,
      preparedFolder: folder,
    });
    const noticed: Judgement = { result: "noticed", noticedBy: PRICE_TEST };
    expect(round.outcomes).toMatchObject([noticed]);
    expect(markNow()).not.toEqual(before);
    expect(readdirSync(kept).map((mark) => ({ kind: "marked", mark }))).toEqual(before);
  });
});
