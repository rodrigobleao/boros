import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { EffectIdSchema } from "../../shared/ids.ts";
import { InstantSchema } from "../../shared/instant.ts";
import { idText } from "../../testing/arbitraries.ts";
import {
  chooseRoundsToSendNow,
  type JobsOfSentRound,
  orderRoundsToSend,
  type RoundToSend,
  TIME_TO_LIST_JOBS_OF_ROUND_MS,
} from "../round-line.ts";

const NOW_MS = 1_000_000_000;
const NOW = InstantSchema.parse(NOW_MS);

const roundToSend: fc.Arbitrary<RoundToSend> = fc.record({
  round: idText.map((raw) => EffectIdSchema.parse(raw)),
  purpose: fc.constantFrom("step", "change", "integration"),
  isStreamUrgent: fc.boolean(),
});

const roundsAsked = fc.uniqueArray(roundToSend, { selector: ({ round }) => round, maxLength: 12 });

const notListedFor = (fewestMs: number, mostMs: number): fc.Arbitrary<JobsOfSentRound> =>
  fc.integer({ min: fewestMs, max: mostMs }).map((ms) => ({
    kind: "not_listed",
    sentAt: InstantSchema.parse(NOW_MS - ms),
  }));

const holdsNothingBack: fc.Arbitrary<JobsOfSentRound> = fc.oneof(
  fc.constant({ kind: "no_job_waits" } as const),
  fc.constant({ kind: "forge_could_not_say" } as const),
  notListedFor(TIME_TO_LIST_JOBS_OF_ROUND_MS, 2 * TIME_TO_LIST_JOBS_OF_ROUND_MS),
);

const holdsLineBack: fc.Arbitrary<JobsOfSentRound> = fc.oneof(
  fc.constant({ kind: "job_waits" } as const),
  notListedFor(0, TIME_TO_LIST_JOBS_OF_ROUND_MS - 1),
);

const nothingHeldBack = fc.array(holdsNothingBack, { maxLength: 5 });
const anythingAtForge = fc.array(fc.oneof(holdsNothingBack, holdsLineBack), { maxLength: 5 });

const sentBy = (asked: readonly RoundToSend[], sent: readonly JobsOfSentRound[]): RoundToSend[] => {
  const { atOnce, next } = chooseRoundsToSendNow(orderRoundsToSend(asked), sent, NOW);
  return next.kind === "send" ? [...atOnce, next.round] : [...atOnce];
};

const isEntry = ({ purpose }: RoundToSend) => purpose === "integration";

describe("the rounds of remote checks that may be sent now", () => {
  it("have every round of a stream entering the trunk, which is never in the line", async () => {
    await fc.assert(
      fc.property(roundsAsked, anythingAtForge, (asked, sent) => {
        expect(sentBy(asked, sent).filter(isEntry)).toEqual(asked.filter(isEntry));
        expect(orderRoundsToSend(asked).line.some(isEntry)).toBe(false);
      }),
    );
  });

  it("have one of the line whenever it is not empty and no job waits", async () => {
    await fc.assert(
      fc.property(roundsAsked, nothingHeldBack, (asked, sent) => {
        const { line } = orderRoundsToSend(asked);
        fc.pre(line.length > 0);

        expect(sentBy(asked, sent).filter((round) => !isEntry(round))).toEqual([line[0]]);
      }),
    );
  });

  it("have none of the line while a job waits or a round just sent has none listed", async () => {
    await fc.assert(
      fc.property(
        roundsAsked,
        anythingAtForge,
        holdsLineBack,
        anythingAtForge,
        (asked, before, held, after) => {
          expect(sentBy(asked, [...before, held, ...after]).every(isEntry)).toBe(true);
        },
      ),
    );
  });

  it("have at most one that is not of a stream entering the trunk", async () => {
    await fc.assert(
      fc.property(roundsAsked, anythingAtForge, (asked, sent) => {
        expect(sentBy(asked, sent).filter((round) => !isEntry(round)).length).toBeLessThanOrEqual(1);
      }),
    );
  });

  it("empty every line when no job waits and the first is sent again and again", async () => {
    await fc.assert(
      fc.property(roundsAsked, nothingHeldBack, (asked, sent) => {
        const { line } = orderRoundsToSend(asked);
        let left: readonly RoundToSend[] = asked.filter((round) => !isEntry(round));
        const sentInTurn: RoundToSend[] = [];
        for (const _ of line) {
          const now = sentBy(left, sent);
          sentInTurn.push(...now);
          left = left.filter((round) => !now.includes(round));
        }

        expect(left).toEqual([]);
        expect(sentInTurn).toEqual(line);
      }),
    );
  });
});

describe("the line of rounds that wait to be sent", () => {
  it("has every round asked that is not of a stream entering the trunk, once", async () => {
    await fc.assert(
      fc.property(roundsAsked, (asked) => {
        const { line } = orderRoundsToSend(asked);
        const mayWait = asked.filter((round) => !isEntry(round));

        expect(line).toHaveLength(mayWait.length);
        expect(new Set(line)).toEqual(new Set(mayWait));
      }),
    );
  });

  it("has no urgent round behind one that is not urgent", async () => {
    await fc.assert(
      fc.property(roundsAsked, (asked) => {
        const { line } = orderRoundsToSend(asked);

        for (const [place, { isStreamUrgent }] of line.entries()) {
          if (isStreamUrgent) expect(line.slice(0, place).every((ahead) => ahead.isStreamUrgent)).toBe(true);
        }
      }),
    );
  });

  it("keeps two rounds of equal urgency in the order they were asked in", async () => {
    await fc.assert(
      fc.property(roundsAsked, (asked) => {
        const { line } = orderRoundsToSend(asked);

        for (const [place, round] of line.entries()) {
          const equalsBehind = line.slice(place + 1).filter((o) => o.isStreamUrgent === round.isStreamUrgent);
          for (const behind of equalsBehind) {
            expect(asked.indexOf(round)).toBeLessThan(asked.indexOf(behind));
          }
        }
      }),
    );
  });

  it("keeps the order of the others when a round is taken out of it", async () => {
    await fc.assert(
      fc.property(roundsAsked, fc.nat(), (asked, choice) => {
        const { line } = orderRoundsToSend(asked);
        fc.pre(line.length > 0);
        const gone = line[choice % line.length];

        expect(orderRoundsToSend(asked.filter((round) => round !== gone)).line).toEqual(
          line.filter((round) => round !== gone),
        );
      }),
    );
  });
});
