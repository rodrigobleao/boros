import { ActorSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { listed } from "../../testing/stored-events.ts";
import { historyLines } from "../history.ts";

const said = { type: "UrgencySaid" };
const takenBack = { type: "UrgencyTakenBack" };
const stopping = { type: "StreamStopping", why: "Dropped." };
const cancelled = { type: "StreamParked", reason: "cancelled", detail: "Dropped." };

const withoutInstant = (line: string) => line.replace(/^\S+ {2}/, "");

describe("the lines of the history for the urgency of a stream", () => {
  it.each([
    [{ kind: "person", id: "ana" }, "ana"],
    [{ kind: "service", id: "ci" }, "ci"],
    [{ kind: "system" }, "boros itself"],
  ])("say each of the two, and who said it: %j", (actor, name) => {
    const history = listed([said, takenBack]).map((event) => ({
      ...event,
      meta: { ...event.meta, actor: ActorSchema.parse(actor) },
    }));
    expect(historyLines(history).map(withoutInstant)).toEqual([
      `stream said to be urgent by ${name}`,
      `stream said to be no longer urgent by ${name}`,
    ]);
  });

  it("leave the parking that ends stopped work with nobody behind it, and any other cancel with its name", () => {
    const lastLine = (bodies: object[]) => historyLines(listed(bodies)).map(withoutInstant).at(-1);
    expect(lastLine([stopping, said, takenBack, cancelled])).toBe("stream parked, cancelled: Dropped.");
    expect(lastLine([said, cancelled])).toBe("stream parked, cancelled by ana: Dropped.");
  });
});
