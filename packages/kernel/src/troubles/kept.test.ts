import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { PolicySchema } from "../policy/policy.ts";
import { InstantSchema } from "../shared/instant.ts";
import { MS_PER_DAY } from "../shared/units.ts";
import { instant, TEST_POLICY } from "../testing/arbitraries.ts";
import { keptTrouble, keptTroubles, telling, troubleAbout } from "../testing/troubles.ts";
import {
  instantBeforeWhichTroublesAreForgotten,
  isTroubleOpen,
  type KeptTrouble,
  KeptTroubleSchema,
  mergeTellingIntoKeptTroubles,
} from "./kept.ts";

const of = (kept: readonly KeptTrouble[], about: string) => kept.filter((trouble) => trouble.about === about);
const days = fc.integer({ min: 1, max: 90 });
const policyOf = (forgetAfterDays: number) =>
  PolicySchema.parse({ ...TEST_POLICY, troubles: { forgetAfterDays } });
const at = (ms: number) => InstantSchema.parse(ms);

describe("a telling merged into the troubles kept", () => {
  it("keeps when a trouble told again was told first, and starts a new one at the telling", () => {
    const kept = [
      { about: "the map", words: "No disk.", firstTold: at(10), lastTold: at(20) },
      { about: "the map", words: "No network.", firstTold: at(15), lastTold: at(20) },
    ];
    expect(mergeTellingIntoKeptTroubles(kept, "the map", ["No disk.", "No memory."], at(30))).toEqual([
      { about: "the map", words: "No disk.", firstTold: at(10), lastTold: at(30) },
      { about: "the map", words: "No memory.", firstTold: at(30), lastTold: at(30) },
    ]);
  });

  it("keeps the same words told twice in one telling once", () => {
    expect(mergeTellingIntoKeptTroubles([], "the map", ["No disk.", "No disk."], at(5))).toEqual([
      { about: "the map", words: "No disk.", firstTold: at(5), lastTold: at(5) },
    ]);
  });

  it("never changes a trouble of anything else, nor where it is", async () => {
    await fc.assert(
      fc.property(keptTroubles, troubleAbout, telling, instant, (kept, about, wrong, now) => {
        const others = (list: readonly KeptTrouble[]) => list.filter((trouble) => trouble.about !== about);
        expect(others(mergeTellingIntoKeptTroubles(kept, about, wrong, now))).toEqual(others(kept));
      }),
    );
  });

  it("never moves when a trouble was told first", async () => {
    await fc.assert(
      fc.property(keptTroubles, troubleAbout, telling, instant, (kept, about, wrong, now) => {
        for (const merged of mergeTellingIntoKeptTroubles(kept, about, wrong, now)) {
          const before = kept.find((k) => k.about === merged.about && k.words === merged.words);
          expect(merged.firstTold).toBe(before?.firstTold ?? now);
        }
      }),
    );
  });

  it("keeps of the thing told exactly what was told, each last told at the telling", async () => {
    await fc.assert(
      fc.property(keptTroubles, troubleAbout, telling, instant, (kept, about, wrong, now) => {
        const told = of(mergeTellingIntoKeptTroubles(kept, about, wrong, now), about);
        expect(told.map((trouble) => trouble.words)).toEqual([...new Set(wrong)]);
        expect(told.every((trouble) => trouble.lastTold === now)).toBe(true);
      }),
    );
  });

  it("gives the same troubles when the same thing is told twice at the same instant", async () => {
    await fc.assert(
      fc.property(keptTroubles, troubleAbout, telling, instant, (kept, about, wrong, now) => {
        const once = mergeTellingIntoKeptTroubles(kept, about, wrong, now);
        expect(mergeTellingIntoKeptTroubles(once, about, wrong, now)).toEqual(once);
      }),
    );
  });

  it("leaves nothing of a thing that is told with nothing wrong", async () => {
    await fc.assert(
      fc.property(keptTroubles, troubleAbout, instant, (kept, about, now) => {
        expect(of(mergeTellingIntoKeptTroubles(kept, about, [], now), about)).toEqual([]);
      }),
    );
  });
});

describe("a trouble kept", () => {
  it("is read back as it was kept, with each of its parts", async () => {
    await fc.assert(
      fc.property(keptTrouble, (trouble) => {
        expect(KeptTroubleSchema.parse(trouble)).toEqual(trouble);
      }),
    );
  });

  it("is refused when a part is missing, one is there that a trouble does not have, or an instant is not one", () => {
    const trouble = { about: "the map", words: "No disk.", firstTold: 1, lastTold: 2 };
    for (const part of Object.keys(trouble)) {
      const rest = Object.fromEntries(Object.entries(trouble).filter(([key]) => key !== part));
      expect(KeptTroubleSchema.safeParse(rest).success).toBe(false);
    }
    expect(KeptTroubleSchema.safeParse({ ...trouble, lastTold: -1 }).success).toBe(false);
    expect(KeptTroubleSchema.safeParse({ ...trouble, stream: "stream-1" }).success).toBe(false);
  });

  it("is open for a week after it was last told, by default", () => {
    const trouble = { about: "the map", words: "No disk.", firstTold: at(0), lastTold: at(MS_PER_DAY) };
    expect(isTroubleOpen(trouble, at(8 * MS_PER_DAY - 1), TEST_POLICY)).toBe(true);
    expect(isTroubleOpen(trouble, at(8 * MS_PER_DAY), TEST_POLICY)).toBe(false);
  });

  it("is open when it was last told less than the days of the policy before, and not otherwise", async () => {
    await fc.assert(
      fc.property(keptTrouble, instant, days, (trouble, now, forget) => {
        const open = isTroubleOpen(trouble, now, policyOf(forget));
        expect(open).toBe(now - trouble.lastTold < forget * MS_PER_DAY);
      }),
    );
  });

  it("is open exactly when it was not last told before the instant before which troubles are forgotten", async () => {
    await fc.assert(
      fc.property(keptTrouble, instant, days, (trouble, now, forget) => {
        const policy = policyOf(forget);
        const before = instantBeforeWhichTroublesAreForgotten(now, policy);
        expect(isTroubleOpen(trouble, now, policy)).toBe(!(trouble.lastTold < before));
      }),
    );
  });

  it("is forgotten from no instant at all while the days of the policy have not passed since the start of time", () => {
    expect(instantBeforeWhichTroublesAreForgotten(at(MS_PER_DAY), policyOf(2))).toBe(0);
    expect(instantBeforeWhichTroublesAreForgotten(at(2 * MS_PER_DAY), policyOf(2))).toBe(1);
  });
});
