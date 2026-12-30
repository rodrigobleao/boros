import { MAX_OWN_REQUEST_CHARS, MS_PER_DAY } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { holdsPartOfPrintedKey, TEXT_WITH_KEY, TEXT_WITH_MARK } from "../../testing/printed-keys.ts";
import { BOOKS_FILE, issuesUnderReading, worthDoing } from "../../testing/readings-of-issues.ts";
import { DAYS_BEFORE_READ_AGAIN } from "../issues-due.ts";
import { tellWhatIssuesCameTo } from "../issues-found.ts";

const REFERENCE = "\n\nRefs #1";
const TOO_LONG = "x".repeat(MAX_OWN_REQUEST_CHARS + 1);
const LONGEST_THAT_FITS = "x".repeat(MAX_OWN_REQUEST_CHARS - REFERENCE.length);

const withoutRequest = (chars: number, told: object = {}) => {
  const { request: _request, ...rest } = worthDoing(told);
  return { ...rest, requestTooLong: { chars, limit: 8_000 } };
};

async function readFirstOfTwo(answer: object, suggestion?: object) {
  const under = issuesUnderReading({ issues: 2 });
  under.app.world.onPropose = () => ({
    issues: [
      { number: 1, answer, suggestion },
      { number: 2, answer: { kind: "same_as", issue: 1 } },
    ],
  });
  const { problems } = await under.read();
  return { ...under, problems, first: await under.answerOf(1) };
}

describe("an answer about an issue whose request is too long", () => {
  it.each([
    ["with the reference in it", `${"x".repeat(MAX_OWN_REQUEST_CHARS - REFERENCE.length)}${REFERENCE}`],
    ["with the reference that is added to it", LONGEST_THAT_FITS],
  ])("keeps whole a request of exactly the limit, %s", async (_what, request) => {
    const { problems, first } = await readFirstOfTwo(worthDoing({ request }));
    expect(problems).toEqual([]);
    expect(first?.answer).toStrictEqual(worthDoing({ request: `${LONGEST_THAT_FITS}${REFERENCE}` }));
  });

  it.each([
    ["one character over the limit, with the reference in it", `x${LONGEST_THAT_FITS}${REFERENCE}`, 8_001],
    ["one that has no room for the reference", `x${LONGEST_THAT_FITS}`, 8_001],
    ["one of exactly the limit, with no reference", "x".repeat(MAX_OWN_REQUEST_CHARS), 8_009],
    ["one over the limit by itself", TOO_LONG, 8_010],
  ])("stands without it, with all else it said and its suggestion: %s", async (_what, request, chars) => {
    const told = { harm: "Old prices are lost.", comesAfter: [2] };
    const suggestion = { better: "Sell maps.", why: "They sell." };
    const { problems, first, looks } = await readFirstOfTwo(worthDoing({ ...told, request }), suggestion);
    expect(problems).toEqual([]);
    expect(first?.answer).toStrictEqual(withoutRequest(chars, told));
    expect(first?.suggestion).toEqual(suggestion);
    expect(JSON.stringify(await looks())).not.toContain("xxx");
  });

  it.each([
    [
      "a file that is not on the trunk",
      { files: [{ path: "src/maps.ts", isNew: false }] },
      'the file "src/maps.ts" is not on the trunk, and is not said to be new',
    ],
    ["an issue that is not open", { comesAfter: [9] }, "the issue #9 that it names is not open"],
  ])("is dropped for its other fault: %s", async (_what, told, why) => {
    const { problems, first } = await readFirstOfTwo(worthDoing({ ...told, request: TOO_LONG }));
    expect(first?.answer).toEqual({ kind: "not_known", why });
    expect(problems).toEqual([`What was said of the issue #1 was dropped: ${why}`]);
  });

  it("is measured once its keys are replaced, and records no part of a key", async () => {
    const filler = "x".repeat(MAX_OWN_REQUEST_CHARS - `${TEXT_WITH_MARK}\n${REFERENCE}`.length);
    const fits = await readFirstOfTwo(worthDoing({ request: `${filler}\n${TEXT_WITH_KEY}` }));
    expect(fits.first?.answer).toMatchObject({ request: `${filler}\n${TEXT_WITH_MARK}${REFERENCE}` });
    const passes = await readFirstOfTwo(worthDoing({ request: `x${filler}\n${TEXT_WITH_KEY}` }));
    expect(passes.first?.answer).toStrictEqual(withoutRequest(8_001));
    expect(holdsPartOfPrintedKey(JSON.stringify([passes.problems, await passes.looks()]))).toBe(false);
  });

  it("stands, and is read again once the trunk changed a file that it names", async () => {
    const { app, project, clock, read, numbersAsked } = await readFirstOfTwo(
      worthDoing({ request: TOO_LONG }),
    );
    const showFirst = async () =>
      (await tellWhatIssuesCameTo(app, project)).issues.find(({ number }) => number === 1);
    clock.advance(DAYS_BEFORE_READ_AGAIN * MS_PER_DAY);
    expect(await showFirst()).toMatchObject({ state: "stands", answer: withoutRequest(8_010) });
    await read();
    const firstReading = [[1, 2], [1]];
    expect(numbersAsked()).toEqual(firstReading);
    app.world.memory.repository.land(BOOKS_FILE, "export const price = 13;\n");
    expect(await showFirst()).toMatchObject({ state: "waits" });
    await read();
    expect(numbersAsked()).toEqual([...firstReading, [1], [1]]);
  });

  it("is compared with the other issues that say what comes first", async () => {
    const { read, answerWith } = issuesUnderReading({ issues: 2 });
    answerWith({
      1: worthDoing({ request: TOO_LONG, comesAfter: [2] }),
      2: worthDoing({ comesAfter: [1] }),
    });
    expect(await read()).toEqual({
      problems: ["The issues #1 and #2 each say that the other has to come first."],
    });
  });
});
