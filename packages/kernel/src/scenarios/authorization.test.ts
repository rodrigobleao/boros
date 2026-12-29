import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { decide } from "../decide/decide.ts";
import { evolve } from "../evolve/evolve.ts";
import {
  type CommitId,
  CommitPrefixSchema,
  MAX_COMMIT_ID_CHARS,
  MIN_COMMIT_PREFIX_CHARS,
} from "../plan/plan.ts";
import { StreamCommandSchema } from "../state/commands.ts";
import { anyCommitId, TEST_POLICY } from "../testing/arbitraries.ts";
import {
  addressed,
  approved,
  authorize,
  cancelled,
  changed,
  effectsOfTurn,
  ONE_STEP,
  passed,
  planned,
  ran,
  resume,
  reviewing,
  SEALED,
  sealed,
  start,
  told,
} from "../testing/telling.ts";
import { apply, askOf, CHANGES, commitNumber } from "../testing/walk.ts";

const [, , , secret] = CHANGES;

describe("a change that ended above what its request lets into the trunk", () => {
  const waiting = told(TEST_POLICY, reviewing(TEST_POLICY, secret), approved).after;
  const head = SEALED;

  it("enters the trunk as the commit that the stream kept, once whoever answers for the work lets it in", () => {
    expect(waiting).toMatchObject({ status: "parked", reason: "needs_authorization" });
    const turn = apply(waiting, authorize, TEST_POLICY);
    expect(turn.events).toStrictEqual([{ type: "StreamAuthorized", head, tier: "T3" }]);
    expect(turn.after).toMatchObject({ status: "integrating", head });
    expect(effectsOfTurn(turn)).toEqual([{ kind: "Integrate", head, ask: askOf(turn.after) }]);
  });

  it("is let in by naming the commit that was looked at, and refused when another one is named", () => {
    expect(apply(waiting, { type: "AuthorizeStream", head }, TEST_POLICY).after.status).toBe("integrating");
    expect(decide(waiting, { type: "AuthorizeStream", head: commitNumber(8) }, TEST_POLICY)).toEqual({
      ok: false,
      refusal: { reason: "another_commit", status: "parked" },
    });
  });

  it("is not let in by being taken up again: that is not an authorization", () => {
    expect(decide(waiting, resume, TEST_POLICY)).toEqual({
      ok: false,
      refusal: { reason: "needs_authorization", status: "parked" },
    });
  });

  it("is the only thing an authorization lets in: a stream parked for another reason takes none", () => {
    const stopped = cancelled(TEST_POLICY, reviewing());
    for (const state of [stopped, reviewing(), apply(waiting, authorize, TEST_POLICY).after]) {
      expect(decide(state, authorize, TEST_POLICY)).toMatchObject({
        ok: false,
        refusal: { reason: "unexpected_command" },
      });
    }
  });

  it("cannot be read into a log where it lets in another commit, or a stream that waited for none", () => {
    const another = { type: "StreamAuthorized", head: commitNumber(8) } as const;
    expect(evolve(waiting, another)).toMatchObject({ status: "inconsistent", event: "StreamAuthorized" });
    const stopped = cancelled(TEST_POLICY, reviewing());
    expect(evolve(stopped, { type: "StreamAuthorized", head })).toMatchObject({ status: "inconsistent" });
    // Nor is a change let in by a log that takes its stream up again.
    expect(evolve(waiting, { type: "StreamResumed" })).toMatchObject({
      status: "inconsistent",
      event: "StreamResumed",
    });
  });
});

/** A stream whose change, sealed as this commit, waits for whoever answers for the work to let it in. */
function waitingOn(commit: CommitId) {
  const steps = [start, ran, passed, { ...sealed, commit }, changed(secret), approved];
  return told(TEST_POLICY, planned(TEST_POLICY, ONE_STEP), ...steps).after;
}

/** The authorization as whoever answers for the work sends it: through the schema of the commands. */
function authorizing(head: string) {
  return addressed(waitingOn(SEALED), { type: "AuthorizeStream", head });
}

describe("an authorization that names its commit by a beginning of the id", () => {
  it("lets in the commit that the stream keeps by any beginning of seven characters or more, and names it whole", async () => {
    await fc.assert(
      fc.property(anyCommitId, (kept) => {
        const waiting = waitingOn(kept);
        for (let length = MIN_COMMIT_PREFIX_CHARS; length <= kept.length; length++) {
          const command = addressed(waiting, { type: "AuthorizeStream", head: kept.slice(0, length) });
          const turn = apply(waiting, command, TEST_POLICY);
          expect(turn.events).toStrictEqual([{ type: "StreamAuthorized", head: kept, tier: "T3" }]);
          expect(turn.after).toMatchObject({ status: "integrating", head: kept });
        }
      }),
    );
  });

  it("refuses a beginning of another commit, of any length", async () => {
    await fc.assert(
      fc.property(anyCommitId, anyCommitId, fc.nat(), (kept, other, n) => {
        const given = other.slice(
          0,
          MIN_COMMIT_PREFIX_CHARS + (n % (other.length - MIN_COMMIT_PREFIX_CHARS + 1)),
        );
        fc.pre(!kept.startsWith(given));
        const waiting = waitingOn(kept);
        const command = addressed(waiting, { type: "AuthorizeStream", head: given });
        expect(decide(waiting, command, TEST_POLICY)).toEqual({
          ok: false,
          refusal: { reason: "another_commit", status: "parked" },
        });
      }),
    );
  });

  it("refuses a longer id that begins with the commit the stream keeps: that one is another commit", () => {
    const longer = `${SEALED}${"0".repeat(MAX_COMMIT_ID_CHARS - SEALED.length)}`;
    expect(decide(waitingOn(SEALED), authorizing(longer), TEST_POLICY)).toEqual({
      ok: false,
      refusal: { reason: "another_commit", status: "parked" },
    });
  });

  it("takes seven lower-case hexadecimal characters, up to the sixty-four of the longest id", async () => {
    await fc.assert(
      fc.property(anyCommitId, (commit) => {
        expect(CommitPrefixSchema.safeParse(commit).success).toBe(true);
        expect(CommitPrefixSchema.safeParse(commit.slice(0, MIN_COMMIT_PREFIX_CHARS)).success).toBe(true);
        expect(CommitPrefixSchema.safeParse(commit.slice(0, MIN_COMMIT_PREFIX_CHARS - 1)).success).toBe(
          false,
        );
      }),
    );
    expect(CommitPrefixSchema.safeParse("0123abc").success).toBe(true);
    expect(CommitPrefixSchema.safeParse("a".repeat(64)).success).toBe(true);
  });

  it("refuses six characters, upper case, what is not hexadecimal, and more than sixty-four characters", () => {
    for (const wrong of ["0123ab", "0123ABC", "0123abz", "z0123abc", "0123 abc", "a".repeat(65), ""]) {
      expect(CommitPrefixSchema.safeParse(wrong).success).toBe(false);
      expect(StreamCommandSchema.safeParse({ type: "AuthorizeStream", head: wrong }).success).toBe(false);
    }
  });
});
