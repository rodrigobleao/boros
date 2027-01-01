import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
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
import { text } from "node:stream/consumers";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { Mutant } from "../../mutants/mutant.ts";
import type { Judgement, TriedInCopy } from "../../runs/outcome.ts";
import {
  CHANGED,
  NOTICED,
  NOTICING_TEST,
  PROJECT_TO_MARK,
  writeProjectInFolder,
} from "../../testing/project-to-mark.ts";
import { keepNoticedVerdicts } from "../kept-verdicts.ts";
import { markVerdicts } from "../mark-of-verdict.ts";

vi.setConfig({ testTimeout: 60_000 });

const top = mkdtempSync(join(tmpdir(), "boros-kept-"));
afterAll(() => rmSync(top, { recursive: true, force: true }));

const root = join(top, "copy");
writeProjectInFolder(root, PROJECT_TO_MARK);

const SETTINGS = {
  sources: ["packages/*/src/**"],
  tests: ["**/*.test.ts"],
  notTried: [],
  notCopied: [],
  notInARun: [],
  keptVerdicts: true,
};

const BY_NOTICING_TEST: Judgement = { result: "noticed", noticedBy: NOTICING_TEST };

function triedAt(start: number, judgement: Judgement = BY_NOTICING_TEST, dir = root): TriedInCopy {
  const mutant: Mutant = { ...NOTICED.mutant, start, line: 2, at: start, shown: "made wrong", scope: -1 };
  return { outcome: { mutant, ...judgement }, copy: { dir, marks: "" } };
}

const writtenVerdictAt = (start: number): string =>
  `{"mutant":{"file":"${CHANGED}","start":${start},"end":41,"kind":"comparison","replacement":">="},"noticedBy":"${NOTICING_TEST}"}`;

function markAt(start: number, dir = root): string {
  const [marked] = markVerdicts(dir, SETTINGS, [{ ...NOTICED, mutant: { ...NOTICED.mutant, start } }]);
  if (marked?.kind !== "marked") throw new Error("The verdict has no mark.");
  return marked.mark;
}

let folders = 0;

function nameNewFolder(): string {
  return join(top, `parts-${++folders}`);
}

function keepIn(folder: string, tried: readonly TriedInCopy[], settings = SETTINGS): string[] {
  const said: string[] = [];
  keepNoticedVerdicts(folder, tried, settings, (line) => said.push(line));
  return said;
}

function readKept(folder: string): Record<string, string> {
  const kept = join(folder, "noticed");
  return Object.fromEntries(readdirSync(kept).map((name) => [name, readFileSync(join(kept, name), "utf8")]));
}

describe("the verdicts of noticed wrong changes", () => {
  it("are kept one in each file, which is named by the mark alone and says what the mark is made of again", () => {
    const folder = join(nameNewFolder(), "deeper");
    expect(keepIn(folder, [triedAt(39), triedAt(40)])).toEqual([]);
    const kept = readKept(folder);
    expect(kept).toEqual({ [markAt(39)]: writtenVerdictAt(39), [markAt(40)]: writtenVerdictAt(40) });
    for (const [mark, written] of Object.entries(kept))
      expect(markVerdicts(root, SETTINGS, [JSON.parse(written)])).toEqual([{ kind: "marked", mark }]);
  });

  it("stay byte for byte when they are kept again, beside one that is new", () => {
    const folder = nameNewFolder();
    keepIn(folder, [triedAt(39)]);
    const before = readKept(folder);
    expect(keepIn(folder, [triedAt(39), triedAt(40)])).toEqual([]);
    expect(readKept(folder)).toEqual({ ...before, [markAt(40)]: writtenVerdictAt(40) });
  });

  it.each(["", "{", "something else"])("leave alone a file under that name that holds %j", (held) => {
    const folder = nameNewFolder();
    mkdirSync(join(folder, "noticed"), { recursive: true });
    writeFileSync(join(folder, "noticed", markAt(39)), held);
    expect(keepIn(folder, [triedAt(39), triedAt(40)])).toEqual([]);
    expect(readKept(folder)).toEqual({ [markAt(39)]: held, [markAt(40)]: writtenVerdictAt(40) });
  });

  it("have the marks of the files in the copy where each was tried", () => {
    const other = join(top, "other copy");
    writeProjectInFolder(other, { ...PROJECT_TO_MARK, "packages/cart/src/digits.ts": "" });
    const folder = nameNewFolder();
    expect(keepIn(folder, [triedAt(39), triedAt(40, BY_NOTICING_TEST, other), triedAt(41)])).toEqual([]);
    expect(readKept(folder)).toEqual({
      [markAt(39)]: writtenVerdictAt(39),
      [markAt(40, other)]: writtenVerdictAt(40),
      [markAt(41)]: writtenVerdictAt(41),
    });
  });
});

