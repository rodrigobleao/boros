import { describe, expect, it } from "vitest";
import { TEST_POLICY } from "../testing/arbitraries.ts";
import {
  approved,
  authorize,
  cancelled,
  effectsOfTurn,
  resume,
  reviewing,
  SEALED,
  told,
} from "../testing/telling.ts";
import { apply, askOf, CHANGES, commitNumber } from "../testing/walk.ts";
import { decide } from "./decide.ts";
import { evolve } from "./evolve.ts";

const [, , , secret] = CHANGES;

describe("a change that ended above what its request lets into the trunk", () => {
  const waiting = told(TEST_POLICY, reviewing(TEST_POLICY, secret), approved).after;
  const head = SEALED;

  it("enters the trunk as the commit that the stream kept, once whoever answers for the work lets it in", () => {
    expect(waiting).toMatchObject({ status: "parked", reason: "needs_authorization" });
    const turn = apply(waiting, authorize, TEST_POLICY);
    expect(turn.events).toEqual([{ type: "StreamAuthorized", head }]);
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
