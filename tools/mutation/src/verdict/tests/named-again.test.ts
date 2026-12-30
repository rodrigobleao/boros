import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { Reader } from "../../mutants/source.ts";
import { settingsOf } from "../../shared/settings.ts";
import { makeBare, PRICE } from "../../testing/shop.ts";
import { trying } from "../../testing/tried.ts";
import { findWrongChangesNamedAgain, pickWrongChangesNamedInWords } from "../named-again.ts";

const { tried, close } = trying();
const folder = mkdtempSync(join(tmpdir(), "boros-named-again-"));
afterAll(() => {
  close();
  rmSync(folder, { recursive: true, force: true });
});

const CALLS = 'say("a; b"); stop();';
const SAY = '`say("a; b");` left out';
const CUT_TO_END = 'the text "a; b" cut to "b"';
const CUT_TO_START = 'the text "a; b" cut to "a;"';
const STOP = "`stop();` left out";
const UNREACHED = ", in code that no test of its package runs";
const UNHELD = ", in a file whose tests pass even when it is broken at its top";

function shownOfPicked(words: string, code: string): string[] {
  return pickWrongChangesNamedInWords(words, tried(code)).map(({ shown }) => shown);
}

describe("the wrong changes of a line that the words of a refusal name", () => {
  it.each([
    ["one of several", STOP, [STOP]],
    ["one that holds what stands between two", CUT_TO_START, [CUT_TO_START]],
    ["several, some of which hold it", `${SAY}; ${CUT_TO_END}; ${STOP}`, [SAY, CUT_TO_END, STOP]],
    ["one that is named twice", `${STOP}; ${STOP}`, [STOP]],
    ["ones in code that no test ran", `${SAY}${UNREACHED}; ${STOP}${UNREACHED}`, [SAY, STOP]],
    ["one in a file that nothing held", `${CUT_TO_END}${UNHELD}`, [CUT_TO_END]],
  ])("are %s", (_, words, shown) => {
    expect(shownOfPicked(words, CALLS)).toEqual(shown);
  });

  it("are all those that read the same, since the words do not tell them apart", () => {
    const same = "`use(true, true)` with `false` for `true`";
    expect(shownOfPicked(same, "use(true, true);")).toEqual([same, same]);
  });

  it.each([
    ["words of another line", "`go();` left out"],
    ["a first part that is none, as long as one that is", `\`step();\` left out; ${STOP}`],
    ["a last part that is none", `${STOP}; \`go();\` left out`],
    ["a part that was cut", `${SAY}; \`stop();\` left`],
    ["a part with nothing after it", `${STOP}; `],
    ["more words after a part", `${STOP}${UNREACHED} at all`],
  ])("are none for %s", (_, words) => {
    expect(shownOfPicked(words, CALLS)).toEqual([]);
  });

  it("are none for a part with the length of a wrong change and other letters", () => {
    expect(shownOfPicked(`${STOP.replace("stop", "step")}; ${STOP}`, CALLS)).toEqual([]);
  });
});

describe("the wrong changes that refused lines name in a project", () => {
  const root = join(folder, "project");
  const code = `${CALLS}\nstop();`;
  makeBare(root, { [PRICE]: code });
  const find = (path: string, line: number, wrong: string, files = [PRICE]) =>
    findWrongChangesNamedAgain(root, files, [{ path, line, wrong }], settingsOf(root));

  it("are one list for each file, each once, of the lines that name them", () => {
    const lines = [
      { path: PRICE, line: 1, wrong: CUT_TO_END },
      { path: PRICE, line: 2, wrong: STOP },
      { path: PRICE, line: 1, wrong: `${SAY}; ${CUT_TO_END}` },
    ];
    const found = findWrongChangesNamedAgain(root, [PRICE], lines, settingsOf(root));
    expect(found.map(({ file, text }) => ({ file, text }))).toEqual([{ file: PRICE, text: code }]);
    expect(found[0]?.mutants.map(({ line, shown }) => `${line} ${shown}`)).toEqual([
      `1 ${CUT_TO_END}`,
      `2 ${STOP}`,
      `1 ${SAY}`,
    ]);
  });

  it("leave no reader of code open, also when they cannot be told", () => {
    const closing = vi.spyOn(Reader.prototype, "close");
    try {
      find(PRICE, 2, STOP);
      expect(closing).toHaveBeenCalledTimes(1);
      expect(() => find(PRICE, 2, SAY)).toThrow();
      expect(closing).toHaveBeenCalledTimes(2);
    } finally {
      closing.mockRestore();
    }
  });

  it.each([
    [
      "a line after the last one",
      () => find(PRICE, 3, STOP),
      `${PRICE}:3 is not in the code: that file ends at line 2.`,
    ],
    [
      "a file that no copy takes",
      () => find(PRICE, 1, STOP, []),
      `${PRICE} is not in the code that this tool tries, and the refusal names a line of it.`,
    ],
    [
      "a file that is no code to try",
      () => find("package.json", 1, STOP, [PRICE, "package.json"]),
      "package.json is not in the code that this tool tries, and the refusal names a line of it.",
    ],
    [
      "words that the line does not offer",
      () => find(PRICE, 2, SAY),
      `What the refusal says of ${PRICE}:2 holds a part that is no wrong change of that line as it is now: ${SAY}`,
    ],
  ])("cannot be told for %s", (_, act, sentence) => {
    expect(act).toThrow(new Error(sentence));
  });
});