describe("no verdict is kept", () => {
  it("of a wrong change that no named test noticed, while the others of the round are", () => {
    const folder = nameNewFolder();
    const notKept: readonly Judgement[] = [
      { result: "noticed", noticedBy: undefined },
      { result: "timed out" },
      { result: "unnoticed" },
      { result: "unreached" },
      { result: "unheld" },
      { result: "unjudged" },
    ];
    const tried = notKept.map((judgement, place) => triedAt(place, judgement));
    expect(keepIn(folder, tried)).toEqual([]);
    expect(existsSync(folder)).toBe(false);
    expect(keepIn(folder, [...tried, triedAt(39)])).toEqual([]);
    expect(readKept(folder)).toEqual({ [markAt(39)]: writtenVerdictAt(39) });
  });

  it("of a wrong change that gets no mark, while the others of the round are, and nothing is said", () => {
    const noticedBy = "packages/cart/src/tests/computed.test.ts";
    const doubted = join(top, "doubted");
    writeProjectInFolder(doubted, { ...PROJECT_TO_MARK, [noticedBy]: "await import(String(1));\n" });
    const folder = nameNewFolder();
    const unmarked = triedAt(39, { result: "noticed", noticedBy }, doubted);
    expect(keepIn(folder, [unmarked])).toEqual([]);
    expect(existsSync(folder)).toBe(false);
    expect(keepIn(folder, [unmarked, triedAt(40, BY_NOTICING_TEST, doubted)])).toEqual([]);
    expect(readKept(folder)).toEqual({ [markAt(40)]: writtenVerdictAt(40) });
  });

  it("when the project turned it off", () => {
    const folder = nameNewFolder();
    expect(keepIn(folder, [triedAt(39)], { ...SETTINGS, keptVerdicts: false })).toEqual([]);
    expect(existsSync(folder)).toBe(false);
  });
});

describe("verdicts that cannot be kept are told once, in one line, with the reason", () => {
  const SAID = "Verdicts of noticed wrong changes could not be kept, which changes no verdict: ";

  it("when a file is where their folder would be, whatever lines its name has", () => {
    const folder = join(top, "two\nlines");
    mkdirSync(folder);
    writeFileSync(join(folder, "noticed"), "a file");
    const shown = join(top, "two lines", "noticed");
    expect(keepIn(folder, [triedAt(39), triedAt(40)])).toEqual([
      `${SAID}Error: EEXIST: file already exists, mkdir '${shown}'`,
    ]);
    expect(readFileSync(join(folder, "noticed"), "utf8")).toBe("a file");
  });

  it("when nothing may be written in their folder", () => {
    const folder = nameNewFolder();
    const kept = join(folder, "noticed");
    mkdirSync(kept, { recursive: true });
    chmodSync(kept, 0o555);
    try {
      const said = keepIn(folder, [triedAt(39), triedAt(40)]);
      expect(said).toHaveLength(1);
      expect(said[0]?.startsWith(`${SAID}Error: EACCES: permission denied, open '${kept}/`)).toBe(true);
      expect(readdirSync(kept)).toEqual([]);
    } finally {
      chmodSync(kept, 0o755);
    }
  });

  it("when a file that a verdict rests on cannot be read", () => {
    const folder = nameNewFolder();
    const gone = triedAt(39, { result: "noticed", noticedBy: "packages/cart/src/gone.test.ts" });
    const said = keepIn(folder, [gone]);
    expect(said).toHaveLength(1);
    expect(said[0]?.startsWith(`${SAID}Error: ENOENT: `)).toBe(true);
  });
});

describe("programs that keep the same verdicts at once in one folder", () => {
  it("all end well, and nobody finds a file under the name of a mark that is not whole", async () => {
    const programs = 4;
    const starts = Array.from({ length: 150 }, (_, place) => place);
    const folder = nameNewFolder();
    const tried = join(top, "tried.json");
    writeFileSync(tried, JSON.stringify(starts.map((start) => triedAt(start))));
    const program = `
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { keepNoticedVerdicts } from ${JSON.stringify(new URL("../kept-verdicts.ts", import.meta.url).href)};
const [tried, folder, settings] = process.argv.slice(1);
process.stdout.write("ready.");
process.stdin.resume();
await once(process.stdin, "end");
keepNoticedVerdicts(folder, JSON.parse(readFileSync(tried, "utf8")), JSON.parse(settings), console.log);
`;
    const given = [tried, folder, JSON.stringify(SETTINGS)];
    const running = Array.from({ length: programs }, () =>
      spawn(process.execPath, ["--input-type=module", "--eval", program, ...given], {
        stdio: ["pipe", "pipe", "inherit"],
      }),
    );
    const closed = running.map((one) => once(one, "close"));
    const ready = running.map((one) => once(one.stdout, "readable"));
    await Promise.all(ready);
    const printed = running.map((one) => text(one.stdout));
    for (const one of running) one.stdin.end();

    const whole = new Set(starts.map(writtenVerdictAt));
    const isMark = (name: string): boolean => /^[0-9a-f]{64}$/.test(name);
    const ended = Promise.all(closed).then(() => true);
    const kept = join(folder, "noticed");
    const foundCut: string[] = [];
    const lookForCutFiles = (): void => {
      const names = existsSync(kept) ? readdirSync(kept).filter(isMark) : [];
      const held = names.map((name) => readFileSync(join(kept, name), "utf8"));
      foundCut.push(...held.filter((one) => !whole.has(one)));
    };
    while (!(await Promise.race([ended, new Promise((next) => setImmediate(next, false))])))
      lookForCutFiles();

    expect(foundCut).toEqual([]);
    expect(running.map(({ exitCode }) => exitCode)).toEqual(running.map(() => 0));
    expect(await Promise.all(printed)).toEqual(running.map(() => "ready."));
    expect(new Set(Object.values(readKept(folder)))).toEqual(whole);
    expect(readdirSync(kept).filter((name) => !isMark(name))).toEqual([]);
    expect(readdirSync(kept)).toHaveLength(starts.length);
  });
});
