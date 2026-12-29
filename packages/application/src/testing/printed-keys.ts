import { realLookingKeyOfKind } from "@boros/kernel/testing";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { StoredEvent } from "../ports.ts";

const [sampled] = await fc.sample(realLookingKeyOfKind("GitHub token"), { numRuns: 1, seed: 7 });

export const PRINTED_KEY = sampled?.key ?? "";
export const MARK_OF_PRINTED_KEY = "[a key: GitHub token]";
export const TEXT_WITH_KEY = `the first line\nsigned in with ${PRINTED_KEY}\nthe last line`;
export const TEXT_WITH_MARK = `the first line\n${MARK_OF_PRINTED_KEY}\nthe last line`;
const TEXT_WITHOUT_KEY = "the first line\r\n\tthe token was refused: ação “42” \n\nthe last line";

const PARTS_OF_KEY_BEFORE_CUT_CHARS = [15, 55];
const FILLER = ".".repeat(200);

export function writeTextsWithKeyAtCut(maxChars: number): string[] {
  return PARTS_OF_KEY_BEFORE_CUT_CHARS.flatMap((partChars) => {
    const farLine = ".".repeat(maxChars - partChars - 1);
    return [`${farLine} ${PRINTED_KEY}\n${FILLER}`, `${FILLER}\n${PRINTED_KEY} ${farLine}`];
  });
}

export function holdsPartOfPrintedKey(text: string): boolean {
  return text.includes(PRINTED_KEY.slice(0, 8)) || text.includes(PRINTED_KEY.slice(-8));
}

export type PlaceOfWords = {
  readonly place: string;
  readonly recordedIn: StoredEvent["body"]["type"];
  readonly maxChars: number;
  readonly record: (words: string) => Promise<readonly StoredEvent[]>;
};

function writeAsRecorded(words: string): string {
  return JSON.stringify(words).slice(1, -1);
}

export function describePlacesWithoutKeys(name: string, places: readonly PlaceOfWords[]): void {
  describe.each(places)(`${name}: $place, in $recordedIn`, ({ recordedIn, maxChars, record }) => {
    const readRecorded = async (words: string) => {
      const history = await record(words);
      const bodies = history.map(({ body }) => body).filter(({ type }) => type === recordedIn);
      return { history: JSON.stringify(history), told: JSON.stringify(bodies) };
    };

    it("is recorded with a mark in place of the line that holds a key", async () => {
      const { history, told } = await readRecorded(TEXT_WITH_KEY);
      expect(told).toContain(writeAsRecorded(TEXT_WITH_MARK));
      expect(holdsPartOfPrintedKey(history)).toBe(false);
    });

    it("is recorded with no part of a key that is where the words are cut", async () => {
      for (const words of writeTextsWithKeyAtCut(maxChars)) {
        const { history, told } = await readRecorded(words);
        expect(told).toContain(MARK_OF_PRINTED_KEY);
        expect(holdsPartOfPrintedKey(history)).toBe(false);
      }
    });

    it("is recorded as it came when it holds no key", async () => {
      expect((await readRecorded(TEXT_WITHOUT_KEY)).told).toContain(writeAsRecorded(TEXT_WITHOUT_KEY));
    });
  });
}
