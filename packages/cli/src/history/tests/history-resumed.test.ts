import { type Actor, ActorSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { COMMIT, listed } from "../../testing/stored-events.ts";
import { historyLines } from "../history.ts";

const BOROS: Actor = { kind: "system" };
const OWNER = ActorSchema.parse({ kind: "person", id: "ana" });
const PATHS = ["lint-rules/no-comment.grit"];

function linesOfResume(said: object, actor: Actor): string[] {
  const [resumed] = listed([{ type: "StreamResumed", ...said }]);
  if (resumed === undefined) throw new Error("The event was not made.");
  return historyLines([{ ...resumed, meta: { ...resumed.meta, actor } }]);
}

function takenUpFor(part: object): string[] {
  return linesOfResume({ newVersion: { borosCommit: COMMIT, part } }, BOROS);
}

const lineOf = (words: string) => [`2023-11-14T22:14:20.000Z  ${words}`];

describe("a stream that was taken up again, in its history", () => {
  it.each([
    ["rule", "no-comment"],
    ["brief", "review"],
    ["gate", "rules"],
    ["setup", "install"],
  ])(
    "names boros, its new version by the short commit, and the part that had stopped it: a %s",
    (kind, name) => {
      expect(takenUpFor({ kind, name, paths: PATHS })).toEqual(
        lineOf(
          `stream resumed by boros itself because of its new version at 0123456789, after a stop whose cause was the ${kind} ${name}`,
        ),
      );
    },
  );

  it("shows the name of the part as text of one line that commands no terminal", () => {
    expect(takenUpFor({ kind: "rule", name: "no\n\u001b[31mcomment", paths: [] })).toEqual(
      lineOf(
        "stream resumed by boros itself because of its new version at 0123456789, after a stop whose cause was the rule no comment",
      ),
    );
  });

  it("names whoever took it up, and boros after an outage, and says nothing of a version", () => {
    expect(linesOfResume({}, OWNER)).toEqual(lineOf("stream resumed by ana"));
    expect(linesOfResume({}, BOROS)).toEqual(lineOf("stream resumed by boros itself"));
    expect(linesOfResume({ repair: true }, OWNER)).toEqual(lineOf("stream resumed by ana"));
  });
});
