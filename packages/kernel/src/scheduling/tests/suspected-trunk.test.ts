import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type CommitId, CommitIdSchema } from "../../plan/plan.ts";
import { StreamIdSchema } from "../../shared/ids.ts";
import { type HappenedToStream, happenedTo, logOfProject } from "../../testing/logs-of-project.ts";
import { isTrunkSuspected } from "../suspected-trunk.ts";

const TRUNK = CommitIdSchema.parse("a".repeat(40));
const NEWER_TRUNK = CommitIdSchema.parse("b".repeat(40));

const refused = (stream: string, gate = "verify", trunkUnder?: CommitId, type = "GatesFailed") =>
  happenedTo(stream, { type, purpose: "change", gate, detail: "1 failed", trunkUnder });
const passed = (stream: string, trunkUnder?: CommitId) =>
  happenedTo(stream, { type: "GatesPassed", purpose: "change", trunkUnder });

const isSuspectedAfter = (happened: readonly HappenedToStream[], stream = "maps", gate = "verify") =>
  isTrunkSuspected(
    logOfProject(happened).map(({ event }) => event),
    { stream: StreamIdSchema.parse(stream), gate, trunkUnder: TRUNK },
  );

describe("the trunk under a refusal of a check at the remote", () => {
  it.each([
    ["counted", "GatesFailed"],
    ["was asked again", "GatesAskedAgain"],
  ])(
    "is suspected when the refusal of another stream before it, by the same check on the same trunk, %s",
    (_, type) => {
      expect(isSuspectedAfter([refused("books", "verify", TRUNK, type)])).toBe(true);
    },
  );

  it.each<{ when: string; happened: readonly HappenedToStream[] }>([
    { when: "nothing was refused before", happened: [passed("books", TRUNK)] },
    { when: "the one before was of the same stream", happened: [refused("maps", "verify", TRUNK)] },
    {
      when: "the one right before was of the same stream, whatever came earlier",
      happened: [refused("books", "verify", TRUNK), refused("maps", "verify", TRUNK)],
    },
    { when: "the one before was by another check", happened: [refused("books", "static", TRUNK)] },
    { when: "the one before was on another trunk", happened: [refused("books", "verify", NEWER_TRUNK)] },
    {
      when: "the one right before was on another trunk, whatever came earlier",
      happened: [refused("books", "verify", TRUNK), refused("prices", "verify", NEWER_TRUNK)],
    },
    { when: "an older log does not say on which trunk the one before was", happened: [refused("books")] },
    {
      when: "the check passed on that trunk between the two",
      happened: [refused("books", "verify", TRUNK), passed("prices", TRUNK), passed("prices", NEWER_TRUNK)],
    },
  ])("is not suspected when $when", ({ happened }) => {
    expect(isSuspectedAfter(happened)).toBe(false);
  });

  it("stays suspected through what says nothing of that check on that trunk", () => {
    const between = [
      passed("prices", NEWER_TRUNK),
      passed("prices"),
      refused("prices", "static", TRUNK),
      refused("prices", "verify"),
    ];
    expect(isSuspectedAfter([passed("prices", TRUNK), refused("books", "verify", TRUNK), ...between])).toBe(
      true,
    );
  });

  it("is suspected, whatever the log, exactly when the last refusal by the check was of another stream there and nothing passed there since", async () => {
    const trunk = fc.constantFrom(TRUNK, NEWER_TRUNK, undefined);
    const name = fc.constantFrom("books", "maps", "prices");
    const event = fc.oneof(
      fc
        .tuple(name, fc.constantFrom("verify", "static"), trunk)
        .map((told) => ({ told, body: refused(...told) })),
      fc.tuple(name, trunk).map((told) => ({ told, body: passed(...told) })),
    );
    await fc.assert(
      fc.property(fc.array(event, { maxLength: 8 }), (events) => {
        let last:
          | { readonly stream: string; readonly on: CommitId; readonly isPassedSince: boolean }
          | undefined;
        for (const { told } of events) {
          const [stream, second, third] = told;
          if (told.length === 3 && second === "verify" && third)
            last = { stream, on: third, isPassedSince: false };
          if (told.length === 2 && second === TRUNK && last) last = { ...last, isPassedSince: true };
        }
        const isOfAnotherThere = last !== undefined && last.stream !== "maps" && last.on === TRUNK;
        const expected = isOfAnotherThere && !last?.isPassedSince;
        expect(isSuspectedAfter(events.map(({ body }) => body))).toBe(expected);
      }),
    );
  });
});
